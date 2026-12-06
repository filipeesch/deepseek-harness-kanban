// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QuestionForm } from '../../src/questions/index.js';
import { questionIdForCall } from '../../src/shared/question-revision.js';
import type { QuestionRevisionState, QuestionRound, RoundPage, StoredQuestionDraft } from '../../src/shared/types.js';
import { choice, free, multi, roundPage } from './fixtures.js';

afterEach(cleanup);

const q1 = roundPage('call-1', choice, 0);
const q2 = roundPage('call-2', multi, 1);
const q3 = roundPage('call-3', { ...free, question: 'Explain the project constraints' }, 2, 1);

function roundOf(pages: readonly RoundPage[], revision?: QuestionRevisionState): QuestionRound {
  return { id: 'round-1', sessionId: 'session-1', turnId: '1', pages: [...pages], complete: true, answered: false, ...(revision === undefined ? {} : { revision }) };
}

const requested = questionIdForCall('call-1');

const answeredDraft: StoredQuestionDraft = {
  answers: {
    'call-1': { choices: ['Local'], text: '', other: '', notes: 'What counts as one team?', revision: 0 },
    'call-3': { choices: [], text: 'A stale answer.', other: '', notes: 'Keep this note.', revision: 0 },
  },
  generalNotes: 'Keep the round notes.',
  pageAttachments: { 'call-3': [{ id: 'file-1', name: 'scope.txt', bytes: 12 }] },
  attachmentOrder: ['file-1'],
  active: { kind: 'page', callId: 'call-1' },
  updatedAt: '2026-12-06T10:00:00.000Z',
};

const files = {
  save: vi.fn(async () => ({ id: 'new-file', name: 'new.txt', bytes: 1 })),
  load: vi.fn(async () => 'AA=='),
};

