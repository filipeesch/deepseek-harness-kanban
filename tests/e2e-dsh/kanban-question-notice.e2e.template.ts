// Plugin-owned real-composition scenario. The runner copies this file into
// $DSH_CHECKOUT/apps/web/tests/ and removes it after the pinned web lane runs.
//
// A question answered from the dock must reach the agent as one ordinary human reply
// that names its round, and the pre-step open-round notice must not list that round while
// its durable retirement is still pending. Retirement is held deliberately: without the
// hold the projection would already exclude the round and the notice would be absent for
// the wrong reason.
import { mkdir, readFile } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { expect, it, onTestFinished } from 'vitest';
import { SessionId } from '@deepseek-ai/dsh-session';
import { launchWebScaffold, rawSessionLog, seedSession, type WebScaffold } from './scaffold.ts';
import { newEnglishPage } from './support.ts';

const KANBAN_ROOT = process.env.KANBAN_ROOT!;
const QUESTION_FIXTURE = process.env.KANBAN_QUESTION_FIXTURE!;
const QUESTION_ROUNDS_FIXTURE = process.env.KANBAN_QUESTION_ROUNDS_FIXTURE!;
const EVIDENCE = join(KANBAN_ROOT, '.verification');
/** Namespace of the request identity a form answer carries. */
const ANSWER_PREFIX = 'kanban.question-answer.v1:';
const FORM = { role: 'form', name: 'Questions from the agent' } as const;

interface LoggedMessage {
  readonly role?: string;
  readonly source?: { readonly kind?: string; readonly rpcId?: string };
  readonly content?: ReadonlyArray<{ readonly type?: string } & Record<string, unknown>>;
}

/** The plugin controller this lane reaches, including the app it is composed with. */
interface QuestionHost {
  readonly app: {
    snapshot(): Promise<{ state: { hubs: Array<{ id: string; tasks: Array<{ id: string }> }> } }>;
    hubs: { hub(id: string): { addSession(taskId: string, sessionId: string): Promise<unknown> } };
    answerQuestionRound(sessionId: string, roundId: string): Promise<unknown>;
  };
}

function questionHost(scaffold: WebScaffold): QuestionHost {
  const controller = (scaffold.ctx as unknown as { get(name: string): unknown }).get('kanbanController');
  if (controller === undefined) throw new Error('the plugin controller is not mounted');
  return controller as QuestionHost;
}

/** The raw durable log of one seeded conversation. */
function rawLog(scaffold: WebScaffold, sessionId: SessionId): string {
  const session = scaffold.ctx.sessions.get(sessionId);
  if (session === undefined) throw new Error('the seeded conversation is not materialized');
  return rawSessionLog(session);
}

/** Every user message the conversation durably recorded, in order. */
function loggedMessages(scaffold: WebScaffold, sessionId: SessionId): LoggedMessage[] {
  const messages: LoggedMessage[] = [];
  for (const line of rawLog(scaffold, sessionId).split('\n')) {
    if (line.trim() === '') continue;
    const record = JSON.parse(line) as { type?: string; data?: LoggedMessage };
    if (record.type === 'user/message' && record.data !== undefined) messages.push(record.data);
  }
  return messages;
}

/** The one open-round notice the conversation recorded, if any. */
function noticeText(scaffold: WebScaffold, sessionId: SessionId): string | undefined {
  for (const message of loggedMessages(scaffold, sessionId)) {
    if (message.source?.kind !== 'question-notice') continue;
    return (message.content ?? []).flatMap(part => typeof part['text'] === 'string' ? [part['text']] : []).join('\n');
  }
  return undefined;
}

/** Every recorded human message with the identity it carries, for a failed assertion. */
function describeReplies(messages: readonly LoggedMessage[]): string {
  return JSON.stringify(messages.map(message => ({
    kind: message.source?.kind,
    rpcId: message.source?.rpcId,
    text: (message.content ?? []).flatMap(part => typeof part['text'] === 'string' ? [part['text'].slice(0, 60)] : []),
  })));
}

