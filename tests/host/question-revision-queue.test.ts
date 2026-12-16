import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KanbanApp } from '../../src/host/app.js';
import { TaskAttachmentStore } from '../../src/host/task-attachments/store.js';
import type { QuestionDraftStore, QuestionRevisionStore, QuestionStore } from '../../src/host/question-storage.js';
import { questionRevisionRequestOf } from '../../src/shared/question-revision.js';
import { answeredRoundIdOf } from '../../src/shared/question-answer-request.js';
import type { QuestionDraftContent } from '../../src/shared/types.js';
import { fixture } from './helpers.js';
import { call, choice, end, revisionRequest, revisionResult, result, turnStart } from '../questions/fixtures.js';

const SESSION = 'session-revision';
const ROUND = 'question-round:' + SESSION + ':1';
const PAGE = 'question:page-1';
const initialVersions = [PAGE, 'question:page-2'].map(questionId => ({ questionId, contentRevision: 0 }));
const active: Array<Awaited<ReturnType<typeof fixture>> | KanbanApp> = [];
afterEach(async () => { for (const value of active.splice(0)) { if (value instanceof KanbanApp) await value.close(); else await value.close(); } });

function stores() {
  const questions = new Map<string, unknown>();
  const drafts = new Map<string, unknown>();
  const revisions = new Map<string, unknown>();
  // Persistence failures are injected independently for the two request prerequisites.
  const state = { failDraft: false, failAttempts: false };
  const questionStore: QuestionStore = {
    load: id => questions.get(id) as never,
    save: async (id, record) => { questions.set(id, structuredClone(record)); },
    remove: async id => questions.delete(id),
    ids: () => [...questions.keys()],
  };
  const questionDraftStore: QuestionDraftStore = {
    load: id => drafts.get(id) as never,
    save: async (id, record) => {
      if (state.failDraft) throw new Error('Draft store is unavailable.');
      drafts.set(id, structuredClone(record));
    },
    remove: async id => drafts.delete(id),
    records: () => [...drafts].map(([sessionId, record]) => ({ sessionId, updatedAt: (record as { updatedAt: string }).updatedAt })),
  };
  const questionRevisionStore: QuestionRevisionStore = {
    load: id => revisions.get(id) as never,
    save: async (id, record) => {
      if (state.failAttempts) throw new Error('Attempt store is unavailable.');
      revisions.set(id, structuredClone(record));
    },
    remove: async id => revisions.delete(id),
  };
  return { questionStore, questionDraftStore, questionRevisionStore, attempts: revisions, state };
}

const draft: QuestionDraftContent = {
  draftRevision: 1,
  answers: { 'page-1': { choices: ['Local'], text: '', other: '', notes: 'What counts as one team?', revision: 0 } },
  generalNotes: '',
  active: { kind: 'page', callId: 'page-1' },
};

async function seed(f: Awaited<ReturnType<typeof fixture>>): Promise<void> {
  for (const event of [call(1, 1, 'page-1'), result(2, 1, 'page-1'), call(3, 1, 'page-2'), result(4, 1, 'page-2', choice), end(5, 1)]) f.app.observe(SESSION, event);
}

