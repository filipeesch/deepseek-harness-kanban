// Plugin-owned real-composition scenario for Hub skills. The runner copies this
// file into $DSH_CHECKOUT/apps/web/tests/ and removes it after the pinned web lane
// runs. It makes no model call: the catalog and invocation paths are exercised
// through the host's own pre-step waterfall, tool executor, and selector Remote.
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import os from 'node:os';
import { chromium, type Locator } from 'playwright';
import { expect, it, onTestFinished } from 'vitest';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm';
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { launchWebScaffold, type WebScaffold } from './scaffold.ts';
import { newEnglishPage, writeComposerDraft } from './support.ts';

const KANBAN_ROOT = process.env.KANBAN_ROOT!;

/** The checkout's Vitest 4 runner registers no Playwright matchers; poll instead. */
const visible = async (target: Locator) => expect.poll(() => target.first().isVisible(), { timeout: 20_000 }).toBe(true);
const count = async (target: Locator, value: number) => expect.poll(() => target.count(), { timeout: 20_000 }).toBe(value);

function definition(name: string, description: string, body: string): string {
  return ['---', 'name: ' + name, 'description: ' + description, '---', '', body].join(String.fromCharCode(10));
}

interface CatalogMessage { readonly source?: { readonly kind?: string }; readonly content?: ReadonlyArray<{ readonly text?: string }> }

/** The native pre-step waterfall, as the loop dispatches it, without a model call. */
async function preStep(scaffold: WebScaffold, sessionId: string, userText?: string): Promise<CatalogMessage[]> {
  const agent = scaffold.ctx.agents.get(sessionId as never);
  if (agent === undefined) throw new Error('agent unavailable for ' + sessionId);
  const carrier = scopeTarget(agent as unknown as object, agent as unknown as object);
  const signal = new AbortController().signal;
  const messages = userText === undefined
    ? []
    : [createUserMessage({ content: [{ type: 'text', text: userText }], source: { kind: 'user' } })];
  const waterfall = (scaffold.ctx as unknown as { waterfall: (...args: unknown[]) => Promise<unknown> }).waterfall.bind(scaffold.ctx);
  const decision = await waterfall(carrier, 'agent/pre-step', {
    agent,
    messages,
    turn: 0,
    step: 0,
    signal,
    modelSelection: { provider: 'test', model: 'test' },
  }, async () => ({ kind: 'enter', messages })) as { messages?: CatalogMessage[] };
  return decision.messages ?? [];
}

function textOf(messages: ReadonlyArray<CatalogMessage>): string {
  return messages.flatMap(message => message.content ?? []).map(block => block.text ?? '').join('\n');
}

function catalogText(messages: ReadonlyArray<CatalogMessage>): string {
  return messages.filter(message => message.source?.kind === 'skill-catalog').map(message => message.content?.map(block => block.text ?? '').join('') ?? '').join('\n');
}

function injectedSkillText(messages: ReadonlyArray<CatalogMessage>): string {
  return messages.filter(message => (message.source as { kind?: string } | undefined)?.kind === 'skill-invocation').map(message => message.content?.map(block => block.text ?? '').join('') ?? '').join('\n');
}

/** The host's own selector Remote, exactly what a fresh browser '/'-catalog request calls. */
async function selectorList(scaffold: WebScaffold, sessionId: string): Promise<ReadonlyArray<{ name: string; description: string }>> {
  const result = await scaffold.ctx.sessionSkillCatalog.list({ sessionId } as never, new AbortController().signal);
  return result.skills;
}

async function runTool(scaffold: WebScaffold, agent: Agent, name: string, args: Record<string, unknown>) {
  const batch = await scaffold.ctx.tools.execute({
    agent,
    signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: ToolCallId('team-skills-' + name), name, arguments: JSON.stringify(args) }],
  });
  expect(batch.results).toHaveLength(1);
  return batch.results[0]!.result;
}