/** The transcript rows the host draws for a recorded open-round notice. */
function noticeRows(page: Page) {
  return page.getByText('Open questions', { exact: true });
}

/** How many answered blocks the dock currently hides while their retirement is pending. */
function hiddenForms(page: Page): Promise<number> {
  return page.locator('form.kq-strip').evaluateAll(forms => forms.filter(element => element.hasAttribute('hidden')).length);
}

function forms(page: Page) {
  return page.getByRole('form', FORM);
}

/**
 * Poll one in-page fact, and fail with the durable log and the visible transcript when it
 * never holds. The lane asserts state that only exists in the host, so a bare timeout
 * would say nothing about which half is wrong.
 */
async function pollFor<T>(page: Page, label: string, read: () => T | Promise<T>, expected: T, diagnose: () => string): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = await read();
    if (value === expected) return;
    if (Date.now() >= deadline) {
      const body = await page.locator('body').innerText().catch(() => '');
      throw new Error(label + ': expected ' + JSON.stringify(expected) + ' but read ' + JSON.stringify(value)
        + '\n--- durable log (tail) ---\n' + diagnose().slice(-3000) + '\n--- transcript ---\n' + body.slice(0, 1200));
    }
    await page.waitForTimeout(200);
  }
}

/** Submit one answer through the dock: type it, leave the page, send it. */
async function submitAnswer(page: Page, text: string): Promise<void> {
  const form = forms(page).first();
  await form.getByRole('textbox', { name: 'Your answer' }).first().fill(text);
  await form.getByRole('button', { name: 'Next', exact: true }).first().click();
  await form.getByRole('button', { name: 'Submit', exact: true }).first().click();
}

/** Hold durable retirement, so the round stays open while its reply enters a step. */
function holdRetirement(scaffold: WebScaffold): { readonly held: () => boolean; release(): void } {
  const app = questionHost(scaffold).app;
  const retire = app.answerQuestionRound.bind(app);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  app.answerQuestionRound = async (sessionId, roundId) => { held = true; await gate; return retire(sessionId, roundId); };
  return { held: () => held, release: () => release() };
}