describe('durable revision admission', () => {
  it('keeps a queued request pending across reload and releases it when the queue loses it', async () => {
    const store = stores();
    const first = await fixture(store);
    active.push(first);
    // An unrelated turn is running, so the native queue holds the request.
    first.sessions.busy.add(SESSION);
    await seed(first);
    const before = first.sessions.sent.length;
    const { requestId } = await first.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft });

    // Exactly one ordinary prompt, carrying the request identity and the page Notes.
    expect(first.sessions.sent.slice(before)).toHaveLength(1);
    expect(first.sessions.sent.at(-1)!.text).toBe('Revise question 1 (More context): What counts as one team?');
    expect(questionRevisionRequestOf(first.sessions.sent.at(-1)!.requestId)).toMatchObject({ roundId: ROUND, questionId: PAGE });

    // The durable attempt is the pending state every view sees, and retirement is refused.
    expect((await first.app.rounds(SESSION))[0]!.revision).toMatchObject({ status: 'pending', requestId, questionId: PAGE });
    await expect(first.app.dismissQuestions(SESSION, ROUND)).rejects.toMatchObject({ code: 'QUESTION_REVISION_PENDING' });
    await expect(first.app.answerQuestionRound(SESSION, ROUND)).rejects.toMatchObject({ code: 'QUESTION_REVISION_PENDING' });
    // The model-facing eligibility is transcript-only: an unconsumed attempt is not a
    // replaceable request yet.
    expect(await first.app.openQuestionRevisions(SESSION)).toHaveLength(0);

    // Reload: a fresh host over the same durable stores, with the same native queue fact.
    await new Promise(resolve => setTimeout(resolve, 300));
    const second = await fixture(store);
    active.push(second);
    second.sessions.busy.add(SESSION);
    expect((await second.app.rounds(SESSION))[0]!.revision).toMatchObject({ status: 'pending', requestId });
    expect(second.sessions.sent).toHaveLength(0); // reload never re-admits the prompt

    // Still queued but idle keeps the wait; losing the queued prompt restores the round.
    second.sessions.busy.delete(SESSION);
    second.sessions.queued.add(SESSION);
    expect((await second.app.rounds(SESSION))[0]!.revision?.status).toBe('pending');
    second.sessions.queued.delete(SESSION);
    expect((await second.app.rounds(SESSION))[0]!.revision).toBeUndefined();
    // The durable removal is debounced, so the applied record clears once the lane runs.
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(store.attempts.has(SESSION)).toBe(false);
    expect(second.sessions.sent).toHaveLength(0);
  });

  it('records the attempt before admission and clears it when admission fails', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    f.sessions.failSend = true;
    await expect(f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'Different options', draft }))
      .rejects.toMatchObject({ code: 'QUESTION_REVISION_ADMISSION_FAILED' });
    expect((await f.app.rounds(SESSION))[0]!.revision).toBeUndefined();
    expect(store.attempts.has(SESSION)).toBe(false);
    // The draft the person composed is durable even though the prompt was refused.
    expect((await f.app.questionDrafts(SESSION))[ROUND]!.answers['page-1']!.notes).toBe('What counts as one team?');
  });

  it('drops the attempt once the transcript records the request and applies the replacement', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    f.sessions.busy.add(SESSION);
    const { requestId } = await f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft });
    const nonce = requestId.slice(requestId.lastIndexOf(':') + 1);
    // The native turn claims the queued prompt and the agent replaces the page.
    for (const event of [
      revisionRequest(6, ROUND, PAGE, nonce),
      turnStart(7, 2),
      call(8, 2, 'revision-1'),
      revisionResult(9, 2, 'revision-1', PAGE, { ...choice, context: 'A team is a group with one lead.' }),
      end(10, 2),
    ]) f.app.observe(SESSION, event);
    f.sessions.busy.delete(SESSION);
    const round = (await f.app.rounds(SESSION))[0]!;
    expect(round.revision).toMatchObject({ status: 'updated' });
    expect(round.pages[0]!.page.context).toBe('A team is a group with one lead.');
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(store.attempts.has(SESSION)).toBe(false);
    // The transcript owns the round now, so its retirement is allowed again.
    await expect(f.app.dismissQuestions(SESSION, ROUND)).resolves.toBeDefined();
  });

  it('lets the latest attempt own the lock over an older published outcome', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    // A first request is consumed and published.
    const { requestId: first } = await f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft });
    const nonce = first.slice(first.lastIndexOf(':') + 1);
    for (const event of [
      revisionRequest(6, ROUND, PAGE, nonce),
      turnStart(7, 2),
      call(8, 2, 'revision-1'),
      revisionResult(9, 2, 'revision-1', PAGE, { ...choice, context: 'Published once.' }),
      end(10, 2),
    ]) f.app.observe(SESSION, event);
    expect((await f.app.rounds(SESSION))[0]!.revision).toMatchObject({ status: 'updated' });

    // A second request queues behind active work: it owns the pending state, not the old
    // updated state, and every competing action is refused.
    f.sessions.busy.add(SESSION);
    const { requestId: second } = await f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'Different options', draft });
    expect(second).not.toBe(first);
    expect((await f.app.rounds(SESSION))[0]!.revision).toMatchObject({ status: 'pending', requestId: second });
    await expect(f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft }))
      .rejects.toMatchObject({ code: 'QUESTION_REVISION_PENDING' });
    await expect(f.app.dismissQuestions(SESSION, ROUND)).rejects.toMatchObject({ code: 'QUESTION_REVISION_PENDING' });
    await expect(f.app.admitQuestionAnswer({ sessionId: SESSION, roundId: ROUND, pageVersions: initialVersions, content: [{ type: 'text', text: 'Answer' }] }))
      .rejects.toMatchObject({ code: 'QUESTION_REVISION_PENDING' });
    expect(f.sessions.sent).toHaveLength(2);
  });

  it('releases the round when only its own queued prompt is removed', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    f.sessions.exactQueue = true;
    const { requestId } = await f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft });
    f.sessions.promptIds.add(requestId);
    // Another prompt remains queued and pending work stays busy: neither may mask removal.
    f.sessions.promptIds.add('another-prompt');
    f.sessions.queued.add(SESSION);
    f.sessions.busy.add(SESSION);
    expect((await f.app.rounds(SESSION))[0]!.revision?.status).toBe('pending');
    f.sessions.promptIds.delete(requestId);
    expect((await f.app.rounds(SESSION))[0]!.revision).toBeUndefined();
    expect(f.sessions.sent).toHaveLength(1);
  });

  it('drops a lost admitted request without ever re-admitting it', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    f.sessions.exactQueue = true; // The prompt is already gone from the queue.
    const { requestId } = await f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft });
    expect(requestId).toBeTruthy();
    expect((await f.app.rounds(SESSION))[0]!.revision).toBeUndefined();
    await f.app.rounds(SESSION);
    expect(f.sessions.sent).toHaveLength(1);
  });

  it('sends no prompt when the draft or the attempt cannot be persisted', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    store.state.failDraft = true;
    await expect(f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft }))
      .rejects.toMatchObject({ code: 'QUESTION_DRAFT_NOT_SAVED' });
    expect(f.sessions.sent).toHaveLength(0);
    expect(store.attempts.has(SESSION)).toBe(false);

    store.state.failDraft = false;
    store.state.failAttempts = true;
    await expect(f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft }))
      .rejects.toMatchObject({ code: 'QUESTION_REVISION_NOT_SAVED' });
    expect(f.sessions.sent).toHaveLength(0);
    expect(store.attempts.has(SESSION)).toBe(false);
    expect((await f.app.rounds(SESSION))[0]!.revision).toBeUndefined();
  });

  it('admits one structured answer and retires the round in the same host decision', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    const content = [
      { type: 'file' as const, receiptId: 'receipt-1' },
      { type: 'text' as const, text: 'Use the approved implementation.' },
    ];
    const remaining = await f.app.admitQuestionAnswer({ sessionId: SESSION, roundId: ROUND, pageVersions: initialVersions, content });
    const sent = f.sessions.sent.at(-1)!;
    expect(sent).toMatchObject({ text: 'Use the approved implementation.', files: ['receipt-1'] });
    expect(answeredRoundIdOf(sent.requestId)).toBe(ROUND);
    expect(remaining.find(round => round.id === ROUND)?.answered).toBe(true);
    expect((await f.app.rounds(SESSION)).find(round => round.id === ROUND)?.answered).toBe(true);
    // The retired round accepts nothing further.
    await expect(f.app.admitQuestionAnswer({ sessionId: SESSION, roundId: ROUND, pageVersions: initialVersions, content })).rejects.toMatchObject({ code: 'QUESTION_ROUND_NOT_FOUND' });
  });

  it('serializes a revision against a structured answer so exactly one is admitted', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    const [answer, revision] = await Promise.allSettled([
      f.app.admitQuestionAnswer({ sessionId: SESSION, roundId: ROUND, pageVersions: initialVersions, content: [{ type: 'text', text: 'Answer' }] }),
      f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft }),
    ]);
    expect(f.sessions.sent).toHaveLength(1);
    expect([answer.status, revision.status].filter(status => status === 'fulfilled')).toHaveLength(1);
  });

  it('keeps a current answer when a lagging view writes a larger counter with an older page stamp', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    await f.app.saveQuestionDraft(SESSION, ROUND, {
      ...draft,
      draftRevision: 5,
      answers: { 'page-1': { choices: ['Remote'], text: '', other: '', notes: 'Current.', revision: 1 } },
    });
    await f.app.saveQuestionDraft(SESSION, ROUND, {
      ...draft,
      draftRevision: 6,
      answers: { 'page-1': { choices: ['Local'], text: '', other: '', notes: 'Older view.', revision: 0 } },
    });
    expect((await f.app.questionDrafts(SESSION))[ROUND]!.answers['page-1']).toMatchObject({ choices: ['Remote'], notes: 'Current.' });
  });

  it('accepts a same-content slide-only save and refuses a clear while a revision waits', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    await f.app.saveQuestionDraft(SESSION, ROUND, { ...draft, draftRevision: 5, active: { kind: 'page', callId: 'page-1' } });
    await f.app.saveQuestionDraft(SESSION, ROUND, { ...draft, draftRevision: 5, active: { kind: 'notes' } });
    expect((await f.app.questionDrafts(SESSION))[ROUND]!.active).toEqual({ kind: 'notes' });
    // The wait keeps the draft it captured through a stale clear.
    f.sessions.busy.add(SESSION);
    await f.app.requestQuestionRevision({ sessionId: SESSION, roundId: ROUND, questionId: PAGE, reason: 'More context', draft });
    await f.app.saveQuestionDraft(SESSION, ROUND, null);
    expect((await f.app.questionDrafts(SESSION))[ROUND]).toBeDefined();
  });

  it('refuses an answer prepared before a completed revision without admitting its prompt', async () => {
    const f = await fixture(stores());
    active.push(f);
    await seed(f);
    for (const event of [turnStart(6, 2), revisionRequest(7, ROUND, PAGE), call(8, 2, 'revision-1'),
      revisionResult(9, 2, 'revision-1', PAGE, { ...choice, question: 'Which updated option works?' }), end(10, 2)]) f.app.observe(SESSION, event);
    const input = { sessionId: SESSION, roundId: ROUND, pageVersions: initialVersions, content: [{ type: 'text' as const, text: 'Answer' }, { type: 'file' as const, receiptId: 'receipt-1' }] };
    await expect(f.app.admitQuestionAnswer(input)).rejects.toMatchObject({ code: 'QUESTION_ANSWER_OUTDATED' });
    expect(f.sessions.sent).toHaveLength(0);
    expect((await f.app.rounds(SESSION))[0]!.answered).toBe(false);
    await f.app.admitQuestionAnswer({ ...input, pageVersions: [{ questionId: PAGE, contentRevision: 1 }, initialVersions[1]!] });
    expect(f.sessions.sent).toHaveLength(1);
    expect(f.sessions.sent[0]!.files).toEqual(['receipt-1']);
  });

  it('keeps accepted content and linked bytes safe across two draft views', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kanban-revision-files-'));
    const f = await fixture({ ...stores(), answerAttachments: new TaskAttachmentStore(directory) });
    active.push(f);
    try {
      await seed(f);
      for (const event of [turnStart(6, 2), revisionRequest(7, ROUND, PAGE), call(8, 2, 'revision-1'),
        revisionResult(9, 2, 'revision-1', PAGE, { ...choice, question: 'Which updated option works?' }), end(10, 2)]) f.app.observe(SESSION, event);
      const bytes = 'YWJj';
      const file = await f.app.saveQuestionAttachment(SESSION, 'draft.txt', bytes);
      const current = { ...draft, draftRevision: 5,
        answers: { 'page-1': { ...draft.answers['page-1']!, revision: 1 } },
        generalNotes: 'Original notes', pageAttachments: { 'page-1': [file] }, attachmentOrder: [file.id] };
      await f.app.saveQuestionDraft(SESSION, ROUND, current);
      const stale: QuestionDraftContent = { ...draft, draftRevision: 7, answers: {}, generalNotes: 'Old tab', active: { kind: 'notes' } };
      // A stale tab's immediate cleanup may reach the host before its debounced save.
      await f.app.removeQuestionAttachment(SESSION, { id: file.id });
      await f.app.saveQuestionDraft(SESSION, ROUND, stale);
      const afterStale = (await f.app.questionDrafts(SESSION))[ROUND]!;
      expect(afterStale).toMatchObject({ draftRevision: 5, active: { kind: 'notes' }, answers: current.answers,
        generalNotes: current.generalNotes, pageAttachments: current.pageAttachments });
      await expect(f.app.readQuestionAttachment(SESSION, { id: file.id })).resolves.toEqual({ name: 'draft.txt', data: bytes });

      // The still-mounted current tab advances from 5 to 6, not from stale 7.
      const edited = { ...current, draftRevision: 6, generalNotes: 'New notes',
        answers: { 'page-1': { ...current.answers['page-1'], choices: [] } } };
      await f.app.saveQuestionDraft(SESSION, ROUND, edited);
      expect((await f.app.questionDrafts(SESSION))[ROUND]).toMatchObject({ draftRevision: 6,
        answers: edited.answers, generalNotes: 'New notes', pageAttachments: current.pageAttachments });
      await f.app.saveQuestionDraft(SESSION, ROUND, { ...edited, draftRevision: 7, pageAttachments: {}, attachmentOrder: [] });
      expect((await f.app.questionDrafts(SESSION))[ROUND]!.pageAttachments).toBeUndefined();
      await expect(f.app.readQuestionAttachment(SESSION, { id: file.id })).rejects.toMatchObject({ code: 'ATTACHMENT_MISSING' });

      // A late save can still name the old file; it must not resurrect a broken link.
      await f.app.saveQuestionDraft(SESSION, ROUND, { ...edited, draftRevision: 8, generalNotes: 'Keep this edit' });
      expect((await f.app.questionDrafts(SESSION))[ROUND]).toMatchObject({ generalNotes: 'Keep this edit' });
      expect((await f.app.questionDrafts(SESSION))[ROUND]!.pageAttachments).toBeUndefined();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('refuses a stale draft write so a newer answer survives', async () => {
    const store = stores();
    const f = await fixture(store);
    active.push(f);
    await seed(f);
    const current: QuestionDraftContent = { ...draft, draftRevision: 5, answers: { 'page-1': { choices: ['Remote'], text: '', other: '', notes: 'Current.', revision: 0 } } };
    const stale: QuestionDraftContent = { ...draft, draftRevision: 4, answers: { 'page-1': { choices: ['Local'], text: '', other: '', notes: 'Older view.', revision: 0 } } };
    await f.app.saveQuestionDraft(SESSION, ROUND, current);
    await f.app.saveQuestionDraft(SESSION, ROUND, stale);
    expect((await f.app.questionDrafts(SESSION))[ROUND]!.answers['page-1']).toMatchObject({ choices: ['Remote'], notes: 'Current.' });
    // A navigation-only write at the same content version cannot overwrite either.
    await f.app.saveQuestionDraft(SESSION, ROUND, { ...stale, draftRevision: 5 });
    expect((await f.app.questionDrafts(SESSION))[ROUND]!.answers['page-1']!.choices).toEqual(['Remote']);
  });
});
