import type { QuestionAttachment, QuestionDraftContent } from '../shared/types.js';

/**
 * Merge one draft write into the stored draft without letting a stale view erase current
 * answers, notes, or attachment links.
 *
 * The client's content counter is a hint, not a truth: two views of the same conversation
 * can hold different counters, and a lagging view can even hold a larger one after local
 * edits. The durable page revision stamped on every answer is the content evidence: an
 * answer stamped for an older page version never replaces one stamped for the current
 * version. Navigation (the active slide) is presentation and always follows the write, so
 * an ordinary slide-only save still restores the last slide.
 *
 * @param current - the stored draft, when one exists.
 * @param incoming - the parsed write from one view.
 * @returns the content to store.
 */
export function mergeDraftWrite(current: QuestionDraftContent | undefined, incoming: QuestionDraftContent): QuestionDraftContent {
  if (current === undefined) return { ...incoming };
  const incomingRevision = incoming.draftRevision ?? 0;
  const currentRevision = current.draftRevision ?? 0;
  // A lower counter is a stale view; an equal or higher counter can still carry an answer
  // stamped for an older page revision, which is the stronger content evidence.
  const counterStale = incomingRevision < currentRevision;
  const bothCountersKnown = incoming.draftRevision !== undefined && current.draftRevision !== undefined;
  // An equal counter with different content cannot be ordered by the counter itself; the
  // stored content wins so a same-version save can only move the active slide. A draft
  // written before versions existed has no ordering evidence, so its content is accepted.
  let stale = counterStale
    || (current.draftRevision !== undefined && incoming.draftRevision === undefined)
    || (bothCountersKnown && incomingRevision === currentRevision && !sameDraftContent(current, incoming));
  if (!stale) {
    for (const [callId, stored] of Object.entries(current.answers)) {
      const answer = Object.hasOwn(incoming.answers, callId) ? incoming.answers[callId] : undefined;
      // A stale view may omit the revised page. A current view still sends its answer
      // record (with its version) when the person clears its selection or text.
      if ((stored.revision ?? 0) > (answer?.revision ?? 0)) {
        stale = true;
        break;
      }
    }
  }
  const answers: QuestionDraftContent['answers'] = {};
  for (const [callId, answer] of Object.entries(incoming.answers)) {
    const stored = current.answers[callId];
    const keepStored = stored !== undefined && (stale || (stored.revision ?? 0) > (answer.revision ?? 0));
    answers[callId] = keepStored ? { ...stored, choices: [...stored.choices] } : { ...answer, choices: [...answer.choices] };
  }
  // A stale write may predate answers the current view already gave; it cannot erase them.
  if (stale) {
    for (const [callId, stored] of Object.entries(current.answers)) {
      if (answers[callId] === undefined) answers[callId] = { ...stored, choices: [...stored.choices] };
    }
  }
  const attachments = stale ? current : incoming;
  const pageAttachments: Record<string, QuestionAttachment[]> = {};
  for (const [callId, files] of Object.entries(attachments.pageAttachments ?? {})) {
    if (files.length > 0) pageAttachments[callId] = files.map(file => ({ ...file }));
  }
  return {
    // A stale write may move the slide, but its local counter must not push out
    // the next edit from a view that still holds the accepted content.
    draftRevision: stale ? currentRevision : incomingRevision,
    answers,
    generalNotes: stale ? current.generalNotes : incoming.generalNotes,
    ...(Object.keys(pageAttachments).length === 0 ? {} : { pageAttachments }),
    ...((attachments.roundAttachments ?? []).length === 0 ? {} : { roundAttachments: attachments.roundAttachments!.map(file => ({ ...file })) }),
    ...((attachments.attachmentOrder ?? []).length === 0 ? {} : { attachmentOrder: [...attachments.attachmentOrder!] }),
    active: incoming.active === null ? null : { ...incoming.active },
  };
}

/**
 * Whether two writes describe the same durable content, ignoring the active slide.
 *
 * @param left - one parsed draft.
 * @param right - another parsed draft.
 * @returns true when only navigation differs.
 */
export function sameDraftContent(left: QuestionDraftContent, right: QuestionDraftContent): boolean {
  const content = (draft: QuestionDraftContent): string => JSON.stringify({ ...draft, active: null });
  return content(left) === content(right);
}
