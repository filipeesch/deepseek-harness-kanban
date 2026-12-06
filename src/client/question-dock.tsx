import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import type { QuestionDraftContent, QuestionPageVersion, QuestionRound } from '../shared/types.js';
import type { RevisionReason } from '../shared/question-revision.js';
import type { QuestionDraftPort } from './question-draft-state.js';
import type { QuestionRoundView } from './question-round-cache.js';
import { selectVisibleRounds } from '../questions/submission.js';
import { QuestionForm, type QuestionAttachmentPort, type QuestionRevisionRequestPayload } from '../questions/QuestionForm.js';
import type { QuestionAnswerContent } from '../remote.js';
import type { ClientApi } from '../shared/types.js';
import { DockStrip } from './dock-seat.js';

/**
 * The question-only facts the dock reads. A board-update status never belongs here: the
 * dock is a question surface in every native conversation, including ordinary chats.
 */
export interface QuestionDockBridge {
  readonly questionsView: HostObservable<QuestionRoundView>;
  readonly questionDrafts: QuestionDraftPort;
  readonly questions: {
    isSubmitted(roundId: string): boolean;
    readonly focusedRoundId: string | undefined;
    submit(roundId: string): void;
    settle(roundId: string): void;
    rollback(roundId: string): void;
  };
  retry(): void;
  trackQuestions(sessionId: string): () => void;
  retryQuestions(sessionId: string): void;
  assertSubmissionAllowed(sessionId: string): void;
  dismissQuestions(sessionId: string, roundId: string): Promise<readonly QuestionRound[]>;
  /** Record that a round's own answer was admitted and durably retires it. */
  answerQuestions(sessionId: string, roundId: string): Promise<readonly QuestionRound[]>;
  /** Record a retirement the host rejected, so the conversation keeps its retry. */
  noteRetirementFailure(sessionId: string, roundId: string, message: string): void;
  /** Drop a retirement failure once the same round retired. */
  clearRetirementFailure(roundId: string): void;
  /** Admit one structured answer through the host, which decides and then records it. */
  admitQuestionAnswer(request: { sessionId: string; roundId: string; content: QuestionAnswerContent; pageVersions: readonly QuestionPageVersion[] }): Promise<readonly QuestionRound[]>;
  /**
   * Admit one revision request through the host, which validates the round, persists the
   * latest draft and a durable attempt, and only then sends the ordinary message.
   */
  requestQuestionRevision(request: { sessionId: string; roundId: string; questionId: string; reason: RevisionReason; draft: QuestionDraftContent }): Promise<string>;
}
/** The native conversation operations the dock needs from the composition root. */
export interface QuestionDockConversation {
  input: { for(scope: unknown): { focus(): void } };
}
export interface QuestionDockSessionScope {
  get(name: 'conversation'): QuestionDockConversation | undefined;
}
export interface QuestionDockSessions {
  scope(sessionId: string): QuestionDockSessionScope | undefined;
}
/**
 * How one conversation receives a submitted answer. The composition root binds it to
 * the native upload service and the session prompt; the dock never learns how either
 * works.
 */
export interface QuestionFileDelivery {
  /** Upload one file for the conversation and return the receipt a prompt cites. */
  upload(sessionId: string, file: { name: string; data: string }): Promise<string>;
}

