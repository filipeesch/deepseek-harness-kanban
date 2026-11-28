// Plugin-owned real-composition scenario. The runner copies this file into
// $DSH_CHECKOUT/apps/web/tests/ and removes it after the pinned web lane runs.
//
// A question answered from the dock must reach the agent as one ordinary human reply
// that names its round, and the pre-step open-round notice must not list that round while
// its durable retirement is still pending. Retirement is held deliberately: without the
// hold the projection would already exclude the round and the notice would be absent for
// the wrong reason.
//
// Every answer turn is replayed from a test-owned fixture and must settle successfully,
// so a missing-fixture failure can never stand in for the accepted outcome: the gate
// asserts the reply turn's own `turn/end` reason and scopes the reply, notice, and count
// assertions to that turn.
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { expect, it, onTestFinished } from 'vitest';
import { SessionId } from '@deepseek-ai/dsh-session';
import { launchWebScaffold, rawSessionLog, seedSession, type WebScaffold } from './scaffold.ts';
import { newEnglishPage } from './support.ts';

const KANBAN_ROOT = process.env.KANBAN_ROOT!;
const QUESTION_FIXTURE = process.env.KANBAN_QUESTION_FIXTURE!;
const QUESTION_ROUNDS_FIXTURE = process.env.KANBAN_QUESTION_ROUNDS_FIXTURE!;
const REPLAY_OVERRIDE = process.env.KANBAN_QUESTION_NOTICE_OVERRIDE!;
const EVIDENCE = join(KANBAN_ROOT, '.verification');
/** Namespace of the request identity a form answer carries. */
const ANSWER_PREFIX = 'kanban.question-answer.v1:';
const FORM = { role: 'form', name: 'Questions from the agent' } as const;
/** The first line of the recorded open-round notice. */
const NOTICE_LEAD = 'Open question rounds in this conversation';

/** One durable event, read structurally: this lane asserts recorded facts, not types. */
interface LoggedEvent {
  readonly type?: string;
  readonly data?: {
    readonly turn?: number;
    readonly source?: { readonly kind?: string; readonly rpcId?: string };
    readonly content?: ReadonlyArray<{ readonly type?: string } & Record<string, unknown>>;
    readonly reason?: { readonly kind?: string };
  };
}

/** One recorded form reply, the turn that carried it, and that turn's own events. */
interface ReplyTurn {
  /** The turn number the reply's step belongs to, absent outside a turn boundary. */
  readonly turn: number | undefined;
  /** The turn's own ending reason: `completed` for a settled turn. */
  readonly settled: string | undefined;
  /** That turn's recorded events, from its `turn/start` through its `turn/end`. */
  readonly events: readonly LoggedEvent[];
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

/** Every durable event of one conversation, in order. */
function loggedEvents(scaffold: WebScaffold, sessionId: SessionId): LoggedEvent[] {
  const events: LoggedEvent[] = [];
  for (const line of rawLog(scaffold, sessionId).split('\n')) {
    if (line.trim() === '') continue;
    events.push(JSON.parse(line) as LoggedEvent);
  }
  return events;
}

/** The request identity one answer for a round carries. */
function identityOf(sessionId: SessionId, turn: number): string {
  return ANSWER_PREFIX + encodeURIComponent('question-round:' + String(sessionId) + ':' + turn) + ':';
}

/**
 * The turn that carried the identified form reply, with the events of that turn only.
 *
 * A reply, a notice, and every other recorded message of the answer are scoped to this
 * turn, so no earlier turn's history can satisfy the assertions.
 */
function replyTurn(scaffold: WebScaffold, sessionId: SessionId, identity: string): ReplyTurn | undefined {
  const events = loggedEvents(scaffold, sessionId);
  let turn: number | undefined;
  let start = 0;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    if (event.type === 'turn/start') { turn = event.data?.turn; start = index; }
    if (event.type !== 'user/message') continue;
    const rpcId = event.data?.source?.rpcId;
    if (rpcId === undefined || !rpcId.startsWith(identity)) continue;
    const end = events.findIndex((candidate, position) => position > index
      && candidate.type === 'turn/end' && candidate.data?.turn === turn);
    return {
      turn,
      settled: end < 0 ? undefined : events[end]!.data?.reason?.kind,
      events: end < 0 ? events.slice(start) : events.slice(start, end + 1),
    };
  }
  return undefined;
}

/** The text of one recorded message. */
function textOf(event: LoggedEvent): string {
  return (event.data?.content ?? []).flatMap(part => typeof part['text'] === 'string' ? [part['text']] : []).join('\n');
}