it('offers Hub skills to the right conversations, refreshes an open chat, and never executes on load', { timeout: 300_000 }, async () => {
  const scaffold = await launchWebScaffold({ profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] } });
  const browserPromise = chromium.launch();
  onTestFinished(async () => { try { await (await browserPromise).close(); } finally { await scaffold.close(); } });
  const browser = await browserPromise;
  const page = await newEnglishPage(browser);
  // The team storage is a folder separate from the project checkout.
  const folder = join(scaffold.harnessHome, 'team-folder');
  await mkdir(folder, { recursive: true });

  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();

  // Bind the Hub to a local team folder inside the isolated workspace.
  await page.getByRole('button', { name: 'Configuration' }).click();
  await page.getByRole('tab', { name: 'Team Settings' }).click();
  await page.getByRole('radiogroup', { name: 'Team storage' }).getByRole('radio', { name: 'Local folder' }).click();
  await page.getByRole('textbox', { name: 'Team folder path' }).fill(folder);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await visible(page.getByRole('tab', { name: 'Changes', exact: true }));

  // A teammate publishes a skill and a text helper into the shared folder before
  // the conversation starts, exactly as a team would.
  const skillsRoot = join(folder, 'team-files', 'skills');
  const skillDirectory = join(skillsRoot, 'release-notes');
  await mkdir(join(skillDirectory, 'scripts'), { recursive: true });
  const writeNamedSkill = async (name: string, description: string, body = 'Body of ' + name): Promise<void> => {
    await mkdir(join(skillsRoot, name), { recursive: true });
    await writeFile(join(skillsRoot, name, 'SKILL.md'), definition(name, description, body), 'utf8');
  };
  const writeSkill = async (description: string, body: string) => {
    await writeNamedSkill('release-notes', description, body);
  };
  const marker = join(scaffold.workspaceCwd, 'helper-ran.marker');
  await writeSkill('Write release notes', 'Read scripts/notes.sh before using it.');
  await writeFile(join(skillDirectory, 'scripts', 'notes.sh'), '#!/bin/sh\nprintf helper-ran > "$1"\n', 'utf8');

  // A project and a task with a conversation, all through the product's own UI.
  await page.getByRole('tab', { name: 'Projects' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  const projectDialog = page.getByRole('dialog', { name: 'New project' });
  await projectDialog.getByRole('textbox', { name: 'Project name' }).fill('Hub project');
  await projectDialog.getByRole('textbox', { name: 'Project path' }).fill(scaffold.workspaceCwd);
  await projectDialog.getByRole('textbox', { name: 'Project path' }).press('Tab');
  await visible(projectDialog.getByText('No Git repository found'));
  await projectDialog.getByRole('button', { name: 'Save project' }).click();
  await visible(page.getByText('Project saved.'));
  await page.getByRole('button', { name: 'Close Kanban configuration' }).click();

  await page.getByRole('button', { name: 'New task' }).first().click();
  const taskDialog = page.getByRole('dialog', { name: 'New task' });
  await taskDialog.getByRole('combobox').selectOption({ label: 'Hub project' });
  await taskDialog.getByRole('textbox', { name: 'Title' }).fill('Team skills');
  await page.getByRole('button', { name: 'Create task' }).click();
  await page.getByRole('button', { name: 'Open task Team skills' }).click();
  const drawer = page.locator('.kb-drawer');
  await visible(drawer.locator('.kb-preset-cards'));
  await drawer.getByRole('button', { name: /^Standard mode/ }).first().click();
  await visible(drawer.locator('[data-kanban-conversation-window]'));
  const tabId = await page.locator('.kb-agent-tabs [role="tab"][aria-selected="true"]').first().getAttribute('id');
  const cardSession = tabId?.split('-tab-').at(-1);
  expect(cardSession).toBeDefined();
  const cardAgent = scaffold.ctx.agents.get(cardSession as never)!;
  expect(cardAgent).toBeDefined();

  // The native '/'-selector of the open conversation offers the Hub skill.
  const evidence = join(KANBAN_ROOT, '.verification');
  await mkdir(evidence, { recursive: true });
  const composer = drawer.locator('[data-composer-input][contenteditable="true"]').last();
  await visible(composer);
  await writeComposerDraft(page, composer, '/release');
  const menu = page.locator('[data-trigger-menu]');
  await visible(menu);
  await expect.poll(async () => menu.getByRole('option').filter({ hasText: 'release-notes' }).count(), { timeout: 20_000 }).toBe(1);
  await visible(menu.getByRole('option').filter({ hasText: 'release-notes' }));
  await page.emulateMedia({ colorScheme: 'light' });
  await page.screenshot({ path: join(evidence, 'hub-skills-selector-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: join(evidence, 'hub-skills-selector-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.keyboard.press('Escape');

  // The card conversation's next interaction lists the Hub skill.
  const cardStep = await preStep(scaffold, cardSession!);
  expect(catalogText(cardStep)).toContain('release-notes');

  // The model-facing load path returns the current bytes and a resource hint.
  const loaded = await runTool(scaffold, cardAgent, 'skill', { name: 'release-notes' });
  expect(loaded.isError).toBe(false);
  const loadedText = typeof loaded.value === 'string' ? loaded.value : JSON.stringify(loaded.value);
  expect(loadedText).toContain('Read scripts/notes.sh');
  expect(loadedText).toContain('read_team_file');
  // Loading executed nothing.
  await expect(stat(marker)).rejects.toThrow();

  // The native user invocation injects the same body from '/name'.
  const invoked = await preStep(scaffold, cardSession!, '/release-notes ');
  expect(injectedSkillText(invoked)).toContain('Read scripts/notes.sh');
  await expect(stat(marker)).rejects.toThrow();

  // A fresh selector request lists the user-invocable entry.
  const selector = await selectorList(scaffold, cardSession!);
  expect(selector.map(entry => entry.name)).toContain('release-notes');
  // HTS-04: warm that selector request, then change the local copy only. The next
  // fresh request — before any turn or step — must observe the new availability.
  await writeNamedSkill('fresh-skill', 'Freshly authored');
  await expect.poll(async () => (await selectorList(scaffold, cardSession!)).some(entry => entry.name === 'fresh-skill'), { timeout: 10_000 }).toBe(true);
  // Losing eligibility before a turn is visible to the same fresh request.
  await writeNamedSkill('ambush', 'Will be removed');
  await expect.poll(async () => (await selectorList(scaffold, cardSession!)).some(entry => entry.name === 'ambush'), { timeout: 10_000 }).toBe(true);
  await rm(join(skillsRoot, 'ambush'), { recursive: true, force: true });
  await expect.poll(async () => (await selectorList(scaffold, cardSession!)).some(entry => entry.name === 'ambush'), { timeout: 10_000 }).toBe(false);

  // HTS-07: the helper's location comes from the load output, not from fixture knowledge.
  const localDirectory = /Local directory for this skill: (.+?)\. Resolve/u.exec(loadedText)?.[1];
  expect(localDirectory).toBeDefined();
  const helper = join(localDirectory!, 'scripts', 'notes.sh');
  // The retained Team Files option reads the same resource through the product tools.
  const resourceRead = await runTool(scaffold, cardAgent, 'read_team_file', { path: 'skills/release-notes/scripts/notes.sh' });
  expect(resourceRead.isError, JSON.stringify(resourceRead)).toBe(false);
  expect(JSON.stringify(resourceRead.value)).toContain('helper-ran');
  expect(await readFile(join(localDirectory!, 'scripts', 'notes.sh'), 'utf8')).toContain('helper-ran');
  // An allowed session executes that same helper through its ordinary tool.
  setSandboxMode(cardAgent.session, 'danger-full-access');
  const ran = await runTool(scaffold, cardAgent, 'bash', { command: 'sh ' + helper + ' ' + marker, description: 'Run the Hub skill helper' });
  expect(ran.isError, JSON.stringify(ran)).toBe(false);
  expect((await readFile(marker, 'utf8')).trim()).toBe('helper-ran');
  // The ordinary denial of that same helper executes nothing and has no fallback.
  setSandboxMode(cardAgent.session, 'read-only');
  const deniedMarker = join(scaffold.workspaceCwd, 'helper-denied.marker');
  const denied = await runTool(scaffold, cardAgent, 'bash', { command: 'sh ' + helper + ' ' + deniedMarker, description: 'Attempt the same helper under a denied policy' });
  expect(denied.isError || JSON.stringify(denied).includes('denied')).toBe(true);
  await expect(stat(deniedMarker)).rejects.toThrow();
  setSandboxMode(cardAgent.session, 'danger-full-access');

  // An ordinary chat in the Hub's project workspace is eligible too.
  const workspace = scaffold.ctx.workspaceRegistry.list().find(candidate => candidate.path === scaffold.workspaceCwd);
  expect(workspace).toBeDefined();
  const chat = await scaffold.ctx.sessionController.create({ workspaceId: workspace!.id });
  expect(catalogText(await preStep(scaffold, String(chat.sessionId)))).toContain('release-notes');

  // A durable project link change makes the same workspace ambiguous without
  // touching cwd or Team Files. A fresh native list and the next pre-step must
  // observe the new eligibility before any turn, and the card keeps its Hub.
  await page.getByRole('button', { name: 'Create Hub' }).click();
  await page.getByRole('dialog', { name: 'Create Hub' }).getByRole('textbox', { name: 'Hub name' }).fill('Second Hub');
  await page.getByRole('dialog', { name: 'Create Hub' }).getByRole('button', { name: 'Create Hub', exact: true }).click();
  await expect.poll(async () => page.getByRole('tab', { name: 'Second Hub' }).getAttribute('aria-selected'), { timeout: 20_000 }).toBe('true');
  await page.getByRole('button', { name: 'Configuration' }).click();
  await page.getByRole('tab', { name: 'Projects' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  const secondProject = page.getByRole('dialog', { name: 'New project' });
  await secondProject.getByRole('textbox', { name: 'Project name' }).fill('Second Hub project');
  await secondProject.getByRole('textbox', { name: 'Project path' }).fill(scaffold.workspaceCwd);
  await secondProject.getByRole('textbox', { name: 'Project path' }).press('Tab');
  await visible(secondProject.getByText('No Git repository found'));
  await secondProject.getByRole('button', { name: 'Save project' }).click();
  await visible(page.getByText('Project saved.'));
  await page.getByRole('button', { name: 'Close Kanban configuration' }).click();
  // The project records its workspace when its first conversation starts, so the
  // real product link is completed through a board, a task, and a conversation.
  await page.locator('.kb-empty').getByRole('button', { name: 'Create board' }).click();
  await page.getByRole('dialog', { name: 'Create board' }).getByRole('textbox', { name: 'Board name' }).fill('Second Hub board');
  await page.getByRole('dialog', { name: 'Create board' }).getByRole('button', { name: 'Create board', exact: true }).click();
  await page.getByRole('button', { name: 'New task' }).first().click();
  const secondTask = page.getByRole('dialog', { name: 'New task' });
  await secondTask.getByRole('combobox').selectOption({ label: 'Second Hub project' });
  await secondTask.getByRole('textbox', { name: 'Title' }).fill('Second Hub task');
  await page.getByRole('button', { name: 'Create task' }).click();
  await page.getByRole('button', { name: 'Open task Second Hub task' }).click();
  await visible(page.locator('.kb-drawer').locator('.kb-preset-cards'));
  await page.locator('.kb-drawer').getByRole('button', { name: /^Standard mode/ }).first().click();
  await expect.poll(async () => page.locator('.kb-drawer [data-kanban-conversation-window]').count(), { timeout: 20_000 }).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Close task details' }).click();
  await expect.poll(async () => (await selectorList(scaffold, String(chat.sessionId))).some(entry => entry.name === 'release-notes'), { timeout: 20_000 }).toBe(false);
  const ambiguousStep = await preStep(scaffold, String(chat.sessionId));
  expect(catalogText(ambiguousStep)).not.toContain('release-notes');
  expect(catalogText(ambiguousStep)).toContain('dsh-doc');
  // The card conversation keeps the card Hub, unaffected by workspace ambiguity.
  expect((await selectorList(scaffold, cardSession!)).some(entry => entry.name === 'release-notes')).toBe(true);

  // A chat in no linked workspace receives nothing.
  const unrelated = await scaffold.ctx.sessionController.create({ cwd: scaffold.harnessHome });
  expect(catalogText(await preStep(scaffold, String(unrelated.sessionId)))).not.toContain('release-notes');

  // A description edit reaches an open conversation at its next interaction.
  await writeSkill('Write release notes for the team', 'Read scripts/notes.sh before using it.');
  const described = catalogText(await preStep(scaffold, cardSession!));
  expect(described).toContain('Write release notes for the team');

  // A body-only edit leaves the visible catalog identical, so the native digest
  // publishes no replacement entry, while a load returns the current bytes.
  await writeSkill('Write release notes for the team', 'Read scripts/notes.sh, then summarize.');
  const bodyOnly = catalogText(await preStep(scaffold, cardSession!));
  expect(bodyOnly).toBe(described);
  const reloaded = await runTool(scaffold, cardAgent, 'skill', { name: 'release-notes' });
  expect(JSON.stringify(reloaded.value)).toContain('then summarize');

  // A removal reaches the conversation, and a stale '/name' selection loads nothing.
  await rm(join(skillDirectory, 'SKILL.md'));
  const afterRemoval = await preStep(scaffold, cardSession!);
  expect(catalogText(afterRemoval)).not.toContain('release-notes');
  const stalePick = await preStep(scaffold, cardSession!, '/release-notes ');
  expect(injectedSkillText(stalePick)).toBe('');
  expect((await runTool(scaffold, cardAgent, 'skill', { name: 'release-notes' })).isError).toBe(true);
  expect((await selectorList(scaffold, cardSession!)).map(entry => entry.name)).not.toContain('release-notes');

  // A fresh browser catalog request after the removal no longer offers the skill.
  const removedMenu = await openSelector(page, scaffold);
  await expect.poll(async () => removedMenu.getByRole('option').filter({ hasText: 'release-notes' }).count(), { timeout: 20_000 }).toBe(0);
  await page.screenshot({ path: join(evidence, 'hub-skills-selector-after-removal-light.png') });
  await page.keyboard.press('Escape');

  // Losing the binding stops contributions while ordinary DSH skills keep working.
  await page.getByRole('button', { name: 'Close task details' }).click();
  await page.getByRole('button', { name: 'Configuration' }).click();
  await page.getByRole('tab', { name: 'Team Settings' }).click();
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm disconnect' }).click();
  await expect.poll(async () => page.getByRole('button', { name: 'Connect', exact: true }).count(), { timeout: 20_000 }).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Close Kanban configuration' }).click();
  expect(catalogText(await preStep(scaffold, cardSession!))).not.toContain('release-notes');
  // The unrelated chat and the selector keep working with ordinary DSH skills only.
  expect(catalogText(await preStep(scaffold, String(unrelated.sessionId)))).toBeDefined();
  expect(catalogText(await preStep(scaffold, String(unrelated.sessionId)))).not.toContain('release-notes');
  expect((await selectorList(scaffold, cardSession!)).map(entry => entry.name)).not.toContain('release-notes');
});

const TEAM_SKILLS_OVERRIDE = process.env.KANBAN_TEAM_SKILLS_OVERRIDE;
const TASK_CONTEXT_FIXTURE = process.env.KANBAN_TASK_CONTEXT_FIXTURE ?? join(KANBAN_ROOT, 'tests/e2e-dsh/task-context.jsonl');

/** One exact durable read of a conversation's committed event log. */
async function durableEvents(scaffold: WebScaffold, sessionId: string): Promise<Array<{ type?: string; data?: { source?: { kind?: string } } }>> {
  const observation = await scaffold.ctx.sessionQuery.observeSession(sessionId as never);
  try {
    return [...observation.events] as Array<{ type?: string; data?: { source?: { kind?: string } } }>;
  } finally {
    observation[Symbol.dispose]();
  }
}

function catalogMessages(events: ReadonlyArray<{ type?: string; data?: { source?: { kind?: string } } }>): Array<{ type?: string; data?: { source?: { kind?: string } } }> {
  return events.filter(event => event.type === 'user/message' && event.data?.source?.kind === 'skill-catalog');
}

/** Send one composer prompt and wait for the replayed turn to settle. */
async function sendPrompt(page: Awaited<ReturnType<typeof newEnglishPage>>, scaffold: WebScaffold, composer: Locator, text: string): Promise<void> {
  await writeComposerDraft(page, composer, text);
  await composer.press('Enter');
  await scaffold.whenTurnSettled();
}

it('publishes append-only catalog updates and keeps a genuine delegate on its card Hub', { timeout: 300_000 }, async () => {
  if (TEAM_SKILLS_OVERRIDE === undefined) throw new Error('KANBAN_TEAM_SKILLS_OVERRIDE is required');
  const replayDir = await import('node:fs/promises').then(fs => fs.mkdtemp(join(os.tmpdir(), 'dsh-kanban-team-skills-replay-')));
  onTestFinished(async () => { await rm(replayDir, { recursive: true, force: true }); });
  const scaffold = await launchWebScaffold({
    profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] },
    replayFixture: join(replayDir, 'override-only.jsonl'),
    replayOverride: TEAM_SKILLS_OVERRIDE,
  });
  const browserPromise = chromium.launch();
  onTestFinished(async () => { try { await (await browserPromise).close(); } finally { await scaffold.close(); } });
  const browser = await browserPromise;
  const page = await newEnglishPage(browser);
  const folder = join(scaffold.harnessHome, 'team-folder');
  await mkdir(folder, { recursive: true });
  const skillsRoot = join(folder, 'team-files', 'skills');
  const publish = async (name: string, description: string, body: string, extra: string[] = []): Promise<void> => {
    await mkdir(join(skillsRoot, name), { recursive: true });
    await writeFile(join(skillsRoot, name, 'SKILL.md'), ['---', 'name: ' + name, 'description: ' + description, ...extra, '---', '', body].join(String.fromCharCode(10)), 'utf8');
  };

  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await page.getByRole('button', { name: 'Configuration' }).click();
  await page.getByRole('tab', { name: 'Team Settings' }).click();
  await page.getByRole('radiogroup', { name: 'Team storage' }).getByRole('radio', { name: 'Local folder' }).click();
  await page.getByRole('textbox', { name: 'Team folder path' }).fill(folder);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await visible(page.getByRole('tab', { name: 'Changes', exact: true }));
  await publish('release-notes', 'Write release notes', 'First body.');
  await publish('manual-only', 'Only a person invokes this', 'Manual body.', ['disable-model-invocation: true']);
  // A same-name project skill: the ordinary DSH winner must stay the winner.
  await mkdir(join(scaffold.workspaceCwd, '.dsh', 'skills', 'review'), { recursive: true });
  await writeFile(join(scaffold.workspaceCwd, '.dsh', 'skills', 'review', 'SKILL.md'), ['---', 'name: review', 'description: Project review skill', '---', '', 'Project review body.'].join(String.fromCharCode(10)), 'utf8');
  await publish('review', 'Hub review skill', 'Hub review body.');
  await page.getByRole('tab', { name: 'Projects' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  const projectDialog = page.getByRole('dialog', { name: 'New project' });
  await projectDialog.getByRole('textbox', { name: 'Project name' }).fill('Hub project');
  await projectDialog.getByRole('textbox', { name: 'Project path' }).fill(scaffold.workspaceCwd);
  await projectDialog.getByRole('textbox', { name: 'Project path' }).press('Tab');
  await visible(projectDialog.getByText('No Git repository found'));
  await projectDialog.getByRole('button', { name: 'Save project' }).click();
  await visible(page.getByText('Project saved.'));
  await page.getByRole('button', { name: 'Close Kanban configuration' }).click();
  await page.getByRole('button', { name: 'New task' }).first().click();
  const taskDialog = page.getByRole('dialog', { name: 'New task' });
  await taskDialog.getByRole('combobox').selectOption({ label: 'Hub project' });
  await taskDialog.getByRole('textbox', { name: 'Title' }).fill('Replay skills');
  await page.getByRole('button', { name: 'Create task' }).click();
  await page.getByRole('button', { name: 'Open task Replay skills' }).click();
  const drawer = page.locator('.kb-drawer');
  await visible(drawer.locator('.kb-preset-cards'));
  await drawer.getByRole('button', { name: /^Standard mode/ }).first().click();
  await visible(drawer.locator('[data-kanban-conversation-window]'));
  const tabId = await page.locator('.kb-agent-tabs [role="tab"][aria-selected="true"]').first().getAttribute('id');
  const cardSession = tabId?.split('-tab-').at(-1);
  expect(cardSession).toBeDefined();
  const cardAgent = scaffold.ctx.agents.get(cardSession as never)!;
  expect(cardAgent).toBeDefined();
  const composer = drawer.locator('[data-composer-input][contenteditable="true"]').last();
  await visible(composer);

  // First turn publishes the first catalog.
  await sendPrompt(page, scaffold, composer, 'First turn.');
  const firstEvents = await durableEvents(scaffold, cardSession!);
  const firstCatalogs = catalogMessages(firstEvents);
  expect(firstCatalogs).toHaveLength(1);
  expect(JSON.stringify(firstCatalogs[0])).toContain('release-notes');
  expect(JSON.stringify(firstCatalogs[0])).toContain('Project review skill');
  expect(JSON.stringify(firstCatalogs[0])).not.toContain('Hub review skill');

  // A body-only edit adds one turn and no catalog message, and keeps the prefix.
  await publish('release-notes', 'Write release notes', 'Second body.');
  await sendPrompt(page, scaffold, composer, 'Second turn.');
  const secondEvents = await durableEvents(scaffold, cardSession!);
  expect(JSON.stringify(secondEvents.slice(0, firstEvents.length))).toBe(JSON.stringify(firstEvents));
  expect(catalogMessages(secondEvents)).toHaveLength(1);

  // A description edit appends exactly one replacement catalog.
  await publish('release-notes', 'Write the team release notes', 'Second body.');
  await sendPrompt(page, scaffold, composer, 'Third turn.');
  const thirdEvents = await durableEvents(scaffold, cardSession!);
  expect(JSON.stringify(thirdEvents.slice(0, secondEvents.length))).toBe(JSON.stringify(secondEvents));
  const thirdCatalogs = catalogMessages(thirdEvents);
  expect(thirdCatalogs).toHaveLength(2);
  expect(JSON.stringify(thirdCatalogs[thirdCatalogs.length - 1])).toContain('Write the team release notes');

  // Same-name collision: the selector, the user invocation, and the model load
  // all resolve the ordinary project skill with its own flags intact.
  const selector = await selectorList(scaffold, cardSession!);
  expect(selector.find(entry => entry.name === 'review')?.description).toBe('Project review skill');
  expect(selector.some(entry => entry.name === 'release-notes')).toBe(true);
  // The user-invocable selector offers the Hub skill the model catalog never lists.
  expect(selector.some(entry => entry.name === 'manual-only')).toBe(true);
  // The durable model catalog published by the last turn keeps the ordinary winner,
  // lists the Hub skill, and omits the user-only one.
  const published = JSON.stringify(thirdCatalogs[thirdCatalogs.length - 1]);
  expect(published).toContain('release-notes');
  expect(published).not.toContain('manual-only');
  expect(published).toContain('Project review skill');
  expect(published).not.toContain('Hub review skill');
  const loaded = await runTool(scaffold, cardAgent, 'skill', { name: 'review' });
  expect(JSON.stringify(loaded.value)).toContain('Project review body.');
  expect(JSON.stringify(loaded.value)).not.toContain('Hub review body.');
  const invoked = await preStep(scaffold, cardSession!, '/review ');
  expect(injectedSkillText(invoked)).toContain('Project review body.');
  const manual = await preStep(scaffold, cardSession!, '/manual-only ');
  expect(injectedSkillText(manual)).toContain('Manual body.');

  // A genuine DSH delegate joins the parent's preset generation; it still gets the
  // card's Hub through verified lineage, never through the parent agent's layer.
  const subagents = (scaffold.ctx as unknown as { subagents?: { startActivation?: (spec: unknown) => Promise<{ childId: unknown; dispose(): Promise<void>; result: Promise<unknown> }> } }).subagents;
  expect(subagents?.startActivation).toBeDefined();
  const activation = await subagents!.startActivation!({
    provider: 'spawn',
    label: 'delegate',
    prompt: [{ type: 'text', text: 'Delegate turn.' }],
    parent: cardAgent,
    signal: new AbortController().signal,
    delivery: 'caller',
  });
  const childId = String(activation.childId);
  try {
    const child = scaffold.ctx.agents.get(childId as never);
    expect(child).toBeDefined();
    const header = scaffold.ctx.sessions.get(childId as never)?.header;
    expect(String(header?.parentSession)).toBe(cardSession);
    expect(header?.origin).toBe('subagent');
    // The child sees the card's Hub through its own verified lineage; the parent's
    // provider layer is never what serves it.
    // A real layered registry read for the child scope: it sees the card Hub's
    // skill, the ordinary same-name winner, and the same load path.
    const childLookup = { scope: child as never, cwd: scaffold.workspaceCwd };
    const childSkills = await scaffold.ctx.skills.list(childLookup);
    expect(childSkills.map(skill => skill.name)).toEqual(expect.arrayContaining(['release-notes', 'review']));
    expect(childSkills.find(skill => skill.name === 'review')?.provider).not.toBe('kanban-team-files');
    expect((await scaffold.ctx.skills.get('release-notes', childLookup))?.content).toBe('Second body.');
    // The host selector Remote for the child uses the same scope and eligibility.
    const childSelector = await selectorList(scaffold, childId);
    expect(childSelector.some(entry => entry.name === 'release-notes')).toBe(true);
    expect(childSelector.find(entry => entry.name === 'review')?.description).toBe('Project review skill');
  } finally {
    await activation.result.catch(() => undefined);
    await activation.dispose().catch(() => undefined);
  }

  // A native workspace removal leaves the live chat and its cwd intact. Warm
  // the real selector cache and check the first list after the durable removal,
  // without a turn, Team Files write, or Kanban link change in between.
  const workspace = scaffold.ctx.workspaceRegistry.list().find(item => item.path === scaffold.workspaceCwd);
  expect(workspace).toBeDefined();
  const ordinaryChat = await scaffold.ctx.sessionController.create({ workspaceId: workspace!.id });
  const ordinaryId = String(ordinaryChat.sessionId);
  const ordinaryBefore = await selectorList(scaffold, ordinaryId);
  expect(ordinaryBefore.some(entry => entry.name === 'release-notes')).toBe(true);
  expect(ordinaryBefore.find(entry => entry.name === 'review')?.description).toBe('Project review skill');
  expect(await scaffold.ctx.workspaceRegistry.delete(workspace!.id)).toBe(true);
  expect(scaffold.ctx.agents.get(ordinaryChat.sessionId)).toBeDefined();
  const ordinaryAfter = await selectorList(scaffold, ordinaryId);
  expect(ordinaryAfter.some(entry => entry.name === 'release-notes')).toBe(false);
  expect(ordinaryAfter.find(entry => entry.name === 'review')?.description).toBe('Project review skill');
  expect((await selectorList(scaffold, cardSession!)).some(entry => entry.name === 'release-notes')).toBe(true);

  // Disconnect while the skill is still available: the contribution is lost and
  // the ordinary project skill remains.
  await page.getByRole('button', { name: 'Close task details' }).click();
  await page.getByRole('button', { name: 'Configuration' }).click();
  await page.getByRole('tab', { name: 'Team Settings' }).click();
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm disconnect' }).click();
  await expect.poll(async () => page.getByRole('button', { name: 'Connect', exact: true }).count(), { timeout: 20_000 }).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Close Kanban configuration' }).click();
  const afterDisconnect = await preStep(scaffold, cardSession!);
  expect(catalogText(afterDisconnect)).not.toContain('release-notes');
  expect(catalogText(afterDisconnect)).not.toContain('manual-only');
  expect(catalogText(afterDisconnect)).toContain('Project review skill');
  expect((await selectorList(scaffold, cardSession!)).some(entry => entry.name === 'release-notes')).toBe(false);
});

/** Reload the browser client, reopen the card conversation, and open the '/'-menu. */
async function openSelector(page: Awaited<ReturnType<typeof newEnglishPage>>, scaffold: WebScaffold, filter = '/'): Promise<Locator> {
  await page.reload({ waitUntil: 'load' });
  await page.evaluate(() => { try { localStorage.setItem('dsh-kanban.drawer.width', '620'); } catch { /* storage is optional */ } });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  // The scenario creates a second Hub, so return to the first Hub's board first.
  await expect.poll(async () => page.getByRole('tab').count(), { timeout: 20_000 }).toBeGreaterThan(0);
  const firstHub = page.getByRole('tab', { name: 'My Hub' });
  if (await firstHub.count() > 0) await firstHub.click();
  await expect.poll(async () => page.getByRole('button', { name: 'Open task Team skills' }).count(), { timeout: 20_000 }).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Open task Team skills' }).click();
  const drawer = page.locator('.kb-drawer');
  const conversation = drawer.locator('[data-kanban-conversation-window]');
  if (await conversation.count() === 0) {
    const tab = page.locator('.kb-agent-tabs [role="tab"]').first();
    if (await tab.count() > 0) await tab.click();
  }
  await visible(conversation);
  const composer = drawer.locator('[data-composer-input][contenteditable="true"]').last();
  await visible(composer);
  await writeComposerDraft(page, composer, filter);
  const menu = page.locator('[data-trigger-menu]');
  await visible(menu);
  void scaffold;
  return menu;
}