/** Everything the extracted dock needs; no module-level plugin singleton leaks in. */
export interface QuestionDockServices {
  view: HostObservable<QuestionRoundView>;
  track(sessionId: string): () => void;
  retry(sessionId: string): void;
  isSubmitted(roundId: string): boolean;
  focusedRoundId(): string | undefined;
  submit(roundId: string): void;
  settle(roundId: string): void;
  rollback(roundId: string): void;
  assertSubmissionAllowed(sessionId: string): void;
  dismiss(sessionId: string, roundId: string): Promise<readonly QuestionRound[]>;
  /** Retire one round whose own answer was admitted; never affects the other rounds. */
  answer(sessionId: string, roundId: string): Promise<readonly QuestionRound[]>;
  /** Keep a failed retirement with its conversation until the round retires. */
  noteRetirementFailure(sessionId: string, roundId: string, message: string): void;
  /** Drop a failed retirement once the same round retired. */
  clearRetirementFailure(roundId: string): void;
  drafts: QuestionDraftPort;
  /** The draft answer-file port for one conversation, or undefined when unsupported. */
  files(sessionId: string, api: ClientApi): QuestionAttachmentPort | undefined;
  /** Delete one stored draft copy once its answer was delivered. */
  discardFile(sessionId: string, id: string, api: ClientApi | undefined): Promise<void>;
  /**
   * Submit one answer for a round as a single queued human prompt, carrying the round
   * identity so the step that receives the reply can exclude it from the open-round
   * notice. Throws and leaves the draft intact when the answer is not admitted.
   */
  submitWithFiles(sessionId: string, roundId: string, text: string, files: readonly { name: string; data: string }[], pageVersions: readonly QuestionPageVersion[]): Promise<void>;
  /**
   * Persist the draft and admit one confirmed revision request through the host.
   *
   * @returns the host's stable request identity, which keys the form's optimistic wait.
   */
  requestRevision(sessionId: string, request: QuestionRevisionRequestPayload): Promise<string>;
  focusComposer(sessionId: string): void;
}
export interface QuestionDockProps { sessionId: string; services: QuestionDockServices; api?: ClientApi }

/** Human-readable text for a failed retirement, which must not un-answer the reply. */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') return (error as { message: string }).message;
  return String(error);
}

/**
 * Build the dock's services from the bridge and the native session registry. The
 * plugin composition root keeps owning native scope lookup; the dock module only
 * knows this contract, which is what makes it renderable under a test harness.
 */
