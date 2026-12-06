// Plugin-owned real-composition scenario. The runner copies this file into
// $DSH_CHECKOUT/apps/web/tests/ and removes it after the pinned web lane runs.
//
// A revision request started from the dock must reach the owning native conversation as
// one ordinary human prompt that names its round and page, and the agent's own
// `decision_request` call with that page's question ID must replace the page in place:
// same round, same position, same draft.
//
// The same lane holds an unrelated turn open, so the admitted request stays in the native
// queue: the round is pending through a reload, and removing that queued prompt releases
// the round with its draft. The replay then returns the requested page together with a
// dependent page of the same round, so both are applied at turn end, and a later turn that
// returns prose only must leave the round unrevised and recoverable.
//
// The draft is typed here rather than seeded, so the assertions read the real draft-store
// round trip: the request flushes it, the revision keeps what stays valid, and a reload
// restores it.
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { expect, it, onTestFinished } from 'vitest';
import { launchWebScaffold, rawSessionLog, seedSession, type WebScaffold } from './scaffold.ts';
import { newEnglishPage } from './support.ts';

const KANBAN_ROOT = process.env.KANBAN_ROOT!;
const QUESTION_FIXTURE = process.env.KANBAN_QUESTION_REVISION_FIXTURE!;
const REPLAY_OVERRIDE = process.env.KANBAN_QUESTION_REVISION_OVERRIDE!;
const EVIDENCE = join(KANBAN_ROOT, '.verification');
/** Namespace of the request identity a revision request carries. */
const REVISION_PREFIX = 'kanban.question-revision.v1:';
/** Namespace of the request identity a submitted answer carries. */
const ANSWER_PREFIX = 'kanban.question-answer.v1:';
/** The stable identity of the seeded question pages. */
const QUESTION_ID = 'question:kanban-question-call';
const QUESTION_ID_2 = 'question:kanban-question-call-2';
const FORM = { role: 'form', name: 'Questions from the agent' } as const;
const ANSWER = 'Reykjavik.';
const NOTES = 'What counts as one team?';
const DEPENDENT_ANSWER = 'Remote';
const DEPENDENT_NOTES = 'The dependent draft note.';

/** One durable event, read structurally: this lane asserts recorded facts, not types. */
interface LoggedEvent {
  readonly type?: string;
  readonly seq?: number;
  readonly data?: {
    readonly turn?: number;
    readonly name?: string;
    readonly message?: { readonly toolCallId?: string };
    readonly meta?: { readonly replaces?: string; readonly page?: { readonly context?: string } };
    readonly source?: { readonly kind?: string; readonly rpcId?: string };
    readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string } & Record<string, unknown>>;
    readonly reason?: { readonly kind?: string };
  };
}

/** The plugin controller this lane reaches, including the app it is composed with. */
interface QuestionHost {
  readonly app: {
    rounds(sessionId: string): Promise<ReadonlyArray<{
      revision?: { status?: string; questionId?: string };
      answered?: boolean;
      pages: ReadonlyArray<{ questionId: string; contentRevision?: number; page: { context?: string; question?: string } }>;
    }>>;
  };
}

/** The seeded conversation's native agent, for the queue this lane removes from. */
interface LaneAgent {
  readonly status?: string;
  readonly inbox: { readonly nextTurn: ReadonlyArray<{ readonly id: string }>; remove(id: unknown): boolean };
}

function questionHost(scaffold: WebScaffold): QuestionHost {
  const controller = (scaffold.ctx as unknown as { get(name: string): unknown }).get('kanbanController');
  if (controller === undefined) throw new Error('the plugin controller is not mounted');
  return controller as QuestionHost;
}

function agentOf(scaffold: WebScaffold, sessionId: string): LaneAgent {
  const agents = (scaffold.ctx as unknown as { agents: { get(id: unknown): unknown } }).agents;
  const agent = agents.get(sessionId);
  if (agent === undefined) throw new Error('the seeded conversation is not materialized');
  return agent as LaneAgent;
}

/** The raw durable log of one seeded conversation. */
function rawLog(scaffold: WebScaffold, sessionId: string): string {
  const session = scaffold.ctx.sessions.get(sessionId as never);
  if (session === undefined) throw new Error('the seeded conversation is not materialized');
  return rawSessionLog(session);
}

/** Every durable event of one conversation, in order. */
function loggedEvents(scaffold: WebScaffold, sessionId: string): LoggedEvent[] {
  const events: LoggedEvent[] = [];
  for (const line of rawLog(scaffold, sessionId).split('\n')) {
    if (line.trim() === '') continue;
    events.push(JSON.parse(line) as LoggedEvent);
  }
  return events;
}

