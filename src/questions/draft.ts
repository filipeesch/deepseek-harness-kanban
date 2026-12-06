import type { QuestionAnswer, QuestionAttachment, QuestionDraftContent, QuestionDraftSlide, QuestionPage, QuestionRound, StoredQuestionDraft } from '../shared/types.js';
import { answerFor, emptyAnswer } from './validation.js';

/**
 * The in-progress form state for one round. Only the durable subset is persisted;
 * the panel's collapsed state, submission status, and dismissal confirmation stay
 * in the form because they describe the mounted surface, not the answer.
 */
export interface QuestionDraft {
  roundId: string;
  /** Monotonic per-round content version; navigation alone never advances it. */
  draftRevision: number;
  answers: Record<string, QuestionAnswer>;
  generalNotes: string;
  /** Files attached to each page, keyed by the page callId. */
  pageAttachments: Record<string, QuestionAttachment[]>;
  /** Files attached to the round as a whole. */
  roundAttachments: QuestionAttachment[];
  /** Attachment ids in the order they were attached, across every slide. */
  attachmentOrder: string[];
  active: QuestionDraftSlide | null;
}

/** A draft with nothing entered, positioned on the round's first slide. */
export function emptyDraft(roundId: string): QuestionDraft {
  return { roundId, draftRevision: 0, answers: Object.create(null) as Record<string, QuestionAnswer>, generalNotes: '', pageAttachments: Object.create(null) as Record<string, QuestionAttachment[]>, roundAttachments: [], attachmentOrder: [], active: null };
}

function copyAnswer(answer: QuestionAnswer): QuestionAnswer {
  return { choices: [...answer.choices], text: answer.text, other: answer.other, notes: answer.notes, revision: answer.revision ?? 0 };
}

/**
 * The page content revision one answer was entered for.
 *
 * A missing value belongs to an answer stored before revisions existed, which answers the
 * page's original content, so it reads as revision zero.
 */
export function answerRevision(answer: QuestionAnswer | undefined): number {
  return answer?.revision ?? 0;
}

/**
 * Apply the round's current page revisions to a draft.
 *
 * A revision that changed a page's wording, type, or available answers invalidates the
 * active answer entered for the previous version: its choices, free text, and Other text
 * are dropped, while its Notes and attached files stay with the page. The revision the
 * answer was entered for is kept, so the page keeps reporting that it needs a new answer
 * until one is actually given; a context-only revision changes nothing here.
 *
 * @param round - the round whose pages the draft answers.
 * @param draft - the draft to reconcile.
 * @returns the same draft when nothing was invalidated, else a reconciled copy.
 */
export function reconcileDraft(round: QuestionRound, draft: QuestionDraft): QuestionDraft {
  let answers = draft.answers;
  for (const page of round.pages) {
    const answer = answerFor(answers, page.callId);
    if (answer === undefined || answerRevision(answer) === page.contentRevision) continue;
    if (answer.choices.length === 0 && answer.text.trim() === '' && answer.other.trim() === '') continue;
    if (answers === draft.answers) answers = { ...draft.answers };
    answers[page.callId] = { ...answer, choices: [], text: '', other: '' };
  }
  return answers === draft.answers ? draft : { ...draft, answers };
}

/** One attachment as the durable projection keeps it; the array copy is detached. */
function copyAttachment(attachment: QuestionAttachment): QuestionAttachment {
  return { id: attachment.id, name: attachment.name, bytes: attachment.bytes };
}

/**
 * The attachment order a stored projection implies. A record written before the order
 * was stored has none, so its attachments keep the order the projection lists them:
 * page files in page order, then round files.
 */
function orderedIds(stored: QuestionDraftContent): string[] {
  if (stored.attachmentOrder !== undefined) return [...stored.attachmentOrder];
  return [
    ...Object.values(stored.pageAttachments ?? {}).flatMap(attachments => attachments.map(attachment => attachment.id)),
    ...(stored.roundAttachments ?? []).map(attachment => attachment.id),
  ];
}

/**
 * Rebuild a draft from its stored projection. Answers stay keyed by page callId, so
 * pages that arrived after the projection remain answerable; an active page that no
 * longer exists falls back to the round's first slide. Stored data is copied because
 * the bridge keeps the original for hydration.
 */
