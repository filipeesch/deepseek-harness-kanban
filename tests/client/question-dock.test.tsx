// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import { QuestionDock, createQuestionDockServices, type QuestionDockProps, type QuestionDockServices } from '../../src/client/question-dock.js';
import type { QuestionRoundView } from '../../src/client/question-round-cache.js';
import type { QuestionDraftContent, QuestionRound } from '../../src/shared/types.js';
import { QuestionDraftState } from '../../src/client/question-draft-state.js';
import { createAnswerFileDelivery } from '../../src/client/answer-files.js';
import { questionRevisionRequestOf } from '../../src/shared/question-revision.js';

/** The question-only bridge the composition root supplies, with no board state. */
function bridge(): Parameters<typeof createQuestionDockServices>[0]['bridge'] {
  return {
    questionsView: observable<QuestionRoundView>({ rounds: [], errors: new Map() }),
    questionDrafts: { read: () => undefined, update: () => {}, clear: () => {}, flush: async () => {} },
    questions: { isSubmitted: () => false, focusedRoundId: undefined, submit: () => {}, settle: () => {}, rollback: () => {} },
    retry: () => {},
    trackQuestions: () => () => {},
    retryQuestions: () => {},
    assertSubmissionAllowed: () => {},
    dismissQuestions: async () => [],
    answerQuestions: async () => [],
    noteRetirementFailure: () => {},
    clearRetirementFailure: () => {},
    requestQuestionRevision: async request => { void request; return 'request-1'; },
    admitQuestionAnswer: async request => { void request; return []; },
  };
}

/** The dock's contracts must never carry a board-update status again. */
type DockContractStatus =
  | Extract<keyof QuestionDockServices, 'status'>
  | Extract<keyof QuestionDockProps, 'status'>
  | Extract<keyof Parameters<typeof createQuestionDockServices>[0], 'status'>;
// Compile-time guard: reintroducing `status` on any of those contracts makes this fail.
const dockCarriesNoStatus: DockContractStatus extends never ? true : false = true;

function observable<T>(value: T): HostObservable<T> {
  return { getSnapshot: () => value, subscribe: () => () => {} };
}

const round: QuestionRound = {
  id: 'round-1', sessionId: 'session-1', turnId: '1', complete: true, answered: false,
  pages: [{ callId: 'call-1', sequence: 0, page: { question: 'Which storage should we use?', type: 'exclusive' }, questionId: 'question:call-1', contentRevision: 0 }],
};

function services(view: QuestionRoundView, retry = vi.fn(), overrides: Partial<QuestionDockServices> = {}): QuestionDockServices {
  // The dock keeps failed retirements in the view, so the stub view is mutable too.
  const live = liveObservable<QuestionRoundView>(view);
  const failuresOf = (current: QuestionRoundView) => current.retirements ?? [];
  return {
    view: live.source,
    track: () => () => {},
    retry,
    isSubmitted: () => false,
    focusedRoundId: () => undefined,
    submit: () => {},
    settle: () => {},
    rollback: () => {},
    assertSubmissionAllowed: () => {},
    dismiss: async () => [],
    answer: async () => [],
    noteRetirementFailure: (sessionId, roundId, message) => {
      const current = live.source.getSnapshot();
      live.set({ ...current, retirements: [...failuresOf(current).filter(entry => entry.roundId !== roundId), { sessionId, roundId, message }] });
    },
    clearRetirementFailure: roundId => {
      const current = live.source.getSnapshot();
      live.set({ ...current, retirements: failuresOf(current).filter(entry => entry.roundId !== roundId) });
    },
    drafts: { read: () => undefined, update: () => {}, clear: () => {}, flush: async () => {} },
    files: () => undefined,
    submitWithFiles: async (_sessionId, _roundId, text) => { void text; },
    requestRevision: async (_sessionId, _request) => 'request-1',
    discardFile: async () => {},
    focusComposer: () => {},
    ...overrides,
  };
}

/** An observable the test can advance, so a round leaving the stack re-renders the dock. */
function liveObservable<T>(initial: T): { source: HostObservable<T>; set(next: T): void } {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    source: { getSnapshot: () => value, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } },
    set(next: T) { value = next; for (const listener of [...listeners]) listener(); },
  };
}