/** The text of one recorded message. */
function textOf(event: LoggedEvent): string {
  return (event.data?.content ?? []).flatMap(part => typeof part.text === 'string' ? [part.text] : []).join('\n');
}

/** The recorded revision prompts, in order. */
function revisionPrompts(scaffold: WebScaffold, sessionId: string): LoggedEvent[] {
  return loggedEvents(scaffold, sessionId).filter(event =>
    event.type === 'user/message'
    && (event.data?.source?.kind === 'user')
    && (event.data?.source?.rpcId ?? '').startsWith(REVISION_PREFIX));
}

/** The recorded replacement results of the replayed agent turns, in order. */
function replacementResults(scaffold: WebScaffold, sessionId: string): LoggedEvent[] {
  return loggedEvents(scaffold, sessionId).filter(event =>
    event.type === 'tool/result' && (event.data?.meta?.replaces ?? '').length > 0);
}

/** The recorded answer prompts, in order. */
function answerPrompts(scaffold: WebScaffold, sessionId: string): LoggedEvent[] {
  return loggedEvents(scaffold, sessionId).filter(event =>
    event.type === 'user/message'
    && (event.data?.source?.kind === 'user')
    && (event.data?.source?.rpcId ?? '').startsWith(ANSWER_PREFIX));
}

/**
 * Poll one in-page fact, and fail with the durable log and the visible transcript when it
 * never holds. The lane asserts state that only exists in the host, so a bare timeout
 * would say nothing about which half is wrong.
 */
async function pollFor<T>(page: Page, label: string, read: () => T | Promise<T>, expected: T, diagnose: () => string): Promise<void> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = await read();
    if (value === expected) return;
    if (Date.now() >= deadline) {
      const body = await page.locator('body').innerText().catch(() => '');
      throw new Error(label + ': expected ' + JSON.stringify(expected) + ' but read ' + JSON.stringify(value)
        + '\n--- durable log (tail) ---\n' + diagnose().slice(-3000) + '\n--- transcript ---\n' + body.slice(0, 5000));
    }
    await page.waitForTimeout(200);
  }
}

function forms(page: Page) {
  return page.getByRole('form', FORM);
}

async function launchReplayScaffold(): Promise<WebScaffold> {
  if (REPLAY_OVERRIDE === undefined) throw new Error('KANBAN_QUESTION_REVISION_OVERRIDE is required');
  const replayDir = await mkdtemp(join(tmpdir(), 'dsh-kanban-question-revision-'));
  onTestFinished(async () => { await rm(replayDir, { recursive: true, force: true }); });
  return await launchWebScaffold({
    profile: { packages: [{ dir: KANBAN_ROOT, enabled: true }] },
    replayFixture: join(replayDir, 'override-only.jsonl'),
    replayOverride: REPLAY_OVERRIDE,
    // Paced chunks give the lane a window to interrupt the last turn mid-stream, so the
    // group is bound and no replacement call completes.
    paceMs: 40,
  });
}

/** Seed the open question round, attach it to the workspace, and open its conversation. */
async function openSeededChat(page: Page, scaffold: WebScaffold, fixture: string, id: string, title: string): Promise<string> {
  const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd);
  const sessionId = await seedSession(scaffold, await readFile(fixture, 'utf8'), id);
  await scaffold.ctx.sessionController.rename({ sessionId, title });
  await workspace.attachSession(sessionId);
  await page.reload({ waitUntil: 'load' });
  await page.getByLabel('Sessions', { exact: true }).getByText(title, { exact: true }).click();
  await pollFor(page, 'dock rounds', () => forms(page).count(), 1, () => rawLog(scaffold, sessionId));
  return String(sessionId);
}

/** Open the conversation again after a reload, so the restored state is what is asserted. */
async function reopenChat(page: Page, scaffold: WebScaffold, sessionId: string, title: string): Promise<void> {
  await page.reload({ waitUntil: 'load' });
  await page.getByLabel('Sessions', { exact: true }).getByText(title, { exact: true }).click();
  await pollFor(page, 'restored round', () => forms(page).count(), 1, () => rawLog(scaffold, sessionId));
}