describe('question revision request', () => {
  it('offers Request revision beside the question, separate from Other and Submit', async () => {
    const user = userEvent.setup();
    render(<QuestionForm round={roundOf([q1])} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Request revision' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Other/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Submit/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('button', { name: 'Request revision' })).toBeNull();
    expect(screen.getByRole('button', { name: /Submit/ })).toBeTruthy();
  });

  it('sends the reason and that page notes as one request and nothing else', async () => {
    const user = userEvent.setup();
    const onRequestRevision = vi.fn();
    render(<QuestionForm round={roundOf([q1, q2])} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={onRequestRevision} files={files} />);
    await user.click(screen.getByRole('button', { name: 'Request revision' }));
    expect(screen.getByRole('heading', { name: 'Request revision for question 1' })).toBeTruthy();
    expect(screen.getByText('The reason and these notes go to the chat. Answers and attachments stay in the draft.')).toBeTruthy();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Reason' }), 'Different options');
    await user.click(screen.getByRole('button', { name: 'Send revision request' }));
    expect(onRequestRevision).toHaveBeenCalledTimes(1);
    expect(onRequestRevision).toHaveBeenCalledTimes(1);
    expect(onRequestRevision.mock.calls[0]![0]).toMatchObject({
      roundId: 'round-1',
      questionId: requested,
      callId: 'call-1',
      reason: 'Different options',
    });
    // The captured draft carries the page's Notes; no answer text leaves the form.
    const payload = onRequestRevision.mock.calls[0]![0] as { draft: { answers: Record<string, { notes: string; choices: string[] }> } };
    expect(payload.draft.answers['call-1']!.notes).toBe('What counts as one team?');
    expect(payload.draft.answers['call-3']!.notes).toBe('Keep this note.');
  });

  it('cancels the request without sending and returns to the question', async () => {
    const user = userEvent.setup();
    const onRequestRevision = vi.fn();
    render(<QuestionForm round={roundOf([q1, q2])} onSubmit={vi.fn()} onRequestRevision={onRequestRevision} />);
    const trigger = screen.getByRole('button', { name: 'Request revision' });
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onRequestRevision).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Request revision for question 1' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Request revision' })));
  });

  it('keeps the pending round on its originating page and locks only that round', async () => {
    render(<QuestionForm round={roundOf([q1, q2], { status: 'pending', requestId: 'request-1', questionId: requested, changed: [] })} storedDraft={{ ...answeredDraft, active: { kind: 'notes' } }} onSubmit={vi.fn()} onDismiss={vi.fn()} onRequestRevision={vi.fn()} files={files} />);
    expect(screen.getByRole('heading', { name: 'Choose storage' })).toBeTruthy();
    expect(screen.getByText('Revising question 1…')).toBeTruthy();
    expect(screen.getByText(/Revising · 1 \/ 3/)).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Local' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('textbox', { name: 'Notes for this answer' }) as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Dismiss' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Request revision' })).toBeNull();
  });

  it('reports which pages changed and jumps to the one needing a new answer', async () => {
    const user = userEvent.setup();
    const revision: QuestionRevisionState = {
      status: 'updated',
      requestId: 'request-1',
      questionId: requested,
      changed: [
        { questionId: requested, requiresNewAnswer: false },
        { questionId: questionIdForCall('call-3'), requiresNewAnswer: true },
      ],
    };
    render(<QuestionForm round={roundOf([q1, q2, q3], revision)} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={vi.fn()} files={files} />);
    // A completed revision never moves the page on its own.
    expect(screen.getByRole('heading', { name: 'Choose storage' })).toBeTruthy();
    expect(screen.getByText('Questions 1 and 3 updated')).toBeTruthy();
    expect(screen.getByText('1: Answer kept · 3: Answer again')).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Local' }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Go to question 3' }));
    expect(screen.getByRole('heading', { name: 'Explain the project constraints' })).toBeTruthy();
    // The changed page requires a new answer but keeps its notes and its file.
    expect((screen.getByRole('textbox', { name: 'Your answer' }) as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByRole('textbox', { name: 'Notes for this answer' }) as HTMLTextAreaElement).value).toBe('Keep this note.');
    expect(screen.getByText('scope.txt')).toBeTruthy();
  });

  it('clears the redo state only when a real new answer is given', async () => {
    const user = userEvent.setup();
    const revision: QuestionRevisionState = {
      status: 'updated', requestId: 'request-1', questionId: requested,
      changed: [{ questionId: questionIdForCall('call-3'), requiresNewAnswer: true }],
    };
    render(<QuestionForm round={roundOf([q1, q2, q3], revision)} storedDraft={{ ...answeredDraft, active: { kind: 'page', callId: 'call-3' } }} onSubmit={vi.fn()} onRequestRevision={vi.fn()} files={files} />);
    expect(screen.getByText('Question 3 updated')).toBeTruthy();
    expect(screen.getByText('3: Answer again')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), 'A new answer.');
    expect(screen.getByText('3: New answer saved')).toBeTruthy();
  });

  it('offers recovery when the turn ends without a revision and retries the reason step', async () => {
    const user = userEvent.setup();
    render(<QuestionForm round={roundOf([q1, q2], { status: 'failed', requestId: 'request-1', questionId: requested, changed: [] })} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={vi.fn()} />);
    expect(screen.getByText('Question 1 wasn’t revised')).toBeTruthy();
    expect(screen.getByText('Keep answering the original question or try again. Your draft is saved.')).toBeTruthy();
    // The original question is answerable again with its draft intact.
    expect((screen.getByRole('radio', { name: 'Local' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Request revision again' }));
    expect(screen.getByRole('heading', { name: 'Request revision for question 1' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'Choose storage' })).toBeTruthy();
  });

  it('keeps the draft and reports a request that never left the form', async () => {
    const user = userEvent.setup();
    const onRequestRevision = vi.fn(async () => { throw new Error('The conversation refused the reply'); });
    render(<QuestionForm round={roundOf([q1, q2])} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={onRequestRevision} />);
    await user.click(screen.getByRole('button', { name: 'Request revision' }));
    await user.click(screen.getByRole('button', { name: 'Send revision request' }));
    expect(await screen.findByText('Question 1 wasn’t revised')).toBeTruthy();
    expect(screen.getByText('The conversation refused the reply')).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Local' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('button', { name: 'Request revision again' }))).toBeTruthy();
  });

  it('keeps Additional Notes and Submit unreachable while the round is revising', () => {
    render(<QuestionForm round={roundOf([q1], { status: 'pending', requestId: 'request-1', questionId: requested, changed: [] })} storedDraft={{ ...answeredDraft, active: { kind: 'notes' } }} onSubmit={vi.fn()} onDismiss={vi.fn()} onRequestRevision={vi.fn()} />);
    // The pending request holds the round on the originating page even though the stored
    // draft had the person on Additional Notes, so the round-wide Submit cannot be reached.
    expect(screen.getByRole('heading', { name: 'Choose storage' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Additional Notes' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Submit/ })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Additional Notes' })).toBeNull();
  });

  it('keeps a terminal outcome the feed published before the admission acknowledgment', async () => {
    const user = userEvent.setup();
    let release!: (value: unknown) => void;
    const onRequestRevision = vi.fn(() => new Promise(resolve => { release = resolve; }));
    const revision: QuestionRevisionState = {
      status: 'updated', requestId: 'request-1', questionId: requested,
      changed: [{ questionId: requested, requiresNewAnswer: false }],
    };
    const view = render(<QuestionForm round={roundOf([q1, q2])} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={onRequestRevision} />);
    await user.click(screen.getByRole('button', { name: 'Request revision' }));
    await user.click(screen.getByRole('button', { name: 'Send revision request' }));
    // The feed resolves the round while the admission is still unresolved.
    view.rerender(<QuestionForm round={roundOf([q1, q2], revision)} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={onRequestRevision} />);
    release('request-1');
    await waitFor(() => expect(screen.getByText('Question 1 updated')).toBeTruthy());
    expect(screen.queryByText('Revising question 1…')).toBeNull();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps a failed outcome that arrived before the acknowledgment', async () => {
    const user = userEvent.setup();
    let release!: (value: unknown) => void;
    const onRequestRevision = vi.fn(() => new Promise(resolve => { release = resolve; }));
    const revision: QuestionRevisionState = { status: 'failed', requestId: 'request-1', questionId: requested, changed: [] };
    const view = render(<QuestionForm round={roundOf([q1, q2])} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={onRequestRevision} />);
    await user.click(screen.getByRole('button', { name: 'Request revision' }));
    await user.click(screen.getByRole('button', { name: 'Send revision request' }));
    view.rerender(<QuestionForm round={roundOf([q1, q2], revision)} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={onRequestRevision} />);
    release('request-1');
    await waitFor(() => expect(screen.getByText('Question 1 wasn’t revised')).toBeTruthy());
    expect(screen.queryByText('Revising question 1…')).toBeNull();
    expect((screen.getByRole('button', { name: 'Request revision again' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('never moves focus or the composer text when an async outcome arrives', async () => {
    const revision: QuestionRevisionState = {
      status: 'updated', requestId: 'request-1', questionId: requested,
      changed: [{ questionId: requested, requiresNewAnswer: false }],
    };
    const view = render(<div>
      <input aria-label="Conversation composer" defaultValue="Unsent message" />
      <QuestionForm round={roundOf([q1, q2])} onSubmit={vi.fn()} onRequestRevision={vi.fn()} />
    </div>);
    const composer = screen.getByRole('textbox', { name: 'Conversation composer' }) as HTMLInputElement;
    composer.focus();
    // The round changes under the open surface, as a feed outcome does.
    view.rerender(<div>
      <input aria-label="Conversation composer" defaultValue="Unsent message" />
      <QuestionForm round={roundOf([q1, q2], revision)} onSubmit={vi.fn()} onRequestRevision={vi.fn()} />
    </div>);
    await waitFor(() => expect(screen.getByText('Question 1 updated')).toBeTruthy());
    expect(document.activeElement).toBe(composer);
    expect(composer.value).toBe('Unsent message');
  });

  it('returns a canceled retry to the page and trigger it started from', async () => {
    const user = userEvent.setup();
    const revision: QuestionRevisionState = { status: 'failed', requestId: 'request-1', questionId: requested, changed: [] };
    const onRequestRevision = vi.fn();
    render(<QuestionForm round={roundOf([q1, q2, q3], revision)} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={onRequestRevision} />);
    // Open the retry from question 2, not from the page it addresses.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('heading', { name: 'Choose capabilities' })).toBeTruthy();
    screen.getByRole('button', { name: 'Request revision again' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { name: 'Request revision for question 1' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'Choose capabilities' })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Request revision again' })).toBe(document.activeElement));
    expect(onRequestRevision).not.toHaveBeenCalled();
    // The same rule holds when the retry starts on the page it addresses.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    screen.getByRole('button', { name: 'Request revision again' }).focus();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { name: 'Choose storage' })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Request revision again' })).toBe(document.activeElement));
  });

  it('does not treat an invalid Other answer as a completed redo', async () => {
    const user = userEvent.setup();
    const revised = roundPage('call-1', choice, 0, 1);
    const revision: QuestionRevisionState = {
      status: 'updated', requestId: 'request-1', questionId: requested,
      changed: [{ questionId: requested, requiresNewAnswer: true }],
    };
    render(<QuestionForm round={roundOf([revised], revision)} onSubmit={vi.fn()} onRequestRevision={vi.fn()} />);
    await user.click(screen.getByRole('radio', { name: /Other/ }));
    // Selecting Other without text is not a valid new answer.
    expect(screen.getByText('1: Answer again')).toBeTruthy();
    expect(screen.queryByText('1: New answer saved')).toBeNull();
    // The open page carries its own redo instruction, and no jump points at itself.
    expect(screen.getByText('Question updated · Answer again')).toBeTruthy();
    expect(screen.getByText('Answer again. Your notes and files are still here.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Go to question 1' })).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Other answer' }), 'A fourth option');
    await waitFor(() => expect(screen.getByText('1: New answer saved')).toBeTruthy());
    expect(screen.queryByText('Question updated · Answer again')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Go to question 1' })).toBeNull();
  });

  it('keeps an earlier invalidated page discoverable after a later context-only revision', () => {
    const first = roundPage('call-1', choice, 0, 1);
    const third = roundPage('call-3', { ...free, question: 'Explain the project constraints' }, 2, 1);
    const revision: QuestionRevisionState = {
      // The latest request only touched the first page's explanation.
      status: 'updated', requestId: 'request-2', questionId: requested,
      changed: [{ questionId: requested, requiresNewAnswer: false }],
    };
    render(<QuestionForm round={roundOf([first, q2, third], revision)} storedDraft={answeredDraft} onSubmit={vi.fn()} onRequestRevision={vi.fn()} files={files} />);
    expect(screen.getByText('Question 1 updated')).toBeTruthy();
    expect(screen.getByText('1: Answer again')).toBeTruthy();
    // The first page is already listed as needing an answer; the earlier invalidated page
    // the latest request no longer names stays discoverable beside it.
    expect(screen.getByText('Still needs a new answer: question 3.')).toBeTruthy();
    // The jump skips the page already open and leads to the genuinely different pending one.
    expect(screen.getByRole('button', { name: 'Go to question 3' })).toBeTruthy();
    expect(screen.getByText('Question updated · Answer again')).toBeTruthy();
  });

  it('admits only one request while sending', async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    const onRequestRevision = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    render(<QuestionForm round={roundOf([q1, q2])} onSubmit={vi.fn()} onRequestRevision={onRequestRevision} />);
    await user.click(screen.getByRole('button', { name: 'Request revision' }));
    await user.click(screen.getByRole('button', { name: 'Send revision request' }));
    expect(screen.getByRole('button', { name: 'Sending…' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sending…' }));
    expect(onRequestRevision).toHaveBeenCalledTimes(1);
    release?.();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sending…' })).toBeNull());
  });
});