/** Create one folder project and one task on the board, as the board's own dialogs do. */
async function createFolderProjectAndTask(page: Page, scaffold: WebScaffold, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Configuration' }).click();
  await page.getByRole('tab', { name: 'Projects' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  const projectDialog = page.getByRole('dialog', { name: 'New project' });
  await projectDialog.getByRole('textbox', { name: 'Project name' }).fill('Notice project');
  await projectDialog.getByRole('textbox', { name: 'Project path' }).fill(scaffold.workspaceCwd);
  await projectDialog.getByRole('textbox', { name: 'Project path' }).press('Tab');
  await projectDialog.getByText('Folder project').first().waitFor({ state: 'visible', timeout: 20_000 });
  await projectDialog.getByRole('button', { name: 'Save project' }).click();
  await page.getByText('Project saved.').first().waitFor({ state: 'visible', timeout: 20_000 });
  await page.getByRole('button', { name: 'Close Kanban configuration' }).click();
  await page.getByRole('button', { name: 'New task' }).first().click();
  const taskDialog = page.getByRole('dialog', { name: 'New task' });
  await taskDialog.getByRole('textbox', { name: 'Title' }).fill(title);
  await taskDialog.getByRole('combobox').selectOption({ label: 'Notice project' });
  await taskDialog.getByRole('button', { name: 'Create task' }).click();
  await page.getByRole('button', { name: 'Open task ' + title }).waitFor({ state: 'visible', timeout: 20_000 });
}

async function openSeededChat(page: Page, scaffold: WebScaffold, fixture: string, id: string, title: string, rounds: number): Promise<SessionId> {
  const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd);
  const sessionId = await seedSession(scaffold, await readFile(fixture, 'utf8'), id);
  await scaffold.ctx.sessionController.rename({ sessionId, title });
  await workspace.attachSession(sessionId);
  await page.reload({ waitUntil: 'load' });
  await page.getByLabel('Sessions', { exact: true }).getByText(title, { exact: true }).click();
  await pollFor(page, 'dock rounds', () => forms(page).count(), rounds, () => rawLog(scaffold, sessionId));
  return sessionId;
}

it('keeps the only open round out of the notice while its answer is still being retired', async () => {
  const scaffold = await launchWebScaffold({ profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] } });
  let browser: Browser | undefined;
  onTestFinished(async () => { try { await browser?.close(); } finally { await scaffold.close(); } });
  browser = await chromium.launch();
  const page = await newEnglishPage(browser);
  await mkdir(EVIDENCE, { recursive: true });
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  const retirement = holdRetirement(scaffold);

  const sessionId = await openSeededChat(page, scaffold, QUESTION_FIXTURE, 'kanban-question-notice-chat', 'Notice chat', 1);
  const roundId = 'question-round:' + String(sessionId) + ':1';
  await submitAnswer(page, 'Keep the answered round out of the notice.');

  // The answer is one admitted human reply that names the round it answers.
  const identity = ANSWER_PREFIX + encodeURIComponent(roundId) + ':';
  const replies = () => loggedMessages(scaffold, sessionId).filter(message => (message.source?.rpcId ?? '').startsWith(identity));
  await pollFor(page, 'one identified reply', () => replies().length, 1, () => describeReplies(loggedMessages(scaffold, sessionId)));
  await pollFor(page, 'answer text', () => loggedMessages(scaffold, sessionId)
    .some(message => (message.content ?? []).some(part => typeof part['text'] === 'string' && part['text'].includes('Keep the answered round out of the notice.'))), true, () => rawLog(scaffold, sessionId));
  // Retirement was genuinely still pending when the reply's step ran.
  await pollFor(page, 'retirement held', () => retirement.held(), true, () => rawLog(scaffold, sessionId));
  // The sole open round is answered by this step, so neither the log nor the transcript
  // carries an open-round notice for it.
  expect(noticeText(scaffold, sessionId)).toBeUndefined();
  await pollFor(page, 'notice rows', () => noticeRows(page).count(), 0, () => rawLog(scaffold, sessionId));
  await page.screenshot({ path: join(EVIDENCE, 'question-notice-answered-round.png') });

  // The same round retires only once retirement is released: the suppression above never
  // depended on it.
  retirement.release();
  await pollFor(page, 'answered block still hidden', () => hiddenForms(page), 1, () => rawLog(scaffold, sessionId));
}, 150_000);

it('names only the rounds an answered round with a file leaves open', async () => {
  const scaffold = await launchWebScaffold({ profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] } });
  let browser: Browser | undefined;
  onTestFinished(async () => { try { await browser?.close(); } finally { await scaffold.close(); } });
  browser = await chromium.launch();
  const page = await newEnglishPage(browser);
  await mkdir(EVIDENCE, { recursive: true });
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  const retirement = holdRetirement(scaffold);

  const sessionId = await openSeededChat(page, scaffold, QUESTION_ROUNDS_FIXTURE, 'kanban-question-notice-two', 'Two rounds chat', 2);
  // The oldest round is the expanded one; its answer carries one file.
  const oldest = forms(page).first();
  await oldest.getByLabel('Attach files to this question: choose a file').setInputFiles({
    name: 'evidence.txt', mimeType: 'text/plain', buffer: Buffer.from('review notes\n', 'utf8'),
  });
  await oldest.getByLabel('Files for this question').getByText('evidence.txt', { exact: true }).waitFor({ state: 'visible' });
  await submitAnswer(page, 'Answer the oldest round with one file.');

  const roundId = 'question-round:' + String(sessionId) + ':1';
  const identity = ANSWER_PREFIX + encodeURIComponent(roundId) + ':';
  const replies = () => loggedMessages(scaffold, sessionId).filter(message => (message.source?.rpcId ?? '').startsWith(identity));
  await pollFor(page, 'one identified reply', () => replies().length, 1, () => describeReplies(loggedMessages(scaffold, sessionId)));
  // That one reply carries the answer and its single attachment.
  expect(JSON.stringify(replies()[0]!.content)).toContain('evidence.txt');
  expect(replies()[0]!.content!.filter(part => part.type === 'file')).toHaveLength(1);
  await pollFor(page, 'retirement held', () => retirement.held(), true, () => rawLog(scaffold, sessionId));

  // The notice lists the round that is still open and never the answered one.
  await pollFor(page, 'notice recorded', () => noticeText(scaffold, sessionId) !== undefined, true, () => rawLog(scaffold, sessionId));
  const text = noticeText(scaffold, sessionId)!;
  // The notice quotes the pages it names, so the seeded Markdown survives verbatim.
  expect(text).toContain('Which **release train** should we use?');
  expect(text).not.toContain('Which **destination** should we use?');
  await pollFor(page, 'notice rows', () => noticeRows(page).count(), 1, () => rawLog(scaffold, sessionId));
  // The answered block is hidden while its retirement is pending; the other round stays.
  await pollFor(page, 'answered block hidden', () => hiddenForms(page), 1, () => rawLog(scaffold, sessionId));
  await page.screenshot({ path: join(EVIDENCE, 'question-notice-remaining-round.png') });
  retirement.release();
}, 150_000);

