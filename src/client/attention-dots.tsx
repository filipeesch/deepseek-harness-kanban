import React from 'react';
import type { Attention } from '../shared/types.js';

export type AttentionState = Pick<Attention, 'unread' | 'awaitingReply' | 'failed'> & { approval?: boolean; decision?: boolean; running?: boolean };

/** Human-readable states shared by the visible dots and the hidden summaries. */
export function attentionStatusLabels(value: AttentionState): string[] {
  const labels: string[] = [];
  // Execution leads the facts it coexists with, matching the card's own activity order.
  if (value.running === true) labels.push('Agent running');
  if (value.approval === true) labels.push('Awaiting approval');
  if (value.decision === true) labels.push('Decision needed');
  if (value.unread) labels.push('Unread messages');
  if (value.awaitingReply) labels.push('Awaiting reply');
  if (value.failed) labels.push('Agent failure');
  return labels;
}

/**
 * The three coexisting attention dots. Non-decorative uses expose each dot's meaning in
 * its own tooltip and accessible label; decorative uses hide both, so the surrounding
 * control's own tooltip and accessible name carry the combined facts and no mark
 * becomes a separate hover target.
 */
export function AttentionDots({ value, label = 'Attention', decorative = false }: { value: AttentionState; label?: string; decorative?: boolean }) {
  if (value.approval !== true && value.decision !== true && !value.unread && !value.awaitingReply && !value.failed) return null;
  const mark = (text: string): Record<string, string> => decorative ? {} : { role: 'img', 'aria-label': text, title: text };
  return <span className="kb-attention-dots" role={decorative ? undefined : 'group'} aria-label={decorative ? undefined : label} aria-hidden={decorative ? true : undefined}>
    {value.approval === true && <span className="kb-dot kb-orange" {...mark('Awaiting approval')} />}
    {value.decision === true && <span className="kb-dot kb-orange" {...mark('Decision needed')} />}
    {value.unread && <span className="kb-dot kb-blue" {...mark('Unread messages')} />}
    {value.awaitingReply && <span className="kb-dot kb-orange" {...mark('Awaiting reply')} />}
    {value.failed && <span className="kb-dot kb-red" {...mark('Agent failure')} />}
  </span>;
}

/** Hidden text that folds the same states into a surrounding control's accessible name. */
export function AttentionStatusText({ value }: { value: AttentionState }) {
  const labels = attentionStatusLabels(value);
  return labels.length > 0 ? <span className="kb-sr">{labels.join(', ')}</span> : null;
}
