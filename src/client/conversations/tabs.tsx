import React, { useEffect, useState, type ReactNode } from 'react';
import type { Attention } from '../../shared/types.js';
import { EMPTY_ATTENTION } from '../../shared/types.js';
import { AttentionDots, AttentionStatusText, attentionStatusLabels } from '../attention-dots.js';
import { ConversationCloseAction } from '../conversation-actions.js';
import type { SessionTitles } from '../conversation-label.js';

export interface ConversationTabsProps {
  open: readonly string[];
  active?: string | undefined;
  id: string;
  label: (sessionId: string) => string;
  sessionTitles?: SessionTitles | undefined;
  renaming: { sessionId: string; value: string } | null;
  setRenaming: (value: { sessionId: string; value: string } | null) => void;
  chooseConversation: (sessionId: string) => void;
  beginRename: (sessionId: string) => void;
  commitRename: () => Promise<void>;
  onRequestNew: () => void;
  creating: boolean;
  createBlocked: boolean;
  blockedReason?: string | undefined;
  busy: boolean;
  actionPending: boolean;
  conversationAttention: Readonly<Record<string, Attention>>;
  closedMenu: ReactNode;
}

/**
 * Scroll the tab strip the least it can while keeping the chosen tab's start and end
 * reachable. A tab wider than the strip keeps its title start aligned, so keyboard
 * navigation never leaves the chosen tab off screen.
 */
function revealTab(element: HTMLElement): void {
  const scroller = element.closest('.kb-agent-tabs');
  if (!(scroller instanceof HTMLElement)) return;
  const outer = scroller.getBoundingClientRect();
  const inner = element.getBoundingClientRect();
  if (inner.left < outer.left) scroller.scrollLeft += inner.left - outer.left;
  else if (inner.right > outer.right) scroller.scrollLeft += Math.min(inner.right - outer.right, inner.left - outer.left);
}

/**
 * The per-conversation execution mark: a decorative open ring in the running accent,
 * immediately after the tab title and before the attention dots. The surrounding tab
 * carries the fact for assistive technology in its hidden status text and in its own
 * tooltip, so the mark adds no focus target, no separate hover target, and no
 * announcement of its own.
 */
function ConversationExecutionRing({ running }: { running: boolean }) {
  return running ? <span className="kb-tab-execution" aria-hidden="true" /> : null;
}

/** The task's conversation tabs, its closed-conversation menu, and the new-conversation action. */
export function ConversationTabs({ open, active, id, label, sessionTitles, renaming, setRenaming, chooseConversation, beginRename, commitRename, onRequestNew, creating, createBlocked, blockedReason, busy, actionPending, conversationAttention, closedMenu }: ConversationTabsProps) {
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const openKey = open.join('\n');
  // A keyboard choice moves focus to its tab once the strip has committed the selection,
  // so the tab's new weight and marks are the geometry the scroller reveals.
  useEffect(() => {
    if (focusTarget === null) return;
    const element = document.getElementById(id + '-tab-' + focusTarget);
    setFocusTarget(null);
    if (!(element instanceof HTMLElement)) return;
    element.focus();
    revealTab(element);
  }, [focusTarget, id, openKey]);
  return <div className="kb-session-toolbar"><div className="kb-tabs kb-agent-tabs" role="tablist" aria-label="Agent conversations">{open.map((sessionId, index) => {
    if (renaming?.sessionId === sessionId) return <input key={sessionId} className="kb-input kb-tab-input" autoFocus aria-label={'Rename ' + label(sessionId)} value={renaming.value} onChange={event => setRenaming({ sessionId, value: event.target.value })} onBlur={() => void commitRename()} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void commitRename(); } if (event.key === 'Escape') { event.preventDefault(); setRenaming(null); } }} />;
    const attention = conversationAttention[sessionId] ?? EMPTY_ATTENTION;
    // The tab's own tooltip carries the full title and every applicable status fact
    // together, so hovering the label or any decorative mark answers both questions.
    const title = sessionTitles?.title(sessionId) ?? sessionId;
    const facts = attentionStatusLabels(attention);
    const hover = facts.length === 0 ? title : title + ' — ' + facts.join(', ');
    return <div key={sessionId} className="kb-tab-item" data-active={active === sessionId ? 'true' : undefined}>
      <button type="button" className="kb-tab" id={id + '-tab-' + sessionId} role="tab" aria-selected={active === sessionId} aria-controls={id + '-conversation'} tabIndex={active === sessionId ? 0 : -1} title={hover} onClick={() => chooseConversation(sessionId)} onDoubleClick={() => beginRename(sessionId)} onContextMenu={event => { if (!sessionTitles) return; event.preventDefault(); beginRename(sessionId); }} onKeyDown={event => { let next = index; if (event.key === 'ArrowRight') next = (index + 1) % open.length; else if (event.key === 'ArrowLeft') next = (index + open.length - 1) % open.length; else if (event.key === 'Home') next = 0; else if (event.key === 'End') next = open.length - 1; else return; event.preventDefault(); const value = open[next]; if (value) { chooseConversation(value); setFocusTarget(value); } }}>{label(sessionId)}<ConversationExecutionRing running={attention.running} /><AttentionDots value={attention} decorative /><AttentionStatusText value={attention} /></button>
      {active === sessionId && <ConversationCloseAction />}
    </div>;
  })}</div>
    {closedMenu}
    <button type="button" className="kb-button kb-icon-button" aria-label="New conversation" title={blockedReason ?? 'New conversation'} disabled={actionPending || creating || createBlocked || busy} onClick={onRequestNew}><span aria-hidden="true">+</span></button>
  </div>;
}