function questionRound(id: string, question: string, overrides: Partial<QuestionRound> = {}): QuestionRound {
  return {
    id, sessionId: 'session-1', turnId: id.replace(/\D/g, '') || '1', complete: true, answered: false,
    pages: [{ callId: id + '-call', sequence: 0, page: { question, type: 'exclusive' }, questionId: 'question:' + id + '-call', contentRevision: 0 }],
    ...overrides,
  };
}

function freeRound(id: string, question: string): QuestionRound {
  return {
    id, sessionId: 'session-1', turnId: id.replace(/\D/g, '') || '1', complete: true, answered: false,
    pages: [{ callId: id + '-call', sequence: 0, page: { question, type: 'freetext' }, questionId: 'question:' + id + '-call', contentRevision: 0 }],
  };
}

/** The dock subtree carries only question state, in every state it can present. */
function expectNoBoardStatus(container: HTMLElement): void {
  expect(dockCarriesNoStatus).toBe(true);
  expect(container.querySelector('.kanban-feed-error')).toBeNull();
  expect(container.textContent).not.toMatch(/Kanban updates|Retry updates/);
  expect(screen.queryByRole('button', { name: 'Retry updates' })).toBeNull();
}

afterEach(cleanup);

describe('question dock surfaces', () => {
  it('reports its own question feed failure and retries only that feed', async () => {
    const retry = vi.fn();
    const { container } = render(<QuestionDock sessionId="session-1" services={services({ rounds: [], errors: new Map([['session-1', { code: 'STREAM_FAILED', message: 'Question rounds stream ended; reconnecting.' }]]) }, retry)} />);
    expect(screen.getByRole('alert').textContent).toContain('Question rounds are unavailable: Question rounds stream ended; reconnecting.');
    expectNoBoardStatus(container);
    screen.getByRole('button', { name: 'Retry questions' }).click();
    await waitFor(() => expect(retry).toHaveBeenCalledWith('session-1'));
  });

  it('still presents an unresolved round without any board status', () => {
    const { container } = render(<QuestionDock sessionId="session-1" services={services({ rounds: [round], errors: new Map() })} />);
    expect(screen.getByRole('heading', { name: /Which storage should we use/ })).toBeTruthy();
    expectNoBoardStatus(container);
  });

  it('presents nothing else while its conversation has no question state', () => {
    const { container } = render(<QuestionDock sessionId="session-1" services={services({ rounds: [], errors: new Map() })} />);
    expectNoBoardStatus(container);
    expect(container.textContent).toBe('');
  });

  it('admits an answered round as one structured prompt carrying one receipt per file', async () => {
    // The real delivery factory, a recording upload port, and a recording host boundary:
    // a regression in the composition fails here, not only in a surface test.
    const uploads = { upload: vi.fn(async (_sessionId: never, _data: Blob, name?: string) => ({ ok: true, value: { receiptId: 'receipt-' + name } })) };
    const admitted: Array<{ sessionId: string; roundId: string; content: unknown }> = [];
    const built = createQuestionDockServices({
      bridge: { ...bridge(), admitQuestionAnswer: async request => { admitted.push(request); return []; } },
      sessions: { scope: () => ({ get: () => ({ input: { for: () => ({ focus: () => {} }) } }) }) },
      fileDelivery: createAnswerFileDelivery({ uploads: () => uploads }),
    });
    await built.submitWithFiles('session-1', 'question-round:session-1:1', 'Answered', [{ name: 'a.txt', data: 'YWJj' }, { name: 'b.txt', data: 'YWJj' }], [{ questionId: 'question:page', contentRevision: 2 }]);
    expect(uploads.upload).toHaveBeenCalledTimes(2);
    expect(uploads.upload.mock.calls[0]![1]).toBeInstanceOf(File);
    expect(admitted).toHaveLength(1);
    expect(admitted[0]).toMatchObject({ sessionId: 'session-1', roundId: 'question-round:session-1:1', pageVersions: [{ questionId: 'question:page', contentRevision: 2 }] });
    expect(admitted[0]!.content).toEqual([
      { type: 'file', receiptId: 'receipt-a.txt' },
      { type: 'file', receiptId: 'receipt-b.txt' },
      { type: 'text', text: 'Answered' },
    ]);
  });

  it('admits a text-only answer with no upload', async () => {
    const uploads = { upload: vi.fn() };
    const admitted: Array<{ content: unknown }> = [];
    const built = createQuestionDockServices({
      bridge: { ...bridge(), admitQuestionAnswer: async request => { admitted.push(request); return []; } },
      sessions: { scope: () => ({ get: () => ({ input: { for: () => ({ focus: () => {} }) } }) }) },
      fileDelivery: createAnswerFileDelivery({ uploads: () => uploads as never }),
    });
    await built.submitWithFiles('session-1', 'question-round:session-1:2', 'Answered', [], [{ questionId: 'question:page', contentRevision: 0 }]);
    expect(uploads.upload).not.toHaveBeenCalled();
    expect(admitted).toHaveLength(1);
    expect(admitted[0]!.content).toEqual([{ type: 'text', text: 'Answered' }]);
  });

  it('stacks every unresolved round, oldest expanded and newer ones collapsed', async () => {
    const user = userEvent.setup();
    const older = questionRound('round 2', 'Which storage should we use?');
    const newer = questionRound('round 3', 'Which region should we use?');
    const { container } = render(<QuestionDock sessionId="session-1" services={services({ rounds: [newer, older], errors: new Map() })} />);
    const strips = container.querySelectorAll('.kq-strip');
    expect(strips).toHaveLength(2);
    // The oldest block is expanded, the round that arrived later starts collapsed below it.
    expect(strips[0]!.textContent).toContain('Which storage should we use?');
    expect(strips[0]!.querySelector('.kq-panel')).not.toBeNull();
    expect(strips[1]!.querySelector('.kq-panel')).toBeNull();
    await user.click(strips[1]!.querySelector('.kq-header') as HTMLElement);
    expect(strips[1]!.textContent).toContain('Which region should we use?');
  });

  it('lets the person open several blocks and collapse the oldest one', async () => {
    const user = userEvent.setup();
    const older = questionRound('round 2', 'Which storage should we use?');
    const newer = questionRound('round 3', 'Which region should we use?');
    const { container } = render(<QuestionDock sessionId="session-1" services={services({ rounds: [older, newer], errors: new Map() })} />);
    const strips = () => container.querySelectorAll('.kq-strip');
    await user.click(strips()[1]!.querySelector('.kq-header') as HTMLElement);
    expect(strips()[1]!.querySelector('.kq-panel')).not.toBeNull();
    expect(strips()[0]!.querySelector('.kq-panel')).not.toBeNull();
    await user.click(strips()[0]!.querySelector('.kq-header') as HTMLElement);
    expect(strips()[0]!.querySelector('.kq-panel')).toBeNull();
  });

  it('expands the next oldest block when the expanded round leaves the stack', async () => {
    const older = questionRound('round 2', 'Which storage should we use?');
    const newer = questionRound('round 3', 'Which region should we use?');
    const view = liveObservable<QuestionRoundView>({ rounds: [older, newer], errors: new Map() });
    const { container } = render(<QuestionDock sessionId="session-1" services={services(view.source.getSnapshot(), vi.fn(), { view: view.source })} />);
    expect(container.querySelectorAll('.kq-strip')).toHaveLength(2);
    view.set({ rounds: [newer], errors: new Map() });
    await waitFor(() => expect(container.querySelectorAll('.kq-strip')).toHaveLength(1));
    const strips = container.querySelectorAll('.kq-strip');
    expect(strips[0]!.textContent).toContain('Which region should we use?');
    expect(strips[0]!.querySelector('.kq-panel')).not.toBeNull();
  });

  it('opens the round that becomes the oldest even after the person collapsed it', async () => {
    const user = userEvent.setup();
    const first = questionRound('round 1', 'Which storage should we use?');
    const second = questionRound('round 2', 'Which region should we use?');
    const view = liveObservable<QuestionRoundView>({ rounds: [first, second], errors: new Map() });
    const { container } = render(<QuestionDock sessionId="session-1" services={services(view.source.getSnapshot(), vi.fn(), { view: view.source })} />);
    const strips = () => container.querySelectorAll('.kq-strip');
    // Open the newer block, then collapse it by choice so its state is explicitly closed.
    await user.click(strips()[1]!.querySelector('.kq-header') as HTMLElement);
    expect(strips()[1]!.querySelector('.kq-panel')).not.toBeNull();
    await user.click(strips()[1]!.querySelector('.kq-header') as HTMLElement);
    expect(strips()[1]!.querySelector('.kq-panel')).toBeNull();
    // The oldest round leaves: the next one becomes the oldest and opens despite that.
    view.set({ rounds: [second], errors: new Map() });
    await waitFor(() => expect(strips()).toHaveLength(1));
    expect(strips()[0]!.querySelector('.kq-panel')).not.toBeNull();
  });

  it('keeps a submitted block mounted but hidden and gives the block to the next round', () => {
    const older = questionRound('round 2', 'Which storage should we use?');
    const newer = questionRound('round 3', 'Which region should we use?');
    const { container } = render(<QuestionDock sessionId="session-1" services={services({ rounds: [older, newer], errors: new Map() }, vi.fn(), { isSubmitted: id => id === older.id })} />);
    const strips = container.querySelectorAll('.kq-strip');
    expect(strips).toHaveLength(2);
    expect(strips[0]!.hasAttribute('hidden')).toBe(true);
    expect(strips[1]!.querySelector('.kq-panel')).not.toBeNull();
  });

  it('submits an answer on behalf of the round that owns the block', async () => {
    const user = userEvent.setup();
    const round = freeRound('question-round:session-1:2', 'Which storage should we use?');
    const submitWithFiles = vi.fn(async (_sessionId: string, _roundId: string, _text: string, files: readonly { name: string; data: string }[]) => { void files; });
    render(<QuestionDock sessionId="session-1" services={services({ rounds: [round], errors: new Map() }, vi.fn(), { submitWithFiles })} />);
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), 'Local');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(submitWithFiles).toHaveBeenCalledTimes(1));
    // The round identity travels with the submission, so the reply can name its round.
    expect(submitWithFiles.mock.calls[0]!.slice(0, 2)).toEqual(['session-1', round.id]);
    expect(submitWithFiles.mock.calls[0]![3]).toEqual([]);
  });

  it('restores the block and its answer when admission is refused', async () => {
    const user = userEvent.setup();
    const round = freeRound('question-round:session-1:3', 'Which storage should we use?');
    const submit = vi.fn();
    const rollback = vi.fn();
    const submitWithFiles = vi.fn(async () => { throw new Error('The session is closed.'); });
    render(<QuestionDock sessionId="session-1" services={services({ rounds: [round], errors: new Map() }, vi.fn(), { submit, rollback, submitWithFiles })} />);
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), 'Local');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('The session is closed.'));
    expect(submit).toHaveBeenCalledWith(round.id);
    expect(rollback).toHaveBeenCalledWith(round.id);
    // The round is still the person's work: its drafted answer survives the refusal.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect((screen.getByRole('textbox', { name: 'Your answer' }) as HTMLTextAreaElement).value).toBe('Local');
  });

  it('sends a revision request for the round, page, reason, and draft the block owns', async () => {
    const user = userEvent.setup();
    const round = freeRound('question-round:session-1:4', 'Which storage should we use?');
    const requestRevision = vi.fn(async (_sessionId: string, _request: unknown) => 'request-1');
    render(<QuestionDock sessionId="session-1" services={services({ rounds: [round], errors: new Map() }, vi.fn(), { requestRevision })} />);
    await user.click(screen.getByRole('button', { name: 'Request revision' }));
    await user.type(screen.getByRole('textbox', { name: 'Notes for this answer (included in the request)' }), 'What counts as one?');
    await user.click(screen.getByRole('button', { name: 'Send revision request' }));
    await waitFor(() => expect(requestRevision).toHaveBeenCalledTimes(1));
    const [sessionId, request] = requestRevision.mock.calls[0]! as unknown as [string, { roundId: string; questionId: string; callId: string; reason: string; draft: QuestionDraftContent }];
    expect(sessionId).toBe('session-1');
    expect(request).toMatchObject({ roundId: round.id, questionId: round.pages[0]!.questionId, callId: round.pages[0]!.callId, reason: 'More context' });
    // The page's Notes travel in the captured draft, and nothing else is submitted.
    expect(request.draft.answers[round.pages[0]!.callId]!.notes).toBe('What counts as one?');
    expect(screen.queryByRole('button', { name: /Submit/ })).toBeNull();
  });

  it('presents a pending revision without sending anything again', () => {
    const round = {
      ...questionRound('question-round:session-1:5', 'Which storage should we use?'),
      revision: { status: 'pending' as const, requestId: 'request-1', questionId: 'question:question-round:session-1:5-call', changed: [] },
    };
    const requestRevision = vi.fn(async () => 'request-1');
    render(<QuestionDock sessionId="session-1" services={services({ rounds: [round], errors: new Map() }, vi.fn(), { requestRevision })} />);
    expect(screen.getByText('Revising question 1…')).toBeTruthy();
    expect(requestRevision).not.toHaveBeenCalled();
  });

  it('flushes the draft before asking the host to admit the request', async () => {
    const calls: string[] = [];
    const built = createQuestionDockServices({
      bridge: {
        ...bridge(),
        questionDrafts: { read: () => undefined, update: () => {}, clear: () => {}, flush: async () => { calls.push('flush'); } },
        requestQuestionRevision: async request => { calls.push('admit:' + request.questionId); return 'request-host'; },
      },
      sessions: { scope: () => ({ get: () => ({ input: { for: () => ({ focus: () => {} }) } }) }) },
    });
    const draft: QuestionDraftContent = { answers: {}, generalNotes: '', active: null, draftRevision: 1 };
    await expect(built.requestRevision('session-1', { roundId: 'round-1', questionId: 'question:call-6', callId: 'call-6', reason: 'More context', draft })).resolves.toBe('request-host');
    expect(calls).toEqual(['flush', 'admit:question:call-6']);
  });

  it('never retires the round from the client after the host admitted the answer', async () => {
    const user = userEvent.setup();
    const round = freeRound('round 2', 'Which storage should we use?');
    const submitWithFiles = vi.fn(async () => {});
    const answer = vi.fn(async () => []);
    const settle = vi.fn();
    render(<QuestionDock sessionId="session-1" services={services({ rounds: [round], errors: new Map() }, vi.fn(), { submitWithFiles, answer, settle })} />);
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), 'Local');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(submitWithFiles).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(settle).toHaveBeenCalledWith(round.id));
    // Admission and retirement are one host decision; a second client retirement could
    // race a revision against an answer that was already admitted.
    expect(answer).not.toHaveBeenCalled();
  });

  it('keeps attachments and their order through update, read, and hydrate', async () => {
    const requests: Array<{ draft: QuestionDraftContent }> = [];
    const state = new QuestionDraftState({
      // No coalescing, so the write is issued synchronously with the update.
      delayMs: 0,
      transport: { save: async request => { requests.push({ draft: request.draft as QuestionDraftContent }); } },
      report: () => undefined,
      now: () => '2026-01-01T00:00:00.000Z',
    });
    const content: QuestionDraftContent = {
      answers: {},
      generalNotes: '',
      pageAttachments: { 'call-1': [{ id: 'a', name: 'a.txt', bytes: 1 }] },
      roundAttachments: [{ id: 'b', name: 'b.txt', bytes: 2 }],
      attachmentOrder: ['a', 'b'],
      active: null,
    };
    state.update('session-1', 'round-1', content);
    // The write the host receives must name the files, or their bytes can never be found.
    await state.flush();
    expect(requests[0]!.draft.pageAttachments).toEqual({ 'call-1': [{ id: 'a', name: 'a.txt', bytes: 1 }] });
    expect(requests[0]!.draft.attachmentOrder).toEqual(['a', 'b']);
    const restored = state.read('round-1')!;
    expect(restored.roundAttachments).toEqual([{ id: 'b', name: 'b.txt', bytes: 2 }]);
    // Hydration of a stored draft keeps the attachments a reload must restore.
    const other = new QuestionDraftState({ delayMs: 0, transport: { save: async () => undefined }, report: () => undefined });
    other.hydrate('session-1', { 'round-1': { ...content, updatedAt: '2026-01-01T00:00:00.000Z' } });
    expect(other.read('round-1')!.pageAttachments).toEqual({ 'call-1': [{ id: 'a', name: 'a.txt', bytes: 1 }] });
  });

  it('keeps the content revision an answer was entered for', async () => {
    const requests: Array<{ draft: QuestionDraftContent }> = [];
    const state = new QuestionDraftState({
      delayMs: 0,
      transport: { save: async request => { requests.push({ draft: request.draft as QuestionDraftContent }); } },
      report: () => undefined,
      now: () => '2026-01-01T00:00:00.000Z',
    });
    state.update('session-1', 'round-1', {
      answers: { 'call-1': { choices: ['Local'], text: '', other: '', notes: 'Note.', revision: 2 } },
      generalNotes: '',
      active: { kind: 'page', callId: 'call-1' },
    });
    await state.flush();
    // A dropped revision would make a reload treat a current answer as stale and clear it.
    expect(requests[0]!.draft.answers['call-1']!.revision).toBe(2);
    expect(state.read('round-1')!.answers['call-1']!.revision).toBe(2);
  });
});