it('keeps an answered round out of the notice in a task conversation', async () => {
  const scaffold = await launchWebScaffold({ profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] } });
  let browser: Browser | undefined;
  onTestFinished(async () => { try { await browser?.close(); } finally { await scaffold.close(); } });
  browser = await chromium.launch();
  const page = await newEnglishPage(browser);
  await mkdir(EVIDENCE, { recursive: true });
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  await createFolderProjectAndTask(page, scaffold, 'Notice task');
  const retirement = holdRetirement(scaffold);

  // The seeded conversation becomes one of the task's own conversations, so this step
  // enters a task conversation: the task context is injected beside the person's reply.
  const sessionId = await seedSession(scaffold, await readFile(QUESTION_FIXTURE, 'utf8'), 'kanban-question-notice-task');
  const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd);
  await workspace.attachSession(sessionId);
  const app = questionHost(scaffold).app;
  const snapshot = await app.snapshot();
  const hub = snapshot.state.hubs[0]!;
  const task = hub.tasks.find(candidate => candidate.title === 'Notice task');
  if (task === undefined) throw new Error('the task created through the board is missing');
  await app.hubs.hub(hub.id).addSession(task.id, String(sessionId));
  await page.reload({ waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click().catch(() => undefined);
  await pollFor(page, 'task card', () => page.getByRole('button', { name: 'Open task Notice task' }).count(), 1, () => 'board');
  await page.getByRole('button', { name: 'Open task Notice task' }).click();
  await pollFor(page, 'dock rounds', () => forms(page).count(), 1, () => rawLog(scaffold, sessionId));

  const roundId = 'question-round:' + String(sessionId) + ':1';
  const identity = ANSWER_PREFIX + encodeURIComponent(roundId) + ':';
  const replies = () => loggedMessages(scaffold, sessionId).filter(message => (message.source?.rpcId ?? '').startsWith(identity));
  await submitAnswer(page, 'Answer inside the task conversation.');
  await pollFor(page, 'one identified reply', () => replies().length, 1, () => describeReplies(loggedMessages(scaffold, sessionId)));
  await pollFor(page, 'retirement held', () => retirement.held(), true, () => rawLog(scaffold, sessionId));
  // The step carried the task context, so this really is a task conversation...
  await pollFor(page, 'task context', () => loggedMessages(scaffold, sessionId).some(message => message.source?.kind === 'kanban-task'), true, () => rawLog(scaffold, sessionId));
  // ...and the task context is not mistaken for an answer: the sole open round is still
  // excluded, and no notice is recorded or drawn.
  expect(noticeText(scaffold, sessionId)).toBeUndefined();
  await pollFor(page, 'notice rows', () => noticeRows(page).count(), 0, () => rawLog(scaffold, sessionId));
  await page.screenshot({ path: join(EVIDENCE, 'question-notice-task-conversation.png') });
  retirement.release();
}, 150_000);