export function createQuestionDockServices(input: {
  bridge: QuestionDockBridge;
  sessions: QuestionDockSessions;
  /** Native answer delivery through the session prompt; absent means this host cannot submit an answer. */
  fileDelivery?: QuestionFileDelivery;
}): QuestionDockServices {
  const { bridge, sessions, fileDelivery } = input;
  return {
    view: bridge.questionsView,
    track: sessionId => bridge.trackQuestions(sessionId),
    retry: sessionId => bridge.retryQuestions(sessionId),
    isSubmitted: roundId => bridge.questions.isSubmitted(roundId),
    focusedRoundId: () => bridge.questions.focusedRoundId,
    submit: roundId => bridge.questions.submit(roundId),
    settle: roundId => bridge.questions.settle(roundId),
    rollback: roundId => bridge.questions.rollback(roundId),
    assertSubmissionAllowed: sessionId => bridge.assertSubmissionAllowed(sessionId),
    dismiss: (sessionId, roundId) => bridge.dismissQuestions(sessionId, roundId),
    answer: (sessionId, roundId) => bridge.answerQuestions(sessionId, roundId),
    noteRetirementFailure: (sessionId, roundId, message) => bridge.noteRetirementFailure(sessionId, roundId, message),
    clearRetirementFailure: roundId => bridge.clearRetirementFailure(roundId),
    drafts: bridge.questionDrafts,
    // Answer files are stored as draft copies so a reload can deliver them; the
    // submission then uploads each one for a fresh receipt, which is what a prompt
    // requires, and sends the whole answer as one prompt.
    files: (sessionId, api) => ({
      save: async file => {
        if (api.saveQuestionAttachment === undefined) throw new Error('Answer files are unavailable in this host.');
        return api.saveQuestionAttachment({ sessionId, name: file.name, data: file.data });
      },
      load: async attachment => {
        if (api.readQuestionAttachment === undefined) throw new Error('Answer files are unavailable in this host.');
        // Only the identity travels: the host knows the name and the length, so a
        // tampered reference cannot relabel the file it returns.
        const read = await api.readQuestionAttachment({ sessionId, id: attachment.id });
        return read.data;
      },
      discard: async attachment => {
        // Detaching a file leaves no orphan draft copy behind; a host without the
        // method simply keeps the copy, which the draft retention sweep reclaims.
        await api.removeQuestionAttachment?.({ sessionId, id: attachment.id });
      },
    }),
    // Both the text-only and the file answer become one structured prompt the host admits:
    // it decides eligibility under the round boundary before the native prompt exists.
    submitWithFiles: async (sessionId, roundId, text, files, pageVersions) => {
      if (fileDelivery === undefined) throw new Error('This host cannot submit an answer yet. Reopen this conversation and retry.');
      const receipts: string[] = [];
      for (const file of files) receipts.push(await fileDelivery.upload(sessionId, { name: file.name, data: file.data }));
      const content: QuestionAnswerContent = [
        ...receipts.map(receiptId => ({ type: 'file' as const, receiptId })),
        ...(text === '' ? [] : [{ type: 'text' as const, text }]),
      ];
      await bridge.admitQuestionAnswer({ sessionId, roundId, content, pageVersions });
    },
    // The durable draft is flushed before admission: a reload during the wait must restore
    // the answers and Notes the request was composed from.
    requestRevision: async (sessionId, request) => {
      await bridge.questionDrafts.flush();
      return bridge.requestQuestionRevision({ sessionId, ...request });
    },
    /** Delete a stored draft copy after its answer was delivered. */
    discardFile: async (sessionId: string, id: string, api: ClientApi | undefined) => {
      await api?.removeQuestionAttachment?.({ sessionId, id });
    },
    focusComposer: sessionId => {
      const scoped = sessions.scope(sessionId);
      const conversation = scoped?.get('conversation');
      if (scoped === undefined || conversation === undefined) return;
      try { conversation.input.for(scoped).focus(); } catch { /* the form already blurred its active control */ }
    },
  };
}

/**
 * The question rounds docked above one conversation's composer.
 *
 * Every unresolved round is presented as its own block, oldest first, so a new round
 * never hides the questions the person has not answered yet. The oldest block is
 * expanded and a round that arrives while another waits starts collapsed; the person
 * may open several. A round leaves only for its own submission or dismissal, and the
 * next oldest block takes its place.
 */