/** Ask for a revision on the page the form presents and confirm the reason step. */
async function requestRevision(page: Page): Promise<void> {
  const form = forms(page).first();
  await form.getByRole('button', { name: 'Request revision', exact: true }).click();
  await form.getByRole('combobox', { name: 'Reason' }).waitFor({ state: 'visible', timeout: 10_000 });
  await form.getByRole('button', { name: 'Send revision request', exact: true }).click();
}

it('holds a queued revision through reload, releases it when removed, then replaces a dependent page', async () => {
  const scaffold = await launchReplayScaffold();
  let browser: Browser | undefined;
  onTestFinished(async () => { try { await browser?.close(); } finally { await scaffold.close(); } });
  browser = await chromium.launch();
  const page = await newEnglishPage(browser);
  await mkdir(EVIDENCE, { recursive: true });
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();

  const sessionId = await openSeededChat(page, scaffold, QUESTION_FIXTURE, 'kanban-question-revision-chat', 'Revision chat');
  const app = questionHost(scaffold).app;
  const diagnose = () => rawLog(scaffold, sessionId);

  // The person's draft covers both pages of the round.
  const form = forms(page).first();
  await form.getByRole('textbox', { name: 'Your answer' }).fill(ANSWER);
  await form.getByRole('textbox', { name: 'Notes for this answer' }).fill(NOTES);
  await form.getByRole('button', { name: 'Next', exact: true }).click();
  await form.getByRole('radio', { name: new RegExp(DEPENDENT_ANSWER) }).check();
  await form.getByRole('textbox', { name: 'Notes for this answer' }).fill(DEPENDENT_NOTES);
  await form.getByRole('button', { name: 'Back', exact: true }).click();

  // An unrelated turn is held open by streaming, so the revision prompt waits in the
  // native queue and no tool approval stands between the request and its assertion.
  const controller = (scaffold.ctx as unknown as { sessionController: { prompt(input: unknown, signal?: AbortSignal): Promise<unknown> } }).sessionController;
  await controller.prompt({ sessionId, requestId: 'lane-hold-1', mode: 'queue', content: [{ type: 'text', text: 'Hold the turn open.' }] }, AbortSignal.timeout(30_000));
  await pollFor(page, 'the unrelated turn started', () => agentOf(scaffold, sessionId).status, 'running', diagnose);

  // The admitted request is pending while its prompt is queued, not when a turn claims it.
  await requestRevision(page);
  await pollFor(page, 'the queued request is pending', async () => (await app.rounds(sessionId))[0]?.revision?.status, 'pending', diagnose);

  // Reloading restores the wait and the draft, and never sends the message again.
  await reopenChat(page, scaffold, sessionId, 'Revision chat');
  const pending = forms(page).first();
  await pending.getByText('Revising question 1…').waitFor({ state: 'visible', timeout: 20_000 });
  expect(await pending.getByRole('textbox', { name: 'Your answer' }).inputValue()).toBe(ANSWER);
  expect(await pending.getByRole('textbox', { name: 'Notes for this answer' }).inputValue()).toBe(NOTES);
  expect(await pending.getByRole('button', { name: 'Next', exact: true }).isEnabled()).toBe(false);
  expect(await pending.getByRole('button', { name: 'Dismiss', exact: true }).isEnabled()).toBe(false);
  expect(revisionPrompts(scaffold, sessionId)).toHaveLength(0);
  await page.screenshot({ path: join(EVIDENCE, 'question-revision-queued-reload.png') });

  // Removing the queued prompt releases the round without a recorded message.
  const inbox = agentOf(scaffold, sessionId).inbox;
  const queued = inbox.nextTurn;
  expect(queued).toHaveLength(1);
  expect(inbox.remove(queued[0]!.id)).toBe(true);
  await pollFor(page, 'the removed request releases the round', async () => (await app.rounds(sessionId))[0]?.revision?.status, undefined, diagnose);
  const released = await app.rounds(sessionId);
  expect(released[0]!.revision).toBeUndefined();
  expect(released[0]!.pages[0]!.page.context).toBeUndefined();
  expect(released[0]!.pages[1]!.page.question).toBe('Which **database** should we use?');
  expect(released[0]!.pages[1]!.contentRevision).toBe(0);
  expect(revisionPrompts(scaffold, sessionId)).toHaveLength(0);
  const unlocked = forms(page).first();
  await unlocked.getByRole('button', { name: 'Request revision', exact: true }).waitFor({ state: 'visible', timeout: 30_000 });
  expect(await unlocked.getByRole('textbox', { name: 'Your answer' }).inputValue()).toBe(ANSWER);
  expect(await unlocked.getByRole('button', { name: 'Next', exact: true }).isEnabled()).toBe(true);
  // The draft survives the released wait, including the dependent page's answer and Notes.
  await unlocked.getByRole('button', { name: 'Next', exact: true }).click();
  expect(await unlocked.getByRole('radio', { name: new RegExp(DEPENDENT_ANSWER) }).isChecked()).toBe(true);
  expect(await unlocked.getByRole('textbox', { name: 'Notes for this answer' }).inputValue()).toBe(DEPENDENT_NOTES);
  await unlocked.getByRole('button', { name: 'Back', exact: true }).click();
  await page.screenshot({ path: join(EVIDENCE, 'question-revision-queued-removed.png') });

  // A new request is claimed immediately by the idle conversation.
  await requestRevision(page);
  await pollFor(page, 'one recorded revision prompt', () => revisionPrompts(scaffold, sessionId).length, 1, diagnose);
  const request = revisionPrompts(scaffold, sessionId)[0]!;
  expect(request.data?.source?.kind).toBe('user');
  expect(request.data?.source?.rpcId?.startsWith(REVISION_PREFIX + encodeURIComponent('question-round:' + sessionId + ':1') + ':' + encodeURIComponent(QUESTION_ID) + ':')).toBe(true);
  const promptText = textOf(request);
  expect(promptText).toContain('Revise question 1 (More context)');
  expect(promptText).toContain(NOTES);
  expect(promptText).not.toContain(ANSWER);
  expect(promptText).not.toContain('Attached files');

  // The requested page and its dependent page are applied together at turn end.
  await pollFor(page, 'the pages are revised in place', async () => (await app.rounds(sessionId))[0]?.revision?.status, 'updated', diagnose);
  const rounds = await app.rounds(sessionId);
  expect(rounds[0]!.pages).toHaveLength(2);
  expect(rounds[0]!.pages[0]!.questionId).toBe(QUESTION_ID);
  expect(rounds[0]!.pages[0]!.contentRevision).toBe(0);
  expect(rounds[0]!.pages[0]!.page.context).toBe('A team is a group with one lead and a shared queue.');
  expect(rounds[0]!.pages[1]!.questionId).toBe(QUESTION_ID_2);
  expect(rounds[0]!.pages[1]!.contentRevision).toBe(1);
  expect(rounds[0]!.pages[1]!.page.question).toBe('Which **database** should we use, and why?');
  // The intermediate staged wording is never published on its own: the final root call
  // restores the wording and adds context, so only the dependency needs a new answer.
  expect(replacementResults(scaffold, sessionId).map(event => event.data?.meta?.replaces)).toEqual([QUESTION_ID, QUESTION_ID, QUESTION_ID_2]);

  // The notice names both pages; the context-only page keeps its answer, the dependent one
  // keeps its Notes and needs a new answer.
  await form.getByText('Questions 1 and 2 updated').waitFor({ state: 'visible', timeout: 20_000 });
  await form.getByText('1: Answer kept').waitFor({ state: 'visible' });
  await form.getByText('2: Answer again').waitFor({ state: 'visible' });
  expect(await form.getByRole('textbox', { name: 'Your answer' }).inputValue()).toBe(ANSWER);
  await form.getByRole('button', { name: 'Go to question 2', exact: true }).click();
  expect(await form.getByRole('textbox', { name: 'Notes for this answer' }).inputValue()).toBe(DEPENDENT_NOTES);
  expect(await form.getByRole('radio', { name: new RegExp(DEPENDENT_ANSWER) }).isChecked()).toBe(false);
  await page.screenshot({ path: join(EVIDENCE, 'question-revision-updated.png') });
  await form.getByRole('button', { name: 'Back', exact: true }).click();

  // Reloading restores the applied revision and the draft, without resending the request.
  await reopenChat(page, scaffold, sessionId, 'Revision chat');
  const restored = forms(page).first();
  await restored.getByText('Questions 1 and 2 updated').waitFor({ state: 'visible', timeout: 20_000 });
  expect(await restored.getByRole('textbox', { name: 'Your answer' }).inputValue()).toBe(ANSWER);
  await restored.getByRole('button', { name: 'Next', exact: true }).click();
  expect(await restored.getByRole('textbox', { name: 'Notes for this answer' }).inputValue()).toBe(DEPENDENT_NOTES);
  expect(await restored.getByRole('radio', { name: new RegExp(DEPENDENT_ANSWER) }).isChecked()).toBe(false);
  await restored.getByRole('button', { name: 'Back', exact: true }).click();
  expect(revisionPrompts(scaffold, sessionId)).toHaveLength(1);

  // A turn that returns prose only leaves the page unrevised and the round recoverable.
  await requestRevision(page);
  await pollFor(page, 'the second request is recorded', () => revisionPrompts(scaffold, sessionId).length, 2, diagnose);
  await pollFor(page, 'the round reports the unrevised state', async () => (await app.rounds(sessionId))[0]?.revision?.status, 'failed', diagnose);
  const failed = forms(page).first();
  await failed.getByText('Question 1 wasn’t revised').waitFor({ state: 'visible', timeout: 20_000 });
  expect(await failed.getByRole('button', { name: 'Request revision again', exact: true }).count()).toBe(1);
  // The original question is answerable again with its draft intact.
  expect(await failed.getByRole('textbox', { name: 'Your answer' }).inputValue()).toBe(ANSWER);
  expect(await failed.getByRole('button', { name: 'Next', exact: true }).isEnabled()).toBe(true);
  expect(await failed.getByRole('button', { name: 'Dismiss', exact: true }).isEnabled()).toBe(true);
  expect((await app.rounds(sessionId))[0]!.pages[0]!.page.context).toBe('A team is a group with one lead and a shared queue.');
  await page.screenshot({ path: join(EVIDENCE, 'question-revision-failed.png') });

  // An interrupted turn stages a replacement that must never publish.
  const replacementsBeforeInterrupt = replacementResults(scaffold, sessionId).length;
  const contextBeforeInterrupt = (await app.rounds(sessionId))[0]!.pages[0]!.page.context;
  await requestRevision(page);
  await pollFor(page, 'the third request is recorded', () => revisionPrompts(scaffold, sessionId).length, 3, diagnose);
  const canceller = (scaffold.ctx as unknown as { sessionController: { cancel(input: unknown): unknown } }).sessionController;
  canceller.cancel({ sessionId });
  await pollFor(page, 'the interrupted turn recorded its abort', () => loggedEvents(scaffold, sessionId).some(event => event.type === 'turn/end' && event.data?.reason?.kind === 'aborted'), true, diagnose);
  await pollFor(page, 'the interrupted request is reported unrevised', async () => (await app.rounds(sessionId))[0]?.revision?.status, 'failed', diagnose);
  const interrupted = await app.rounds(sessionId);
  expect(interrupted[0]!.pages[0]!.page.context).toBe(contextBeforeInterrupt);
  expect(interrupted[0]!.pages[0]!.contentRevision).toBe(0);
  expect(replacementResults(scaffold, sessionId)).toHaveLength(replacementsBeforeInterrupt);
  const interruptedForm = forms(page).first();
  await interruptedForm.getByText('Question 1 wasn’t revised').waitFor({ state: 'visible', timeout: 20_000 });
  expect(await interruptedForm.getByRole('button', { name: 'Request revision again', exact: true }).count()).toBe(1);
  expect(await interruptedForm.getByRole('textbox', { name: 'Your answer' }).inputValue()).toBe(ANSWER);
  await page.screenshot({ path: join(EVIDENCE, 'question-revision-interrupted.png') });

  // The final answer goes through the same host boundary: one admission, one retirement,
  // and no client-side prompt or separate retirement call.
  const answering = forms(page).first();
  await answering.getByRole('button', { name: 'Next', exact: true }).click();
  await answering.getByRole('radio', { name: new RegExp(DEPENDENT_ANSWER) }).check();
  // Submit lives on the round's Additional Notes slide, which is the form's final page.
  await answering.getByRole('button', { name: 'Next', exact: true }).click();
  await answering.getByRole('button', { name: 'Submit', exact: true }).click();
  await pollFor(page, 'one recorded answer prompt', () => answerPrompts(scaffold, sessionId).length, 1, diagnose);
  const answer = answerPrompts(scaffold, sessionId)[0]!;
  expect(answer.data?.source?.rpcId?.startsWith(ANSWER_PREFIX + encodeURIComponent('question-round:' + sessionId + ':1') + ':')).toBe(true);
  expect(textOf(answer)).toContain(ANSWER);
  expect(textOf(answer)).toContain(DEPENDENT_ANSWER);
  await pollFor(page, 'the answered round leaves the dock', () => forms(page).count(), 0, diagnose);
  expect((await app.rounds(sessionId)).find(round => round.pages[0]?.questionId === QUESTION_ID)?.answered).toBe(true);
  await page.screenshot({ path: join(EVIDENCE, 'question-revision-answered.png') });
}, 180_000);