export function restoreDraft(roundId: string, stored: QuestionDraftContent | undefined): QuestionDraft {
  if (stored === undefined) return emptyDraft(roundId);
  const answers: Record<string, QuestionAnswer> = Object.create(null) as Record<string, QuestionAnswer>;
  for (const [callId, answer] of Object.entries(stored.answers)) answers[callId] = copyAnswer(answer);
  const pageAttachments: Record<string, QuestionAttachment[]> = Object.create(null) as Record<string, QuestionAttachment[]>;
  for (const [callId, attachments] of Object.entries(stored.pageAttachments ?? {})) pageAttachments[callId] = attachments.map(copyAttachment);
  return {
    roundId,
    draftRevision: stored.draftRevision ?? 0,
    answers,
    generalNotes: stored.generalNotes,
    pageAttachments,
    roundAttachments: (stored.roundAttachments ?? []).map(copyAttachment),
    attachmentOrder: orderedIds(stored),
    active: stored.active === null ? null : { ...stored.active },
  };
}

/**
 * Advance one draft's content version only when its durable content changed.
 *
 * Navigating between slides rewrites the draft's active position, which is presentation,
 * not an answer: sharing a version with the content it describes is what lets the host
 * refuse an older view's save without refusing a legitimate navigation.
 */
export function withDraftRevision(base: QuestionDraft, next: QuestionDraft): QuestionDraft {
  if (next.draftRevision !== base.draftRevision) return next;
  const comparable = (draft: QuestionDraft): string => JSON.stringify({ ...toDraftContent(draft), active: null });
  return comparable(base) === comparable(next) ? next : { ...next, draftRevision: base.draftRevision + 1 };
}

/** The durable content of a draft; the host stamps its own retention time. */
export function toDraftContent(draft: QuestionDraft): QuestionDraftContent {
  const answers: Record<string, QuestionAnswer> = {};
  for (const [callId, answer] of Object.entries(draft.answers)) answers[callId] = copyAnswer(answer);
  const pageAttachments: Record<string, QuestionAttachment[]> = {};
  for (const [callId, attachments] of Object.entries(draft.pageAttachments)) {
    if (attachments.length > 0) pageAttachments[callId] = attachments.map(copyAttachment);
  }
  return {
    draftRevision: draft.draftRevision,
    answers,
    generalNotes: draft.generalNotes,
    ...(Object.keys(pageAttachments).length === 0 ? {} : { pageAttachments }),
    ...(draft.roundAttachments.length === 0 ? {} : { roundAttachments: draft.roundAttachments.map(copyAttachment) }),
    ...(draft.attachmentOrder.length === 0 ? {} : { attachmentOrder: [...draft.attachmentOrder] }),
    active: draft.active === null ? null : { ...draft.active },
  };
}

/** The durable projection of a draft, stamped for the host's retention ordering. */
export function toStoredDraft(draft: QuestionDraft, updatedAt: string): StoredQuestionDraft {
  return { ...toDraftContent(draft), updatedAt };
}

/** Whether anything was entered in the draft, including Additional Notes and files. */
export function hasContent(draft: QuestionDraft): boolean {
  if (draft.generalNotes.trim().length > 0) return true;
  if (draft.roundAttachments.length > 0) return true;
  if (Object.values(draft.pageAttachments).some(attachments => attachments.length > 0)) return true;
  return Object.values(draft.answers).some(answer =>
    answer.choices.length > 0 || answer.text.trim().length > 0 || answer.other.trim().length > 0 || answer.notes.trim().length > 0);
}

/** The slide the panel shows: the recorded one while it still exists, else the first received page. */
export function activeSlide(round: QuestionRound, draft: QuestionDraft): QuestionDraftSlide {
  const requested = draft.active;
  if (requested?.kind === 'notes') return { kind: 'notes' };
  if (requested?.kind === 'page' && round.pages.some(page => page.callId === requested.callId)) return { kind: 'page', callId: requested.callId };
  const first = round.pages[0];
  return first === undefined ? { kind: 'notes' } : { kind: 'page', callId: first.callId };
}