/** The open-round notices recorded inside one turn. */
function turnNotices(turn: ReplyTurn): LoggedEvent[] {
  return turn.events.filter(event => event.type === 'user/message' && event.data?.source?.kind === 'question-notice');
}

/** Every open-round notice the conversation recorded, whatever turn carried it. */
function recordedNotices(scaffold: WebScaffold, sessionId: SessionId): LoggedEvent[] {
  return loggedEvents(scaffold, sessionId)
    .filter(event => event.type === 'user/message' && event.data?.source?.kind === 'question-notice');
}

/** The identified form replies recorded inside one turn. */
function turnReplies(turn: ReplyTurn, identity: string): LoggedEvent[] {
  return turn.events.filter(event => event.type === 'user/message' && (event.data?.source?.rpcId ?? '').startsWith(identity));
}

/** The open-round notice rows and bodies the transcript draws. */
function noticeRows(page: Page) {
  return page.getByText('Open questions', { exact: true });
}

function noticeBodies(page: Page) {
  return page.getByText(NOTICE_LEAD);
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

/**
 * Open the reply turn and its injected-context group, so the notice the host drew is
 * readable in the capture instead of folded away.
 */
async function expandInjectedContext(page: Page): Promise<void> {
  const expand = async (label: string | RegExp): Promise<void> => {
    const controls = page.getByRole('button', { name: label });
    const count = await controls.count();
    for (let index = count - 1; index >= 0; index -= 1) {
      const control = controls.nth(index);
      if ((await control.getAttribute('aria-expanded').catch(() => null)) !== 'true') {
        await control.click({ timeout: 5_000 }).catch(() => undefined);
      }
    }
  };
  // A completed turn folds its process rows; the latest turn is the answer's own turn, and
  // its injected context is a group of its own once the turn is open.
  await expand(/^Completed in /);
  await expand('Injected context');
  await expand('Context injection');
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

/**
 * Boot the isolated scaffold on this scenario's replay script.
 *
 * The answer's model call is replayed from the test-owned override, so the turn under
 * test settles exactly as a real one does. A scenario that consumed no entry, or one that
 * needed a call it did not declare, fails at the lane's own fixture check.
 */
async function launchReplayScaffold(): Promise<WebScaffold> {
  if (REPLAY_OVERRIDE === undefined) throw new Error('KANBAN_QUESTION_NOTICE_OVERRIDE is required');
  const replayDir = await mkdtemp(join(tmpdir(), 'dsh-kanban-question-notice-'));
  onTestFinished(async () => { await rm(replayDir, { recursive: true, force: true }); });
  return await launchWebScaffold({
    profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] },
    replayFixture: join(replayDir, 'override-only.jsonl'),
    replayOverride: REPLAY_OVERRIDE,
  });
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

/**
 * Wait for the identified reply's own turn to settle successfully, then return it.
 *
 * The settlement is the gate: the recorded reply, the notice, and the counts asserted
 * afterwards all come from this turn and nowhere else. The reply opens the turn after
 * the round was asked, so the turn number is read from the log instead of assumed.
 */
async function settledReplyTurn(page: Page, scaffold: WebScaffold, sessionId: SessionId, roundTurn: number): Promise<ReplyTurn> {
  const identity = identityOf(sessionId, roundTurn);
  const diagnose = () => rawLog(scaffold, sessionId);
  await pollFor(page, 'the reply turn settles successfully',
    () => {
      const turn = replyTurn(scaffold, sessionId, identity);
      if (turn === undefined) return 'no identified reply';
      return turn.settled === 'completed' ? 'completed' : 'turn ' + String(turn.turn) + ' settled: ' + String(turn.settled);
    },
    'completed',
    diagnose);
  const turn = replyTurn(scaffold, sessionId, identity)!;
  // One reply, in this turn, and nothing else that could be mistaken for another one.
  expect(turnReplies(turn, identity)).toHaveLength(1);
  return turn;
}

it('keeps the only open round out of the notice while its answer is still being retired', async () => {
  const scaffold = await launchReplayScaffold();
  let browser: Browser | undefined;
  onTestFinished(async () => { try { await browser?.close(); } finally { await scaffold.close(); } });
  browser = await chromium.launch();
  const page = await newEnglishPage(browser);
  await mkdir(EVIDENCE, { recursive: true });
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  const retirement = holdRetirement(scaffold);

  const sessionId = await openSeededChat(page, scaffold, QUESTION_FIXTURE, 'kanban-question-notice-chat', 'Notice chat', 1);
  await submitAnswer(page, 'Keep the answered round out of the notice.');
  // The answer's turn completes with the replayed reply while retirement is still held.
  const turn = await settledReplyTurn(page, scaffold, sessionId, 1);
  expect(textOf(turnReplies(turn, identityOf(sessionId, 1))[0]!)).toContain('Keep the answered round out of the notice.');
  await pollFor(page, 'retirement held', () => retirement.held(), true, () => rawLog(scaffold, sessionId));

  // The sole open round is answered by this step, so this turn recorded no notice, and
  // the conversation records none anywhere (the session id itself is not a source kind).
  expect(turnNotices(turn)).toHaveLength(0);
  expect(recordedNotices(scaffold, sessionId)).toHaveLength(0);
  // ...and the transcript shows none, in a turn that visibly succeeded.
  await expandInjectedContext(page);
  expect(await noticeRows(page).count()).toBe(0);
  expect(await noticeBodies(page).count()).toBe(0);
  expect(await page.getByText('This turn failed').count()).toBe(0);
  await page.screenshot({ path: join(EVIDENCE, 'question-notice-answered-round.png') });

  // The same round retires only once retirement is released: the suppression above never
  // depended on it.
  retirement.release();
  await pollFor(page, 'answered block still hidden', () => hiddenForms(page), 1, () => rawLog(scaffold, sessionId));
}, 150_000);

it('names only the rounds an answered round with a file leaves open', async () => {
  const scaffold = await launchReplayScaffold();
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
  const turn = await settledReplyTurn(page, scaffold, sessionId, 1);

  // That one reply, in its own turn, carries the answer and its single durable file.
  const reply = turnReplies(turn, identityOf(sessionId, 1))[0]!;
  expect(textOf(reply)).toContain('Answer the oldest round with one file.');
  expect(JSON.stringify(reply.data?.content)).toContain('evidence.txt');
  expect(reply.data!.content!.filter(part => part.type === 'file')).toHaveLength(1);
  await pollFor(page, 'retirement held', () => retirement.held(), true, () => rawLog(scaffold, sessionId));

  // The turn's one notice names the round that is still open and never the answered one.
  const notices = turnNotices(turn);
  expect(notices).toHaveLength(1);
  const notice = textOf(notices[0]!);
  // The notice quotes the pages it names, so the seeded Markdown survives verbatim.
  expect(notice).toContain('Which **release train** should we use?');
  expect(notice).not.toContain('Which **destination** should we use?');
  // The answered block is hidden while its retirement is pending; the other round stays.
  await pollFor(page, 'answered block hidden', () => hiddenForms(page), 1, () => rawLog(scaffold, sessionId));
  // The transcript draws that same notice, readable once the turn is expanded.
  await expandInjectedContext(page);
  await expect.poll(() => noticeBodies(page).count(), { timeout: 20_000 }).toBe(1);
  const shown = (await noticeBodies(page).first().textContent()) ?? '';
  expect(shown).toContain('Which **release train** should we use?');
  expect(shown).not.toContain('Which **destination** should we use?');
  expect(await page.getByText('This turn failed').count()).toBe(0);
  await page.screenshot({ path: join(EVIDENCE, 'question-notice-remaining-round.png') });
  retirement.release();
}, 150_000);

it('keeps an answered round out of the notice in a task conversation', async () => {
  const scaffold = await launchReplayScaffold();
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

  await submitAnswer(page, 'Answer inside the task conversation.');
  const turn = await settledReplyTurn(page, scaffold, sessionId, 1);
  expect(textOf(turnReplies(turn, identityOf(sessionId, 1))[0]!)).toContain('Answer inside the task conversation.');
  await pollFor(page, 'retirement held', () => retirement.held(), true, () => rawLog(scaffold, sessionId));
  // The turn carried the task context, so this really is a task conversation...
  const context = turn.events.filter(event => event.type === 'user/message' && event.data?.source?.kind === 'kanban-task');
  expect(context).toHaveLength(1);
  // ...and the task context is not mistaken for an answer: the sole open round is still
  // excluded, and this turn recorded and drew no notice.
  expect(turnNotices(turn)).toHaveLength(0);
  expect(recordedNotices(scaffold, sessionId)).toHaveLength(0);
  await expandInjectedContext(page);
  expect(await noticeRows(page).count()).toBe(0);
  expect(await noticeBodies(page).count()).toBe(0);
  expect(await page.getByText('This turn failed').count()).toBe(0);
  await page.screenshot({ path: join(EVIDENCE, 'question-notice-task-conversation.png') });
  retirement.release();
}, 150_000);
