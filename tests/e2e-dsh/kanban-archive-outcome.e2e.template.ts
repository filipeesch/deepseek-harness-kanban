// Plugin-owned real-composition scenario for the native archive outcome of a
// card deletion. The card is deleted through the Kanban interface while the
// connected native sidebar shows the conversations, so the scenario proves the
// projection a person sees: the retained conversations leave the active list
// without a reload, are discoverable in the existing archive, keep their exact
// prior messages readable through DSH, and an unrelated conversation stays active.
import type { Browser, Locator, Page } from 'playwright';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionId } from '@deepseek-ai/dsh-session';
import { expect, it, onTestFinished } from 'vitest';
import { launchWebScaffold, type WebScaffold } from './scaffold.ts';
import { newEnglishPage } from './support.ts';

const KANBAN_ROOT = process.env.KANBAN_ROOT!;
const WORKSPACE_TITLE = 'Archive lane';
const CARD_TITLE = 'Archive outcome card';
const CONTROL_TITLE = 'Archive outcome control';
const FIRST_CHAT = 'Archive chat one';
const SECOND_CHAT = 'Archive chat two';
const CONTROL_CHAT = 'Archive control chat';
const KNOWN_MESSAGE = 'Archive lane known message';

function unwrap(result: any): any {
  if (!result.ok) throw new Error(result.error.code + ': ' + result.error.message);
  return result.value;
}

async function visible(locator: Locator): Promise<void> {
  await locator.first().waitFor({ state: 'visible' });
}
async function count(locator: Locator): Promise<number> {
  try { return await locator.count(); } catch { return 0; }
}

interface NativeEvent { seq?: number; type?: string; data?: unknown }

/** One conversation's native event log, read through the host's own history path. */
async function history(scaffold: WebScaffold, sessionId: string): Promise<NativeEvent[]> {
  const observation = await scaffold.ctx.sessionQuery.observeSession(SessionId(sessionId), { signal: new AbortController().signal });
  try {
    return [...(observation.events as NativeEvent[])];
  } finally {
    observation[Symbol.dispose]();
  }
}

/** Every exact string payload the native log carries, so a message is compared by text. */
function payloadTexts(events: readonly NativeEvent[]): string[] {
  const texts: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') { texts.push(value); return; }
    if (Array.isArray(value)) { for (const item of value) visit(item); return; }
    if (value !== null && typeof value === 'object') { for (const item of Object.values(value)) visit(item); }
  };
  for (const event of events) visit(event);
  return texts;
}

/** Expand the project's workspace row so the sessions it holds are listed. */
async function expandWorkspace(page: Page): Promise<void> {
  const workspace = page.locator('[data-row-key^="workspace:"]').filter({ hasText: WORKSPACE_TITLE }).first();
  await visible(workspace);
  await expect.poll(async () => {
    if (await workspace.getAttribute('aria-expanded') !== 'true') await workspace.getByText(WORKSPACE_TITLE, { exact: true }).click();
    return workspace.getAttribute('aria-expanded');
  }, { timeout: 20_000 }).toBe('true');
}