/** The answer recorded for one page, or an empty answer when the page was never answered. */
export function draftAnswer(draft: QuestionDraft, callId: string): QuestionAnswer {
  return answerFor(draft.answers, callId) ?? emptyAnswer();
}

/** The files attached to one page, which is empty when the page has none. */
export function pageAttachments(draft: QuestionDraft, callId: string): readonly QuestionAttachment[] {
  return draft.pageAttachments[callId] ?? [];
}

/**
 * Every attachment of the draft in the order the person attached it, across pages
 * and the round. The reply names each file in its owning block, but the files
 * themselves travel in this order so a delivered answer matches how it was written.
 *
 * @param draft - the draft whose attachments are collected.
 * @returns the attachments, ordered as they were attached.
 */
export function orderedAttachments(draft: QuestionDraft): QuestionAttachment[] {
  const byId = new Map<string, QuestionAttachment>();
  for (const attachments of Object.values(draft.pageAttachments)) {
    for (const attachment of attachments) byId.set(attachment.id, attachment);
  }
  for (const attachment of draft.roundAttachments) byId.set(attachment.id, attachment);
  const ordered: QuestionAttachment[] = [];
  for (const id of draft.attachmentOrder) {
    const attachment = byId.get(id);
    if (attachment === undefined) continue;
    byId.delete(id);
    ordered.push(attachment);
  }
  // A record restored without an order keeps its remaining files in collection order.
  for (const attachment of byId.values()) ordered.push(attachment);
  return ordered;
}

function withAnswer(draft: QuestionDraft, callId: string, answer: QuestionAnswer): QuestionDraft {
  return { ...draft, answers: { ...draft.answers, [callId]: answer } };
}

/**
 * Record a choice; equals the form's choice semantics for single and multiple selection.
 *
 * The recorded answer carries the page content revision it was made against, so a later
 * content revision can tell that this answer no longer applies to the page.
 *
 * @param revision - the page's current content revision; defaults to the original content.
 */
export function choose(draft: QuestionDraft, page: QuestionPage, callId: string, value: string, checked: boolean, revision = 0): QuestionDraft {
  const previous = draftAnswer(draft, callId);
  const choices = page.type === 'exclusive'
    ? [value]
    : checked
      ? [...previous.choices.filter(choice => choice !== value), value]
      : previous.choices.filter(choice => choice !== value);
  return withAnswer(draft, callId, { ...previous, choices, revision });
}

/**
 * Replace one free-text field of an answer: the free-text answer, Other text, or that
 * answer's notes.
 *
 * Editing Notes never makes a page that needs a new answer look answered: only the answer
 * itself records the page content revision it belongs to.
 *
 * @param revision - the page's current content revision; defaults to the original content.
 */
export function setAnswerText(draft: QuestionDraft, callId: string, field: 'text' | 'other' | 'notes', value: string, revision = 0): QuestionDraft {
  const previous = draftAnswer(draft, callId);
  const next = { ...previous, [field]: value };
  return withAnswer(draft, callId, field === 'notes' ? next : { ...next, revision });
}

/** Replace the round-wide Additional Notes. */
export function setGeneralNotes(draft: QuestionDraft, value: string): QuestionDraft {
  return { ...draft, generalNotes: value };
}

/** Record the slide the user is viewing. */
export function setActive(draft: QuestionDraft, slide: QuestionDraftSlide): QuestionDraft {
  return { ...draft, active: slide };
}

/** Attach one file to a page; a page that arrives later still accepts files. */
export function addPageAttachment(draft: QuestionDraft, callId: string, attachment: QuestionAttachment): QuestionDraft {
  const current = draft.pageAttachments[callId] ?? [];
  // The order records when each file was attached, which page order does not preserve.
  const attachmentOrder = [...draft.attachmentOrder, attachment.id];
  return { ...draft, attachmentOrder, pageAttachments: { ...draft.pageAttachments, [callId]: [...current, copyAttachment(attachment)] } };
}

