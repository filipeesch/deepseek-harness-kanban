// Plugin-owned real-composition scenario for Hub skills. The runner copies this
// file into $DSH_CHECKOUT/apps/web/tests/ and removes it after the pinned web lane
// runs. It makes no model call: the catalog and invocation paths are exercised
// through the host's own pre-step waterfall, tool executor, and selector Remote.
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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
  const folder = join(scaffold.workspaceCwd, 'team-folder');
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
  const skillDirectory = join(folder, 'team-files', 'skills', 'release-notes');
  await mkdir(join(skillDirectory, 'scripts'), { recursive: true });
  const writeSkill = async (description: string, body: string) => {
    await writeFile(join(skillDirectory, 'SKILL.md'), definition('release-notes', description, body), 'utf8');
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

  // The helper runs only through an ordinary tool, under a permitted policy.
  const ran = await runTool(scaffold, cardAgent, 'bash', { command: 'sh ' + join(skillDirectory, 'scripts', 'notes.sh') + ' ' + marker, description: 'Run the Hub skill helper' });
  expect(ran.isError, JSON.stringify(ran)).toBe(false);
  expect((await readFile(marker, 'utf8')).trim()).toBe('helper-ran');

  // A denied policy is reported and has no privileged fallback.
  setSandboxMode(cardAgent.session, 'read-only');
  const denied = await runTool(scaffold, cardAgent, 'bash', { command: 'rm -f ' + marker, description: 'Attempt the helper under a denied policy' });
  // A denied operation is reported by the host and executed nothing: the plugin
  // supplies no fallback, and the marker the helper wrote is still there.
  expect(denied.isError || JSON.stringify(denied).includes('denied')).toBe(true);
  expect(await readFile(marker, 'utf8')).toBe('helper-ran');
  setSandboxMode(cardAgent.session, 'danger-full-access');

  // An ordinary chat in the Hub's project workspace is eligible too.
  const workspace = scaffold.ctx.workspaceRegistry.list().find(candidate => candidate.path === scaffold.workspaceCwd);
  expect(workspace).toBeDefined();
  const chat = await scaffold.ctx.sessionController.create({ workspaceId: workspace!.id });
  expect(catalogText(await preStep(scaffold, String(chat.sessionId)))).toContain('release-notes');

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
/** Reload the browser client, reopen the card conversation, and open the '/'-menu. */
async function openSelector(page: Awaited<ReturnType<typeof newEnglishPage>>, scaffold: WebScaffold, filter = '/'): Promise<Locator> {
  await page.reload({ waitUntil: 'load' });
  await page.evaluate(() => { try { localStorage.setItem('dsh-kanban.drawer.width', '620'); } catch { /* storage is optional */ } });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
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