it('archives every retained conversation and leaves the unrelated one active', { timeout: 240_000 }, async () => {
  const scaffold = await launchWebScaffold({ profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] }, compareReplaySession: false });
  let browser: Browser | undefined;
  onTestFinished(async () => { try { await browser?.close(); } finally { await scaffold.close(); } });

  const controller = () => {
    const service = scaffold.ctx.get('kanbanController') as any;
    if (!service) throw new Error('The built plugin did not activate its native controller.');
    return service;
  };
  const snapshot = async () => unwrap(await controller().snapshot({}));
  const command = async (value: any) => unwrap(await controller().command(value));
  const tasks = (state: any) => state.state.hubs.flatMap((hub: any) => hub.tasks) as any[];
  const hubId = (await snapshot()).state.hubs[0].id;
  const boardId = (await snapshot()).state.hubs[0].boards[0].id;

  // Board setup stays on the command lane; the deletion itself goes through the UI.
  await command({ type: 'project.save', hubId, project: { name: WORKSPACE_TITLE, projectPath: scaffold.workspaceCwd, projectKey: 'archive-lane' } });
  const projectId = (await snapshot()).state.hubs[0].projects[0].id;
  const createCard = async (title: string): Promise<string> => {
    await command({ type: 'task.create', hubId, boardId, projectId, title, description: '' });
    const card = tasks(await snapshot()).find((task: any) => task.title === title);
    if (card === undefined) throw new Error('The created card is missing from the snapshot.');
    return card.id as string;
  };
  const controlId = await createCard(CONTROL_TITLE);
  await command({ type: 'conversation.create', taskId: controlId });
  const cardId = await createCard(CARD_TITLE);
  await command({ type: 'conversation.create', taskId: cardId });
  await command({ type: 'conversation.create', taskId: cardId });
  const sessionsOf = async (id: string) => tasks(await snapshot()).find((task: any) => task.id === id).sessionIds as string[];
  const sessions = await sessionsOf(cardId);
  const controlSessions = await sessionsOf(controlId);
  expect(sessions).toHaveLength(2);
  expect(controlSessions).toHaveLength(1);
  const [firstId, secondId] = sessions;
  const controlSessionId = controlSessions[0]!;
  await scaffold.ctx.sessionController.rename({ sessionId: SessionId(firstId), title: FIRST_CHAT });
  await scaffold.ctx.sessionController.rename({ sessionId: SessionId(secondId), title: SECOND_CHAT });
  await scaffold.ctx.sessionController.rename({ sessionId: SessionId(controlSessionId), title: CONTROL_CHAT });

  // Each conversation records one known message through the native prompt path. The
  // isolated profile has no model credentials, so the turn ends in error; the
  // recorded user message is the exact prior history this scenario reads back.
  const known = (index: number) => KNOWN_MESSAGE + ' ' + (index + 1);
  for (const [index, sessionId] of [firstId, secondId, controlSessionId].entries()) {
    try {
      await scaffold.ctx.sessionController.prompt({
        sessionId: SessionId(sessionId), requestId: ('archive-lane-' + index) as any, mode: 'queue',
        content: [{ type: 'text', text: known(index) }],
      }, AbortSignal.timeout(30_000));
    } catch { /* no credentials: the user message is recorded before the turn fails */ }
  }
  for (const sessionId of [firstId, secondId, controlSessionId]) {
    await expect.poll(async () => (await history(scaffold, sessionId)).at(-1)?.type, { timeout: 60_000 }).toBe('turn/end');
  }
  await new Promise<void>(resolve => setTimeout(resolve, 500));
  const before = {
    first: await history(scaffold, firstId),
    second: await history(scaffold, secondId),
    control: await history(scaffold, controlSessionId),
  };
  for (const [index, events] of [before.first, before.second, before.control].entries()) {
    expect(payloadTexts(events)).toContain(known(index));
  }

  // The sidebar lists the sessions its workspaces hold; bind them to the project's
  // workspace so the connected panel presents the same conversations the card owns.
  const workspaces = scaffold.ctx.workspaceRegistry.list() as Array<{ path: string; sessionIds: readonly unknown[]; attachSession(id: SessionId): Promise<void> }>;
  const workspace = workspaces.find(entry => entry.path === scaffold.workspaceCwd);
  if (workspace === undefined) throw new Error('The plugin did not provision the project workspace.');
  for (const sessionId of [firstId, secondId, controlSessionId]) await workspace.attachSession(SessionId(sessionId));

  browser = await chromium.launch();
  const page = await newEnglishPage(browser);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(String(error)));
  const rowOf = (sessionId: string) => page.locator('[data-row-key="session:' + sessionId + '"]');
  const evidence = join(KANBAN_ROOT, '.verification/deletion-archive');
  await mkdir(evidence, { recursive: true });
  const capture = async (name: string): Promise<void> => {
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(evidence, name + '.png'), fullPage: false });
  };

  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await expandWorkspace(page);
  // All three conversations are active in the connected sidebar before the deletion.
  await expect.poll(() => count(rowOf(firstId)), { timeout: 20_000 }).toBe(1);
  await expect.poll(() => count(rowOf(secondId))).toBe(1);
  await expect.poll(() => count(rowOf(controlSessionId))).toBe(1);
  await capture('sidebar-active-before');

  // Delete the card through the interface, exactly as a person does.
  await page.getByRole('button', { name: 'Open task ' + CARD_TITLE }).first().click();
  await visible(page.locator('.kb-drawer'));
  await page.getByRole('button', { name: 'Delete task', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete task' });
  await visible(dialog);
  await dialog.getByRole('button', { name: 'Delete task', exact: true }).click();
  try {
    await expect.poll(() => count(page.getByRole('button', { name: 'Open task ' + CARD_TITLE })), { timeout: 30_000 }).toBe(0);
  } catch (error) {
    throw new Error('Deletion through the interface did not settle', { cause: error });
  }
  await expect.poll(async () => tasks(await snapshot()).some((task: any) => task.id === cardId), { timeout: 30_000 }).toBe(false);

  // Native truth: both retained conversations are archived, the control is not.
  const registry = scaffold.ctx.workspaceRegistry;
  const archived = () => registry.archivedSessionIds.map(String);
  await expect.poll(archived, { timeout: 20_000 }).toEqual(expect.arrayContaining([firstId, secondId]));
  expect(archived()).not.toContain(controlSessionId);

  // Without a reload, the two conversations leave the active list and the unrelated
  // one keeps its row.
  await expandWorkspace(page);
  await expect.poll(() => count(rowOf(firstId)), { timeout: 20_000 }).toBe(0);
  await expect.poll(() => count(rowOf(secondId))).toBe(0);
  await expect.poll(() => count(rowOf(controlSessionId))).toBe(1);
  await capture('sidebar-active-after');

  // The existing archive list reveals them with their native identity intact.
  await page.getByRole('button', { name: 'View options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'All conversations (show archived)', exact: true }).click();
  await expect.poll(() => count(rowOf(firstId)), { timeout: 20_000 }).toBe(1);
  await expect.poll(() => count(rowOf(secondId))).toBe(1);
  await expect.poll(() => count(rowOf(controlSessionId))).toBe(1);
  await capture('sidebar-archive-visible');
  await page.setViewportSize({ width: 900, height: 900 });
  await capture('sidebar-archive-visible-narrow');

  // Archiving moved state, not history: the exact prior message text is still
  // readable through DSH for both archived conversations and the untouched control.
  const after = {
    first: await history(scaffold, firstId),
    second: await history(scaffold, secondId),
    control: await history(scaffold, controlSessionId),
  };
  for (const [index, events] of [after.first, after.second, after.control].entries()) {
    expect(payloadTexts(events)).toContain(known(index));
  }
  // The retained history keeps every event it had; the archived rows did not trim it.
  expect(after.first.length).toBeGreaterThanOrEqual(before.first.length);
  expect(after.second.length).toBeGreaterThanOrEqual(before.second.length);
  expect(after.control).toEqual(before.control);
  expect(pageErrors).toEqual([]);
});