export function QuestionDock({ sessionId, services, api }: QuestionDockProps) {
  const view = useSyncExternalStore(services.view.subscribe, services.view.getSnapshot, services.view.getSnapshot);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const previousOldest = useRef<string | undefined>(undefined);
  useEffect(() => services.track(sessionId), [services, sessionId]);
  // A failed retirement belongs to its conversation in the cache, so closing or switching
  // the dock never loses the retry and another conversation never sees it.
  const failures = (view.retirements ?? []).filter(entry => entry.sessionId === sessionId);
  const retirementError = failures.at(0)?.message ?? null;
  useEffect(() => { if (attempt > 0) services.retry(sessionId); }, [attempt, services, sessionId]);
  // A closing drawer must not lose the last debounce window; the bridge also flushes on pagehide.
  useEffect(() => () => { void services.drafts.flush(); }, [services]);
  const historyError = view.errors.get(sessionId)?.message;
  const rounds = selectVisibleRounds(view.rounds, sessionId);
  const focused = services.focusedRoundId();
  // A submitted block keeps its mounted form for a rollback, so it does not count as
  // the round the person is working on.
  const oldest = rounds.find(round => !services.isSubmitted(round.id))?.id ?? rounds.at(0)?.id;
  const isExpanded = (roundId: string): boolean => expanded[roundId] ?? (roundId === oldest || roundId === focused);
  const toggle = (roundId: string): void => { setExpanded(previous => ({ ...previous, [roundId]: !isExpanded(roundId) })); };
  // The oldest unresolved round is open. When one leaves the stack, the round that
  // becomes the oldest opens even if the person had collapsed it while it was newer.
  useEffect(() => {
    const previous = previousOldest.current;
    previousOldest.current = oldest;
    if (previous === undefined || oldest === undefined || previous === oldest) return;
    setExpanded(current => {
      if (!(oldest in current)) return current;
      const next = { ...current };
      delete next[oldest];
      return next;
    });
  }, [oldest]);
  /**
   * Record an admitted answer. The reply is already durable, so a failed retirement is
   * reported beside the stack and retried rather than un-answering anything.
   */
  const recordAnswer = async (roundId: string): Promise<void> => {
    try {
      await services.answer(sessionId, roundId);
      services.clearRetirementFailure(roundId);
    } catch (error) {
      // The bridge already records it; recording here keeps a stubbed bridge honest too.
      services.noteRetirementFailure(sessionId, roundId, errorMessage(error));
    }
  };
  const retryRetirements = (): void => { for (const failure of failures) void recordAnswer(failure.roundId); };
  if (historyError === undefined && rounds.length === 0 && retirementError === null) return null;
  return <>
    {historyError !== undefined && <DockStrip><div role="alert">Question rounds are unavailable: {historyError} <button type="button" onClick={() => setAttempt(value => value + 1)}>Retry questions</button></div></DockStrip>}
    {retirementError !== null && <p role="alert">The answered question round could not be recorded: {retirementError} <button type="button" onClick={retryRetirements}>Retry</button></p>}
    {rounds.map(round => {
      const storedDraft = services.drafts.read(round.id);
      const files = api === undefined ? undefined : services.files(sessionId, api);
      const submitted = services.isSubmitted(round.id);
      return <DockStrip key={round.id} visible={!submitted}>
        <QuestionForm key={round.id} round={round} hidden={submitted} collapsed={!isExpanded(round.id)} onToggleCollapsed={() => toggle(round.id)} {...(storedDraft === undefined ? {} : { storedDraft })} {...(files === undefined ? {} : { files })} onHide={() => services.focusComposer(sessionId)} onDraftChange={draft => services.drafts.update(sessionId, round.id, draft)} onSubmit={async (text, attached, pageVersions) => {
          // This is ordinary native human text. It does not settle native approvals or userQuestions.
          services.assertSubmissionAllowed(sessionId);
          // The dock hides the round before admission settles; a failure restores it with the draft.
          services.submit(round.id);
          try {
            await services.submitWithFiles(sessionId, round.id, text, attached, pageVersions);
            services.settle(round.id);
            services.drafts.clear(sessionId, round.id);
            // The answer keeps its own copy inside the conversation, so the draft copies are
            // deleted now; otherwise a submission that beats the debounced draft write would
            // leave bytes no record ever names.
            //
            // The reply is already admitted, so cleanup is best effort: a copy the host already
            // reclaimed, or a cleanup call that fails, must never roll back a delivered answer or
            // abandon the remaining copies.
            for (const file of attached) {
              await services.discardFile(sessionId, file.id, api).catch(() => undefined);
            }
            // Only this round retires; the host recorded the retirement atomically with the
            // admission, so no separate client retirement call can race a revision.
          }
          catch (error) { services.rollback(round.id); throw error; }
        }} onRequestRevision={request => {
          // The service flushes the draft, persists the attempt, and admits the prompt in
          // the host; the returned identity keys the form's optimistic wait.
          return services.requestRevision(sessionId, request);
        }} onDismiss={async draft => {
          // The form reports the files the draft actually holds, after any pick settled, so a
          // draft still inside its debounce window cannot leave bytes behind.
          await services.dismiss(sessionId, round.id);
          for (const file of draft) await services.discardFile(sessionId, file.id, api).catch(() => undefined);
        }} />
      </DockStrip>;
    })}
  </>;
}