/** Detach one file from a page, leaving the page's answer untouched. */
export function removePageAttachment(draft: QuestionDraft, callId: string, attachmentId: string): QuestionDraft {
  const current = draft.pageAttachments[callId] ?? [];
  const remaining = current.filter(attachment => attachment.id !== attachmentId);
  const pageAttachments = { ...draft.pageAttachments };
  if (remaining.length === 0) delete pageAttachments[callId];
  else pageAttachments[callId] = remaining;
  return { ...draft, pageAttachments, attachmentOrder: draft.attachmentOrder.filter(id => id !== attachmentId) };
}

/** Attach one file to the round as a whole. */
export function addRoundAttachment(draft: QuestionDraft, attachment: QuestionAttachment): QuestionDraft {
  return { ...draft, attachmentOrder: [...draft.attachmentOrder, attachment.id], roundAttachments: [...draft.roundAttachments, copyAttachment(attachment)] };
}

/** One slide's files in the order the person picked them. */
export function orderedPageAttachments(draft: QuestionDraft, callId: string): QuestionAttachment[] {
  return byAttachmentOrder(draft, draft.pageAttachments[callId] ?? []);
}

/** The round's files in the order the person picked them. */
export function orderedRoundAttachments(draft: QuestionDraft): QuestionAttachment[] {
  return byAttachmentOrder(draft, draft.roundAttachments);
}

/**
 * Sort one slide's files by the round's attachment order.
 *
 * A file can be stored out of order (a retry, or a slow read), so what a surface shows and
 * what a reply names both follow the order the person attached them in, not the order the
 * files landed in.
 */
function byAttachmentOrder(draft: QuestionDraft, attachments: readonly QuestionAttachment[]): QuestionAttachment[] {
  const rank = new Map(draft.attachmentOrder.map((id, index) => [id, index]));
  return [...attachments].sort((left, right) => (rank.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(right.id) ?? Number.MAX_SAFE_INTEGER));
}

/** One file a selection placed on one slide. */
export interface PickedAttachment {
  readonly attachment: QuestionAttachment;
  readonly slide: QuestionDraftSlide;
}

/**
 * Insert one selection's files where the person picked them.
 *
 * A pick can resolve after later picks were already stored, because a slow read or a retry
 * finishes later than the click that started it. The round's delivery order is therefore
 * rebuilt by pick rank rather than by completion time: each file goes after every stored
 * file picked no later than its own selection, which keeps the order the person attached
 * them in without duplicating a file.
 *
 * @param draft - the draft to extend.
 * @param picked - the files of one selection, in source order.
 * @param rank - the pick rank of a stored attachment; an attachment with no recorded rank,
 *   such as one restored from a stored draft, predates every pick of this form.
 * @param sequence - the pick rank of this selection.
 */
export function addPickedAttachments(draft: QuestionDraft, picked: readonly PickedAttachment[], rank: (attachmentId: string) => number, sequence: number): QuestionDraft {
  let pageAttachments = draft.pageAttachments;
  let roundAttachments = draft.roundAttachments;
  let attachmentOrder = draft.attachmentOrder;
  for (const entry of picked) {
    // The whole selection keeps its source order: each file lands after every file picked
    // at or before this selection, including the one inserted just before it.
    let at = 0;
    attachmentOrder.forEach((id, index) => { if (rank(id) <= sequence) at = index + 1; });
    attachmentOrder = [...attachmentOrder.slice(0, at), entry.attachment.id, ...attachmentOrder.slice(at)];
    if (entry.slide.kind === 'page') {
      const current = pageAttachments[entry.slide.callId] ?? [];
      pageAttachments = { ...pageAttachments, [entry.slide.callId]: [...current, copyAttachment(entry.attachment)] };
    } else {
      roundAttachments = [...roundAttachments, copyAttachment(entry.attachment)];
    }
  }
  return { ...draft, pageAttachments, roundAttachments, attachmentOrder };
}

/** Detach one file from the round as a whole. */
export function removeRoundAttachment(draft: QuestionDraft, attachmentId: string): QuestionDraft {
  return { ...draft, attachmentOrder: draft.attachmentOrder.filter(id => id !== attachmentId), roundAttachments: draft.roundAttachments.filter(attachment => attachment.id !== attachmentId) };
}
