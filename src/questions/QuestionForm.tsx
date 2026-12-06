import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { QuestionAttachment, QuestionDraftContent, QuestionDraftSlide, QuestionPage, QuestionPageVersion, QuestionRevisionState, QuestionRound, StoredQuestionDraft } from '../shared/types.js';
import { OTHER_CHOICE, answerFor, emptyAnswer, formatAnswers, isAnswerValid } from './validation.js';
import { ChoiceOptions, Markdown } from './choice-slide.js';
import { canSubmit, submitState } from './submission.js';
import { activeSlide, answerRevision, draftAnswer, hasContent, orderedAttachments, orderedPageAttachments, orderedRoundAttachments, reconcileDraft, restoreDraft, toDraftContent } from './draft.js';
import { DEFAULT_REVISION_REASON, REVISION_REASONS, questionCallIdOf, type RevisionReason } from '../shared/question-revision.js';
import { AttachButton } from '../attachments/AttachButton.js';
import { readFilesBase64 } from '../attachments/bytes.js';
import { AttachmentChips } from '../attachments/AttachmentChips.js';
import { AttachmentFailureNotice } from '../attachments/AttachmentFailureNotice.js';
import { clipboardFiles } from '../attachments/clipboard.js';
import { useAttachmentPicks } from '../attachments/picks.js';
import { useRestoreFocusAfterFailure } from '../attachments/focus.js';
import { useQuestionDraft } from './use-question-draft.js';
import { useDockLauncher } from './launcher-state.js';
import { useScrollSurface } from './use-scroll-surface.js';
import { MoreBelow } from './more-below.js';
import { focusWithoutScrolling, scrollSurfaceOf } from './scroll-surface.js';
import { questionCss } from './styles.js';

/**
 * One revision request the person confirmed on a question page.
 *
 * It is the complete outbound payload: the page it names and the single ordinary message
 * the owning chat receives. Draft answers, Other text, and attachments are never included.
 */
export interface QuestionRevisionRequestPayload {
  readonly roundId: string;
  readonly questionId: string;
  readonly callId: string;
  readonly reason: RevisionReason;
  /** The form state the host persists atomically with the attempt. */
  readonly draft: QuestionDraftContent;
}

/** One attached file as the form hands it to the submission. */
export interface QuestionAttachmentDraft {
  readonly id: string;
  readonly name: string;
  readonly bytes: number;
  readonly data: string;
}

/**
 * Where the form's answer files live while the round is unresolved. The port stores
 * a draft copy so the bytes survive a reload, and reads them back at submission.
 * Absent means the round accepts no files.
 */
export interface QuestionAttachmentPort {
  /** Store one picked file's exact bytes as a draft copy of this conversation. */
  save(file: { name: string; bytes: number; data: string }): Promise<QuestionAttachment>;
  /** Read one draft copy's exact bytes, base64-encoded. */
  load(attachment: QuestionAttachment): Promise<string>;
  /** Delete one draft copy whose attachment the person detached. */
  discard?(attachment: QuestionAttachment): Promise<void>;
}

export interface QuestionFormProps {
  round: QuestionRound;
  hidden?: boolean;
  /**
   * Whether the block's body is hidden. The dock that stacks several rounds owns this
   * state, so it can expand the oldest round and leave the newer ones collapsed; an
   * unstacked form keeps its own state when these props are omitted.
   */
  collapsed?: boolean;
  /** Ask the owner to toggle the block's body. Ignored when the form owns the state. */
  onToggleCollapsed?: () => void;
  /** The durably stored draft this round was restored with. */
  storedDraft?: StoredQuestionDraft;
  /** Receives the durable projection after every change worth persisting. */
  onDraftChange?(draft: QuestionDraftContent): void;
  /**
   * Submit the round's reply. `files` are the draft's answer files in the order they
   * were attached; the text already names each one in its block.
   */
  onSubmit(text: string, files: readonly QuestionAttachmentDraft[], pageVersions: readonly QuestionPageVersion[]): void | Promise<void>;
  /** Dismiss, passing the files the draft holds after any in-flight pick settled. */
  onDismiss?(attachments: readonly QuestionAttachment[]): void | Promise<void>;
  /**
   * Send one confirmed revision request to the owning conversation. Absent keeps the
   * page without the action.
   */
  onRequestRevision?(request: QuestionRevisionRequestPayload): void | Promise<unknown>;
  /** Called after the hidden form releases focus, so the host can return it to the composer. */
  onHide?(): void;
  /** Where answer files are stored while the round is unresolved; absent disables them. */
  files?: QuestionAttachmentPort;
}

type ActiveSlide = QuestionDraftSlide;
type Submission = 'idle' | 'submitting' | 'failed';
/** Transient state of the mounted strip; none of it survives a remount. */
interface Surface {
  roundId: string;
  submission: Submission;
  error: string | null;
  confirmingDismiss: boolean;
  dismissing: boolean;
  dismissError: string | null;
  /** The page whose reason step is open, or null when the form shows its ordinary slide. */
  reasonCallId: string | null;
  /** The reason the open step would send. */
  reason: RevisionReason;
  /** A confirmed request is being admitted; the form takes no second one. */
  requestSending: boolean;
  /** A request that could not be admitted, with the page it named; the round stays unlocked. */
  requestFailure: { callId: string; message: string } | null;
}

/**
 * The round's revision state.
 *
 * The feed is the only authority: the host publishes a durable attempt as pending before
 * its message is recorded, so no form-local wait can outlive a terminal outcome or relock
 * a round the feed already resolved.
 */
function presentedRevision(round: QuestionRound): QuestionRevisionState | undefined {
  return round.revision;
}

const WEIGHT_LABELS: Record<NonNullable<QuestionPage['weight']>, string> = {
  critical: 'Hard to change later',
  medium: 'Can change with effort',
  easy: 'Easy to revisit',
};

function newSurface(roundId: string): Surface {
  return {
    roundId, submission: 'idle', error: null, confirmingDismiss: false, dismissing: false, dismissError: null,
    reasonCallId: null, reason: DEFAULT_REVISION_REASON, requestSending: false, requestFailure: null,
  };
}

/** Join page numbers as the round notice states them: "1", "1 and 3", "1, 2, and 4". */
function pageNumbers(numbers: readonly number[]): string {
  if (numbers.length <= 1) return numbers.join('');
  if (numbers.length === 2) return numbers[0] + ' and ' + numbers[1];
  return numbers.slice(0, -1).join(', ') + ', and ' + numbers[numbers.length - 1];
}
function sameSlide(left: ActiveSlide, right: ActiveSlide): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'notes') return true;
  return right.kind === 'page' && left.callId === right.callId;
}
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') return (error as { message: string }).message;
  return String(error);
}
function QuestionGlyph() {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M5.6 5.4a2.4 2.4 0 1 1 3.2 2.3c-.6.3-.8.7-.8 1.3v.4" /><circle cx="8" cy="12.2" r=".8" fill="currentColor" stroke="none" /></svg>;
}
function Chevron({ up }: { up: boolean }) {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d={up ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'} /></svg>;
}

/** The fixed question strip docked above the composer: pages first, Additional Notes last. */
export function QuestionForm({ round, hidden = false, collapsed, onToggleCollapsed, storedDraft, onDraftChange, onSubmit, onDismiss, onRequestRevision, onHide, files }: QuestionFormProps) {
  const prefix = useId();
  const bodyId = prefix + '-body';
  const headingId = prefix + '-heading';
  const [surface, setSurface] = useState<Surface>(() => newSurface(round.id));
  // The dock owns the expansion state of a stacked block; a standalone form keeps its
  // own, so the same component serves both without a second collapse implementation.
  const [ownCollapsed, setOwnCollapsed] = useState(false);
  const isCollapsed = collapsed ?? ownCollapsed;
  // In the launcher presentation the seat opens one strip at a time. That is presentation
  // only: the person's disclosure choice above stays untouched and returns with the
  // ordinary layout. A second activation collapses the open launcher until it closes.
  const launcher = useDockLauncher();
  const [launcherCollapsed, setLauncherCollapsed] = useState(false);
  useEffect(() => { setLauncherCollapsed(false); }, [launcher.active]);
  const panelVisible = launcher.launcher ? launcher.active && !launcherCollapsed : !isCollapsed;
  const [focused, setFocused] = useState<Record<string, string>>({});
  const stripRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLDivElement>(null);
  const keepAnsweringRef = useRef<HTMLButtonElement>(null);
  const dismissRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  const pendingNavigation = useRef<{ roundId: string; target: ActiveSlide; origin: Element | null } | null>(null);
  /** The focus target this form set for the last explicit navigation, so it can correct it. */
  const navigationFocus = useRef<HTMLElement | null>(null);
  const sending = useRef(false);
  const revisionTriggerRef = useRef<HTMLButtonElement>(null);
  /** The failure notice's retry control: the trigger a retry must return focus to. */
  const retryRef = useRef<HTMLButtonElement>(null);
  const reasonRef = useRef<HTMLSelectElement>(null);
  /** The control this form must return focus to after the reason step closes. */
  const revisionFocus = useRef<'trigger' | 'retry' | 'heading' | null>(null);
  /** Where a reason step was opened: cancel restores that slide and that control. */
  const revisionOrigin = useRef<{ slide: ActiveSlide; focus: 'trigger' | 'retry' } | null>(null);
  const seenPages = useRef<Set<string>>(new Set());
  // A file picked a moment before Submit must not be omitted from the reply, so
  // submission waits until none remain and reports a failed read. The shared hook
  // owns that ordering, the in-flight count, and the per-selection failure gate.
  const picks = useAttachmentPicks();
  /** Draft copies whose delete failed; each one is retried on the next opportunity. */
  const leftoverCopies = useRef<QuestionAttachment[]>([]);
  const attachRef = useRef<HTMLButtonElement>(null);
  const onHideRef = useRef(onHide);
  useEffect(() => { onHideRef.current = onHide; }, [onHide]);
  const draft = useQuestionDraft({ round, ...(storedDraft === undefined ? {} : { stored: storedDraft }), ...(onDraftChange === undefined ? {} : { onChange: onDraftChange }) });
  useEffect(() => { setSurface(previous => previous.roundId === round.id ? previous : newSurface(round.id)); }, [round.id]);
  useEffect(() => { seenPages.current = new Set(); sending.current = false; }, [round.id]);
  const current = surface.roundId === round.id ? surface : newSurface(round.id);
  // A round swapped in place must never render the previous round's answers before
  // its reset effect runs; the hook reseeds on the same identity change. It is also
  // reconciled here so a page revision can never be shown with the answer it invalidated.
  const raw = draft.draft.roundId === round.id ? draft.draft : restoreDraft(round.id, storedDraft);
  const value = reconcileDraft(round, raw);
  // A closure created before a state update would read the previous draft, so the
  // latest value is published here for helpers that run after the commit.
  const slides: ActiveSlide[] = [...round.pages.map(page => ({ kind: 'page' as const, callId: page.callId })), { kind: 'notes' as const }];
  // A pending request holds the round on the page the person asked to revise, including
  // after a reload that restored another slide.
  const revision = presentedRevision(round);
  const revisionRequestedEntry = revision === undefined ? undefined : round.pages.find(page => page.questionId === revision.questionId);
  const pendingRevision = revision?.status === 'pending';
  const roundPending = pendingRevision;
  const requestedNumber = revisionRequestedEntry === undefined ? undefined : round.pages.findIndex(page => page.callId === revisionRequestedEntry.callId) + 1;
  const active: ActiveSlide = pendingRevision && revisionRequestedEntry !== undefined
    ? { kind: 'page', callId: revisionRequestedEntry.callId }
    : activeSlide(round, value);
  const index = slides.findIndex(slide => sameSlide(slide, active));
  const entry = active.kind === 'page' ? round.pages.find(page => page.callId === active.callId) : undefined;
  const answer = entry ? draftAnswer(value, entry.callId) : emptyAnswer();
  /** The page whose reason step is open: the form shows the request instead of the question. */
  const reasonEntry = current.reasonCallId === null ? undefined : round.pages.find(page => page.callId === current.reasonCallId);
  const reasonStep = reasonEntry !== undefined && !roundPending;
  /** The position of the page the reason step addresses, independent of the rendered slide. */
  const reasonIndex = reasonEntry === undefined ? -1 : round.pages.findIndex(page => page.callId === reasonEntry.callId);
  /** The page one question identity names, if the round still presents it. */
  const pageOfQuestion = (questionId: string) => {
    const callId = questionCallIdOf(questionId);
    return callId === undefined ? undefined : round.pages.find(candidate => candidate.callId === callId);
  };
  /**
   * Whether a page still needs a new answer: its content revision moved past the stamp of
   * the answer the person gave, or the answer present is not valid for the page. An invalid
   * selection therefore never reads as a completed redo.
   */
  const needsRedo = (questionId: string): boolean => {
    const page = pageOfQuestion(questionId);
    if (page === undefined) return false;
    const present = answerFor(value.answers, page.callId);
    return answerRevision(present) !== page.contentRevision || !isAnswerValid(page.page, present);
  };
  /**
   * Revised pages whose answer is still outstanding, including pages an earlier revision
   * invalidated that the latest request no longer lists. They stay discoverable until a
   * valid answer clears them.
   */
  const outstandingReview = (): Array<{ page: number; callId: string; questionId: string }> =>
    round.pages.flatMap((page, index) => page.contentRevision > 0 && needsRedo(page.questionId)
      ? [{ page: index + 1, callId: page.callId, questionId: page.questionId }]
      : []);
  // What the footer shows follows the order the person picked, like the reply that leaves.
  const activeAttachments = active.kind === 'page' ? orderedPageAttachments(value, active.callId) : orderedRoundAttachments(value);
  /** The footer group names the slide the control attaches to. */
  const attachLabel = active.kind === 'page' ? 'Attach files to this question' : 'Attach files to the round';
  const filesLabel = active.kind === 'page' ? 'Files for this question' : 'Files for the whole round';
  const failureMessage = picks.failure === undefined ? '' : errorMessage(picks.failure);
  const disabled = round.answered || current.submission === 'submitting' || current.dismissing || roundPending || current.requestSending;
  useRestoreFocusAfterFailure(picks.failed, !disabled, attachRef);
  const hasDraft = hasContent(value);
  const answersValid = round.pages.length > 0 && round.pages.every(page => isAnswerValid(page.page, answerFor(value.answers, page.callId)));
  const state = submitState({ complete: round.complete, answersValid, busy: current.submission === 'submitting', error: current.error, revisionPending: roundPending });
  // A failed selection keeps the round unsubmittable until it is retried or discarded.
  const canSubmitNow = canSubmit(state) && picks.failed === 0;
  const canAdvance = entry !== undefined && !disabled && isAnswerValid(entry.page, answer);
  const activeKey = active.kind === 'page' ? active.callId : 'notes';
  // The body scrolls only while the seat bounds the panel; the tight, overlay, and
  // launcher presentations scroll the strip as a whole. Either way the surface that
  // actually overflows is the one the keyboard must reach, and the cue belongs to the
  // bounded body alone.
  const overflow = useScrollSurface(stripRef, { notes: active.kind === 'notes', slideKey: activeKey });
  const optionFocus = entry ? focused[entry.callId] ?? answer.choices[0] ?? '' : '';
  const otherActive = answer.choices.includes(OTHER_CHOICE) || optionFocus === OTHER_CHOICE;
  const newPage = active.kind === 'notes'
    ? round.pages.filter(page => !seenPages.current.has(page.callId)).sort((left, right) => left.sequence - right.sequence)[0]
    : undefined;
  const awaitingTurn = active.kind === 'notes' && state.kind === 'blocked' && state.reason === 'awaiting-turn';
  // The page-local side of the round notice: the open page states its own redo and what
  // the revision preserved, as the approved Q3 does, instead of only a round-level summary.
  const pageNeedsRedo = entry !== undefined && entry.contentRevision > 0 && needsRedo(entry.questionId);

  useEffect(() => {
    if (!hidden) return;
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && activeElement !== document.body) activeElement.blur();
    onHideRef.current?.();
  }, [hidden]);
  useEffect(() => {
    if (active.kind === 'page') seenPages.current.add(active.callId);
  }, [activeKey, round.pages]);
  useEffect(() => {
    // Everything present when the round first appears is already loaded, whether or not
    // the person visited it. Only a page that arrives later is a new arrival, so a jump
    // over a skipped page (or Additional Notes after one) never announces it as new.
    for (const page of round.pages) seenPages.current.add(page.callId);
  }, [round.id]);
  useEffect(() => {
    const navigation = pendingNavigation.current;
    pendingNavigation.current = null;
    if (navigation === null || navigation.roundId !== round.id || !sameSlide(navigation.target, active)) return undefined;
    const strip = stripRef.current;
    if (strip === null) return undefined;
    // Only explicit navigation starts a focus request, so an overflowing page opens at its
    // beginning on the scroll surface instead of jumping to the question below the
    // explanation, and a page that fits keeps the heading as its focus target. The seat
    // re-budgets the destination after the page changes, so the request waits for the
    // seat's own presentation to stop changing and the destination geometry to stay quiet:
    // deciding on a frame count alone can catch the departing page's allocation.
    const anchor = strip.closest('[data-kb-dock-strip]');
    // The control that started the navigation. If the person is somewhere else by the time
    // the destination settles — typing in a note, opening another page — the request is
    // dropped instead of pulling focus away from what they are already doing.
    const { origin } = navigation;
    let cancelled = false;
    let frame = 0;
    const forgetFocus = (): void => { navigationFocus.current = null; };
    window.addEventListener('resize', forgetFocus);
    let presentationChanges = 0;
    let stable = 0;
    let elapsed = 0;
    const observer = typeof MutationObserver === 'undefined' || anchor === null ? undefined : new MutationObserver(() => { presentationChanges += 1; });
    if (observer !== undefined && anchor !== null) {
      observer.observe(anchor, { attributes: true, attributeFilter: ['style', 'data-kb-dock-tight', 'data-kb-dock-panel', 'data-kb-dock-launcher', 'data-kb-dock-active', 'data-kb-dock-cramped'] });
    }
    const signature = (): string => {
      const surface = scrollSurfaceOf(stripRef.current);
      if (surface === undefined) return 'fit';
      return [surface.element.tagName, surface.element.className, surface.element.clientHeight, surface.element.scrollHeight].join(':');
    };
    let previous = signature();
    const settle = (): void => {
      frame = requestAnimationFrame(() => {
        if (cancelled) return;
        elapsed += 1;
        const current = signature();
        const seatChanged = presentationChanges > 0;
        presentationChanges = 0;
        if (current === previous && !seatChanged) stable += 1;
        else stable = 0;
        previous = current;
        // Two quiet frames after the seat's last change, or a bounded wait: a page that
        // arrives or a draft that is restored starts no request at all.
        if (stable < 2 && elapsed < 90) { settle(); return; }
        observer?.disconnect();
        const active = document.activeElement;
        if (active !== origin && active !== null && active !== document.body) return;
        const surface = scrollSurfaceOf(stripRef.current);
        if (surface !== undefined) {
          surface.element.scrollTop = 0;
          focusWithoutScrolling(surface.element);
          navigationFocus.current = surface.element;
        } else {
          headingRef.current?.focus();
          navigationFocus.current = headingRef.current;
        }
        // Allow the overflow effect to catch up with focus in this layout, not on
        // a future resize or content change unrelated to the navigation.
        frame = requestAnimationFrame(() => { frame = requestAnimationFrame(forgetFocus); });
      });
    };
    settle();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', forgetFocus);
      forgetFocus();
    };
  }, [activeKey, active.kind, round.id]);
  // The seat can finish re-budgeting after the first focus was applied. A destination that
  // fits must not keep the keyboard on a surface without a tab stop, and one that overflows
  // must keep it on the named scroller; only a target this form set is corrected, so focus
  // the person moved is never taken away.
  useEffect(() => {
    const target = navigationFocus.current;
    if (target === null) return;
    if (document.activeElement !== target) {
      navigationFocus.current = null;
      return;
    }
    // A render can publish the focus attributes for the surface we just focused.
    // That is not a correction: a pending seat update can still change the geometry.
    const surface = scrollSurfaceOf(stripRef.current);
    if (surface !== undefined) {
      if (surface.element === target) return;
      navigationFocus.current = null;
      surface.element.scrollTop = 0;
      focusWithoutScrolling(surface.element);
      return;
    }
    if (target === headingRef.current) return;
    navigationFocus.current = null;
    headingRef.current?.focus();
  }, [overflow.body, overflow.panel]);
  useEffect(() => { if (current.confirmingDismiss) keepAnsweringRef.current?.focus(); }, [current.confirmingDismiss]);
  useEffect(() => {
    if (wasConfirming.current && !current.confirmingDismiss) dismissRef.current?.focus();
    if (current.dismissError) (current.confirmingDismiss ? keepAnsweringRef.current : dismissRef.current)?.focus();
    wasConfirming.current = current.confirmingDismiss;
  }, [current.confirmingDismiss, current.dismissError]);
  // The reason step owns the keyboard while it is open: focus enters its reason control,
  // and Cancel returns the person to the control that opened it.
  useEffect(() => { if (reasonStep) reasonRef.current?.focus(); }, [reasonStep]);
  useEffect(() => {
    const target = revisionFocus.current;
    if (target === null || reasonStep) return;
    revisionFocus.current = null;
    if (target === 'trigger') { revisionTriggerRef.current?.focus(); return; }
    if (target === 'retry') { (retryRef.current ?? headingRef.current)?.focus(); return; }
    // A successful request replaces the control that had focus. Only a focus the outcome
    // actually lost is restored, so the person's own choice is never taken away.
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) headingRef.current?.focus();
  }, [reasonStep, roundPending]);
  function updateSurface(update: (previous: Surface) => Surface) {
    setSurface(previous => update(previous.roundId === round.id ? previous : newSurface(round.id)));
  }
  function changeAnswer(apply: () => void) {
    updateSurface(previous => ({ ...previous, error: null }));
    apply();
  }
  function focusOption(option: string) {
    if (!entry) return;
    setFocused(previous => ({ ...previous, [entry.callId]: option }));
  }
  function choose(value: string, checked: boolean) {
    if (!entry) return;
    focusOption(value);
    changeAnswer(() => draft.choose(entry.page, entry.callId, value, checked, entry.contentRevision));
  }
  function goTo(target: ActiveSlide | undefined) {
    if (target === undefined || sameSlide(target, active)) return;
    pendingNavigation.current = { roundId: round.id, target, origin: document.activeElement };
    draft.goTo(target);
  }
  function next() { if (canAdvance) goTo(slides[index + 1]); }
  function back() { goTo(slides[index - 1]); }
  /**
   * Open the reason step for one page, without sending anything yet. A previous failure
   * stays recorded, so canceling a retry returns to the recovery state it came from.
   */
  function openRevision(callId: string, focus: 'trigger' | 'retry' = 'trigger', origin: ActiveSlide = active) {
    if (onRequestRevision === undefined) return;
    // Remember the exact slide and control this request was opened from. A retry can open
    // from a different page or from the failure notice, and Cancel must return there
    // instead of leaving the person on the page the retry addresses.
    revisionOrigin.current = { slide: origin, focus };
    updateSurface(previous => ({ ...previous, reasonCallId: callId, reason: DEFAULT_REVISION_REASON }));
  }
  function cancelRevision() {
    if (current.requestSending) return;
    const origin = revisionOrigin.current;
    revisionOrigin.current = null;
    revisionFocus.current = origin?.focus ?? 'trigger';
    if (origin !== null && !sameSlide(origin.slide, active)) draft.goTo(origin.slide);
    updateSurface(previous => ({ ...previous, reasonCallId: null }));
  }
  /**
   * Confirm the request. The host persists this draft and a durable attempt, then admits
   * the ordinary message; the feed publishes the wait. Only the reason and that page's
   * Notes travel, and the draft stays in the form.
   */
  async function sendRevision(): Promise<void> {
    if (onRequestRevision === undefined || reasonEntry === undefined || current.requestSending) return;
    updateSurface(previous => ({ ...previous, requestSending: true, requestFailure: null }));
    try {
      await onRequestRevision({ roundId: round.id, questionId: reasonEntry.questionId, callId: reasonEntry.callId, reason: current.reason, draft: toDraftContent(draft.current()) });
      revisionFocus.current = 'heading';
      // A terminal outcome that the feed published while the admission was in flight is
      // already the truth; closing the step is the only local change.
      updateSurface(previous => ({ ...previous, requestSending: false, reasonCallId: null }));
    } catch (error) {
      // The request never reached the conversation, so the round is unlocked and the
      // person can keep answering or ask again; the draft was never touched.
      updateSurface(previous => ({ ...previous, requestSending: false, reasonCallId: null, requestFailure: { callId: reasonEntry.callId, message: errorMessage(error) } }));
    }
  }
  /** Reopen the reason step for a request that was not applied. */
  function retryRevision(callId: string | undefined) {
    if (callId === undefined) return;
    // Record the failure state before navigating to the page the retry addresses.
    const origin = active;
    if (!sameSlide(active, { kind: 'page', callId })) draft.goTo({ kind: 'page', callId });
    openRevision(callId, 'retry', origin);
  }
  function toggle() {
    if (launcher.launcher) {
      if (launcher.active) setLauncherCollapsed(value => !value);
      return;
    }
    if (collapsed === undefined) setOwnCollapsed(value => !value);
    else onToggleCollapsed?.();
  }
  function requestDismiss() {
    if (!onDismiss || disabled) return;
    if (hasDraft && !current.confirmingDismiss) {
      // The confirmation must be visible, so a collapsed block is opened first.
      if (!panelVisible) {
        if (launcher.launcher) setLauncherCollapsed(false);
        else toggle();
      }
      updateSurface(previous => ({ ...previous, confirmingDismiss: true, dismissError: null }));
      return;
    }
    void dismiss();
  }
  function cancelDismiss() {
    if (current.dismissing) return;
    updateSurface(previous => ({ ...previous, confirmingDismiss: false, dismissError: null }));
  }
  async function dismiss(): Promise<void> {
    if (!onDismiss || disabled || current.dismissing) return;
    // A pick may still be storing bytes; waiting keeps a dismissal from orphaning them.
    updateSurface(previous => ({ ...previous, dismissing: true, dismissError: null }));
    try {
      // A pick may still be storing bytes; waiting keeps a dismissal from orphaning them.
      await picks.waitForReads();
      await discardCopies(leftoverCopies.current);
      await onDismiss(draftFiles());
      setSurface(previous => previous.roundId === round.id ? { ...previous, dismissing: false } : previous);
    } catch (error) {
      setSurface(previous => previous.roundId === round.id ? {
        ...previous, dismissing: false, confirmingDismiss: hasDraft,
        dismissError: errorMessage(error),
      } : previous);
    }
  }

  /**
   * The store that accepts a pick for one slide. A pick, and a retry of it, stay bound
   * to the slide the person was looking at when they picked, even after the panel moves
   * on, so a file never lands on a question the person did not attach it to.
   */
  function acceptFor(target: ActiveSlide): (picked: readonly File[], selection: number) => Promise<void> {
    /**
     * A batch is all-or-nothing: every file is stored first and only then added to the
     * draft, so a failure partway leaves nothing behind and a retry cannot duplicate a
     * prefix. The hook records the failure against this same selection, so an unrelated
     * successful pick cannot release the gate.
     */
    return async (picked, selection) => {
      if (files === undefined) return;
      // A copy a previous batch failed to delete is finished here, so it never outlives the
      // selection that discarded it.
      await discardCopies(leftoverCopies.current);
      // Every file is read before anything is stored, so a partially read selection never
      // looks like a batch that can be retried from its middle.
      const reads = await readFilesBase64(picked);
      const saved: QuestionAttachment[] = [];
      try {
        for (const read of reads) saved.push(await files.save({ name: read.file.name, bytes: read.file.size, data: read.data }));
      } catch (failure) {
        // The objects this batch already stored would otherwise be orphaned, and a retry
        // would duplicate them.
        await discardCopies(saved);
        throw failure;
      }
      draft.addPicked(saved.map(attachment => ({ attachment, slide: target })), selection);
    };
  }
  /**
   * Delete the stored copies a selection no longer names. A delete that fails is kept and
   * tried again while this form stays open: on the next pick, when the selection is
   * discarded, before the answer leaves, and on dismissal. A copy that outlives the form is
   * reported and may remain in the conversation's store, because the host's own reclaim only
   * removes identities a discarded draft record named.
   */
  async function discardCopies(attachments: readonly QuestionAttachment[]): Promise<void> {
    if (files === undefined || attachments.length === 0) return;
    for (const attachment of attachments) {
      try {
        await files.discard?.(attachment);
        leftoverCopies.current = leftoverCopies.current.filter(entry => entry.id !== attachment.id);
      } catch (failure) {
        if (!leftoverCopies.current.some(entry => entry.id === attachment.id)) leftoverCopies.current.push(attachment);
        console.warn('kanban: a discarded answer file could not be deleted; its stored copy may remain in this conversation.', failure);
      }
    }
  }
  /** Queue the files picked for one slide. */
  function attach(target: ActiveSlide, picked: readonly File[]): void {
    if (files === undefined || picked.length === 0) return;
    picks.pick(picked, acceptFor(target));
  }
  /**
   * Detach one file and delete its stored draft copy. The draft copy is otherwise
   * unreachable, so leaving it would accumulate bytes the person discarded.
   */
  function detach(attachment: QuestionAttachment, remove: () => void): void {
    changeAnswer(remove);
    void discardCopies([attachment]);
  }

  function draftFiles(): QuestionAttachment[] {
    return orderedAttachments(draft.current());
  }
  /** Read every attached file so the submission can deliver its exact bytes. */
  async function collectedFiles(): Promise<QuestionAttachmentDraft[]> {
    if (files === undefined) return [];
    const collected: QuestionAttachmentDraft[] = [];
    for (const attachment of draftFiles()) {
      collected.push({ id: attachment.id, name: attachment.name, bytes: attachment.bytes, data: await files.load(attachment) });
    }
    return collected;
  }
  async function send(): Promise<void> {
    if (active.kind !== 'notes' || !canSubmitNow || sending.current) return;
    sending.current = true;
    updateSurface(previous => ({ ...previous, submission: 'submitting', error: null }));
    try {
      // A file selected moments ago may still be reading, so waiting keeps the reply from
      // omitting evidence the person already attached. A selection that needs a decision is
      // reported by its own notice, not as a delivery error: the answer simply does not go
      // out yet, and the round returns to its idle state.
      if (picks.outstanding() && !(await picks.settle())) {
        updateSurface(previous => ({ ...previous, submission: 'idle' }));
        return;
      }
      // The answer is about to leave the form, so any copy it still owes a delete is
      // finished here rather than waiting for a pick that may never come. A reply with no
      // such copy stays synchronous, which the duplicate-submit guard depends on.
      if (leftoverCopies.current.length > 0) await discardCopies(leftoverCopies.current);
      const pageFiles: Record<string, readonly { name: string }[]> = {};
      for (const page of round.pages) {
        const attached = orderedPageAttachments(draft.current(), page.callId);
        if (attached.length > 0) pageFiles[page.callId] = attached.map(attachment => ({ name: attachment.name }));
      }
      const text = formatAnswers(round, draft.current().answers, draft.current().generalNotes, pageFiles, orderedRoundAttachments(draft.current()).map(attachment => ({ name: attachment.name })));
      // A round with files reads them before sending, so a vanished object fails the
      // submission whole and the draft survives for a retry. A text-only answer keeps
      // the synchronous call the double-click guard relies on.
      const attached = draftFiles().length === 0 ? [] : await collectedFiles();
      const pageVersions = round.pages.map(({ questionId, contentRevision }) => ({ questionId, contentRevision }));
      await onSubmit(text, attached, pageVersions);
      // The dock hides this form as soon as the submission is recorded; the feed
      // confirms the answer instead of a local "submitted" status.
    } catch (error) {
      setSurface(previous => previous.roundId === round.id ? { ...previous, submission: 'failed', error: errorMessage(error) } : previous);
    } finally {
      sending.current = false;
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send();
  }
  /** The page number the failure state belongs to, for a request that never left the form. */
  function failureNotice(callId: string, message: string): ReactNode {
    const number = round.pages.findIndex(page => page.callId === callId) + 1;
    return <div className="kq-notice" data-tone="failed" role="status">
      <p className="kq-notice-title">Question {number} wasn’t revised</p>
      <p className="kq-hint">Keep answering the original question or try again. Your draft is saved.</p>
      <p className="kq-hint">{message}</p>
      <div className="kq-notice-actions">
        <button ref={retryRef} type="button" className="kq-secondary" onClick={() => retryRevision(callId)}>Request revision again</button>
      </div>
    </div>;
  }
  /**
   * The round-level status shown on every page of the round, including Additional Notes:
   * while the agent revises, when the request was not applied, and which pages changed.
   */
  function renderRevisionNotice(): ReactNode {
    const failure = current.requestFailure;
    // The feed is authoritative: when it already shows this round's revision, a local
    // admission error (for example a lost acknowledgment) must not mask it.
    if (failure !== null && revision === undefined) return failureNotice(failure.callId, failure.message);
    if (revision === undefined) return null;
    const number = requestedNumber ?? 1;
    if (revision.status === 'pending') {
      return <div className="kq-notice" data-tone="pending" role="status">
        <p className="kq-notice-title">Revising question {number}…</p>
        <p className="kq-hint">This round stays on question {number}. Your draft is saved and you can still use the chat.</p>
      </div>;
    }
    const outstanding = outstandingReview();
    if (revision.status === 'failed') {
      return <div className="kq-notice" data-tone="failed" role="status">
        <p className="kq-notice-title">Question {number} wasn’t revised</p>
        <p className="kq-hint">Keep answering the original question or try again. Your draft is saved.</p>
        {outstanding.length > 0 && <p className="kq-hint">Still needs a new answer: {outstanding.map(entry => 'question ' + entry.page).join(', ')}.</p>}
        <div className="kq-notice-actions">
          <button ref={retryRef} type="button" className="kq-secondary" disabled={disabled} onClick={() => retryRevision(revisionRequestedEntry?.callId)}>Request revision again</button>
          {outstanding[0] !== undefined && <button type="button" className="kq-secondary kq-notice-link" disabled={disabled} onClick={() => goTo({ kind: 'page', callId: outstanding[0]!.callId })}>Go to question {outstanding[0]!.page}</button>}
        </div>
      </div>;
    }
    const changed = revision.changed.flatMap(change => {
      const index = round.pages.findIndex(page => page.questionId === change.questionId);
      // "Answer kept" is only true when a valid current answer exists; a context-only
      // revision of an unanswered page still needs its answer.
      const text = needsRedo(change.questionId) ? 'Answer again' : change.requiresNewAnswer ? 'New answer saved' : 'Answer kept';
      return index < 0 ? [] : [{ page: index + 1, questionId: change.questionId, text }];
    });
    const listed = new Set(changed.map(change => change.questionId));
    const extra = outstanding.filter(entry => !listed.has(entry.questionId));
    if (changed.length === 0 && extra.length === 0) return null;
    const numbers = changed.map(change => change.page);
    // A jump must lead somewhere else. When the only page needing a new answer is the one
    // already open, the local page status carries the instruction and no no-op jump is
    // offered; a different pending page keeps its jump.
    const activePageCallId = active.kind === 'page' ? active.callId : undefined;
    const jump = [
      ...changed.filter(change => change.text === 'Answer again').map(change => ({ callId: pageOfQuestion(change.questionId)?.callId, page: change.page })),
      ...extra.map(entry => ({ callId: entry.callId, page: entry.page })),
    ].find(candidate => candidate.callId !== undefined && candidate.callId !== activePageCallId);
    const targetCallId = jump?.callId;
    const targetPage = jump?.page;
    return <div className="kq-notice" data-tone="updated" role="status">
      <div className="kq-notice-row">
        <div className="kq-notice-copy">
          {changed.length > 0 && <p className="kq-notice-title">{numbers.length === 1 ? 'Question ' : 'Questions '}{pageNumbers(numbers)} updated</p>}
          {changed.length > 0 && <p className="kq-hint">{changed.map(change => change.page + ': ' + change.text).join(' · ')}</p>}
          {extra.length > 0 && <p className="kq-hint">Still needs a new answer: {extra.map(entry => 'question ' + entry.page).join(', ')}.</p>}
        </div>
        {targetCallId !== undefined && targetPage !== undefined && <button type="button" className="kq-secondary kq-notice-link" disabled={disabled} onClick={() => goTo({ kind: 'page', callId: targetCallId })}>Go to question {targetPage}</button>}
      </div>
    </div>;
  }
  const revisionNotice = reasonStep ? null : renderRevisionNotice();

  return <>
    <style>{questionCss}</style>
    <form ref={stripRef} className="kq-strip" aria-label="Questions from the agent" hidden={hidden} aria-hidden={hidden || undefined} onSubmit={submit}>
      <button type="button" className="kq-header" aria-expanded={panelVisible} aria-controls={bodyId} onClick={toggle}>
        <span className="kq-icon"><QuestionGlyph /></span>
        <span className="kq-title">Questions from the agent</span>
        <span className="kq-progress" aria-live="polite">{roundPending ? 'Revising · ' : ''}{index + 1} / {slides.length}</span>
        <span className="kq-chevron" data-open={panelVisible}><Chevron up={panelVisible} /></span>
      </button>
      {/* A collapsed or compact block still reports that this round is waiting. */}
      {!panelVisible && roundPending && requestedNumber !== undefined && <div className="kq-collapsed-status"><p role="status">Revising question {requestedNumber}…</p></div>}
      {panelVisible && <div className="kq-panel" id={bodyId} {...(overflow.panel ? { tabIndex: 0, role: 'group', 'aria-label': 'Question details' } : {})} onPaste={event => {
        // Paste belongs to the whole panel, not only its body: a file pasted while the
        // attach control or a footer button has focus still reaches the active slide.
        // Pasted text stays text, and a surface that is submitting or dismissing takes
        // no new file.
        const picked = clipboardFiles(event.clipboardData);
        if (picked.length === 0) return;
        event.preventDefault();
        if (disabled) return;
        attach(active, picked);
      }}>
        {revisionNotice !== null && <div className="kq-notice-band">{revisionNotice}</div>}
        <div className="kq-body">
          <div className="kq-scroll" {...(overflow.body ? { tabIndex: 0, role: 'group', 'aria-label': 'Question details' } : {})}>
            {round.answered && <p className="kq-status" role="status">This round has been answered in the conversation.</p>}
            {reasonStep && reasonEntry ? <section className="kq-slide" aria-labelledby={headingId}>
              <div ref={headingRef} id={headingId} role="heading" aria-level={3} tabIndex={-1} className="kq-question">Request revision for question {reasonIndex + 1}</div>
              <div className="kq-step"><Markdown text={reasonEntry.page.question} /></div>
              <label className="kq-field">Reason
                <select ref={reasonRef} className="kq-select" aria-label="Reason" value={current.reason} disabled={current.requestSending} onChange={event => {
                  const reason = event.target.value as RevisionReason;
                  updateSurface(previous => ({ ...previous, reason }));
                }}>
                  {REVISION_REASONS.map(reason => <option key={reason} value={reason}>{reason}</option>)}
                </select>
              </label>
              <p className="kq-hint kq-reason-hint">The reason and these notes go to the chat. Answers and attachments stay in the draft.</p>
              <label className="kq-field">Notes for this answer (included in the request)
                <textarea className="kq-input kq-revision-input" aria-label="Notes for this answer (included in the request)" value={draftAnswer(value, reasonEntry.callId).notes} disabled={current.requestSending} onChange={event => changeAnswer(() => draft.setText(reasonEntry.callId, 'notes', event.target.value, reasonEntry.contentRevision))} />
              </label>
              {current.requestFailure !== null && <p className="kq-error" role="alert">{current.requestFailure.message}</p>}
            </section> : entry ? <section className="kq-slide" aria-labelledby={headingId}>
              {entry.page.context && <div className="kq-context"><Markdown text={entry.page.context} /></div>}
              {pageNeedsRedo && <p className="kq-page-status">Question updated · Answer again</p>}
              <div className="kq-question-row">
                <div className="kq-question-head">
                  <div ref={headingRef} id={headingId} role="heading" aria-level={3} tabIndex={-1} className="kq-question"><Markdown text={entry.page.question} /></div>
                  {entry.page.weight && <span className={'kq-weight kq-weight-' + entry.page.weight}>{WEIGHT_LABELS[entry.page.weight]}</span>}
                </div>
                {onRequestRevision !== undefined && round.complete && !disabled && <button ref={revisionTriggerRef} type="button" className="kq-secondary kq-revise" onClick={() => openRevision(entry.callId)}>Request revision</button>}
              </div>
              {pageNeedsRedo && <p className="kq-hint kq-redo-hint">Answer again. Your notes and files are still here.</p>}
              {entry.page.model_lean && <p className="kq-lean">I lean toward <strong>{entry.page.model_lean}</strong>{entry.page.model_lean_reason ? ' — ' + entry.page.model_lean_reason : ''}</p>}
              {entry.page.type === 'freetext'
                ? <label className="kq-field">Your answer
                  <textarea className="kq-input" aria-label="Your answer" value={answer.text} disabled={disabled} onChange={event => changeAnswer(() => draft.setText(entry.callId, 'text', event.target.value, entry.contentRevision))} />
                </label>
                : <ChoiceOptions
                    prefix={prefix}
                    callId={entry.callId}
                    type={entry.page.type}
                    options={(entry.page.options ?? []).map(option => ({ title: option.title, description: option.description }))}
                    selected={answer.choices}
                    disabled={disabled}
                    focus={optionFocus}
                    lean={entry.page.model_lean}
                    other={{ text: answer.other, active: otherActive }}
                    onFocus={focusOption}
                    onSelect={choose}
                    onOtherText={value => changeAnswer(() => draft.setText(entry.callId, 'other', value, entry.contentRevision))}
                  />}
              <label className="kq-field">Notes for this answer
                <textarea className="kq-input" aria-label="Notes for this answer" value={answer.notes} disabled={disabled} onChange={event => changeAnswer(() => draft.setText(entry.callId, 'notes', event.target.value, entry.contentRevision))} />
              </label>
              {entry.page.answers_affect_followup && <p className="kq-hint">Your answer here will shape follow-up questions.</p>}
            </section> : <section className="kq-slide" aria-labelledby={headingId}>
              <div ref={headingRef} id={headingId} role="heading" aria-level={3} tabIndex={-1} className="kq-question">Additional Notes</div>
              {round.pages.length === 0 && <p className="kq-hint">Waiting for question pages.</p>}
              <textarea className="kq-input" aria-label="Additional Notes" placeholder="Anything else the agent should know?" value={value.generalNotes} disabled={disabled} onChange={event => changeAnswer(() => draft.setGeneralNotes(event.target.value))} />
              {newPage && <div className="kq-new-page" role="status">
                <span>New question received.</span>
                <button type="button" className="kq-secondary" onClick={() => goTo({ kind: 'page', callId: newPage.callId })}>Answer new question</button>
              </div>}
            </section>}
            {current.error && <p className="kq-error" role="alert">{current.error}</p>}
            {current.dismissError && <p className="kq-error" role="alert">{current.dismissError}</p>}
          </div>
          {/* The cue sits on the body's lower edge, out of its flow: the question is still
              below the visible body, and the person has not reached the end. */}
          <MoreBelow visible={overflow.moreBelow} />
        </div>
        {/* A failed selection stays visible above a long slide, and its two ways out
            live beside the message rather than inside the slide. */}
        <AttachmentFailureNotice failed={picks.failed} message={failureMessage} disabled={disabled} onRetry={picks.retryFailed} onDiscard={() => {
          picks.discardFailed();
          // A copy an earlier batch failed to delete is finished when the person resolves
          // the selection, so it does not have to wait for another pick.
          void discardCopies(leftoverCopies.current);
        }} />
        <footer className="kq-footer">
          {reasonStep ? <>
            <div className="kq-footer-actions kq-revision-actions">
              <button type="button" className="kq-secondary" disabled={current.requestSending} onClick={cancelRevision}>Cancel</button>
              <button type="button" className="kq-primary" disabled={current.requestSending} onClick={() => void sendRevision()}>{current.requestSending ? 'Sending…' : 'Send revision request'}</button>
            </div>
          </> : current.confirmingDismiss ? <>
            <p className="kq-confirm-text">Discard this and other unanswered rounds? Your answers and notes will not be submitted.</p>
            <div className="kq-footer-actions">
              <button ref={keepAnsweringRef} type="button" className="kq-secondary" disabled={current.dismissing} onClick={cancelDismiss}>Keep answering</button>
              <button type="button" className="kq-secondary kq-dismiss-confirm" disabled={current.dismissing} onClick={() => void dismiss()}>{current.dismissing ? 'Dismissing…' : 'Dismiss questions'}</button>
            </div>
          </> : <>
            {awaitingTurn && <p className="kq-waiting" role="status">Waiting for the agent to finish this turn before Submit is available.</p>}
            {onDismiss && <button ref={dismissRef} type="button" className="kq-secondary kq-dismiss" disabled={disabled} onClick={requestDismiss}>Dismiss</button>}
            {files !== undefined && <div className="ka-attachment-bar" role="group" aria-label={filesLabel}>
              <AttachButton label={attachLabel} buttonRef={attachRef} disabled={disabled} onPick={picked => attach(active, picked)} />
              <AttachmentChips attachments={activeAttachments} disabled={disabled} focusFallback={attachRef} onRemove={attachmentId => {
                const attached = activeAttachments.find(item => item.id === attachmentId);
                if (attached === undefined) return;
                detach(attached, () => {
                  if (active.kind === 'page') draft.removePageFile(active.callId, attachmentId);
                  else draft.removeRoundFile(attachmentId);
                });
              }} />
            </div>}
            <div className="kq-footer-actions">
              <button type="button" className="kq-secondary" onClick={back} disabled={index === 0 || disabled}>Back</button>
              {active.kind === 'notes'
                ? <button type="button" className="kq-primary" disabled={!canSubmitNow} onClick={event => { if (event.detail > 1) return; void send(); }}>{current.submission === 'submitting' ? 'Submitting…' : 'Submit'}</button>
                : <button type="button" className="kq-primary" onClick={next} disabled={!canAdvance}>Next</button>}
            </div>
          </>}
        </footer>
      </div>}
    </form>
  </>;
}
