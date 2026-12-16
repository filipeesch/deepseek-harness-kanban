import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Column, Task } from '../shared/types.js';
import { agentConversationId, mainConversationId } from '../domain/conversation-role.js';
import { entryHeldByPlan, entryInstruction, hasUnresolvedEntry } from '../domain/stage-entry.js';
import { AUTO_RUN_DELAY_MS, autoRunEntryForColumn, RUN_FAILURE_FALLBACK, type AutoRunController, type AutoRunEntry, type AutoRunInput } from './auto-run.js';
import { conversationLabel, type SessionTitleSource } from './conversation-label.js';
import { PlayIcon } from './icons.js';

export function useAutoRunEntry(controller: AutoRunController, taskId: string): AutoRunEntry | undefined {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)[taskId];
}

/** Whole seconds remaining at the deadline; recomputed locally so the controller never ticks. */
export function useCountdown(deadline: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      const next = Date.now();
      setNow(next);
      if (next >= deadline) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [deadline]);
  return deadline === null ? 0 : Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function CardInstructionAction({ task, column, controller, onRun }: { task: Task; column: Column; controller: AutoRunController; onRun?: (input: AutoRunInput) => void }) {
  const entry = useAutoRunEntry(controller, task.id);
  const current = autoRunEntryForColumn(entry, column.id);
  // A held entry has nothing to run yet: the plan delivers it on release, so no action is offered.
  const unresolved = hasUnresolvedEntry(task, column.id) && !entryHeldByPlan(task, column.id);
  const instruction = entryInstruction(column);
  const seconds = useCountdown(current?.status === 'counting' ? current.deadline : null);
  if (!unresolved) return null;
  const preparing = current?.status === 'preparing';
  const counting = current?.status === 'counting';
  const sending = current?.status === 'sending';
  const failed = current?.status === 'failed';
  const playable = instruction !== undefined;
  const showButton = preparing || counting || sending || playable;
  if (!showButton) return null;
  // A failed host advance — automatic or declared — is recovered by running the
  // entry it left unresolved, so it never disables the play action; anything else
  // pending still does.
  const pendingTransition = task.pendingTransition;
  const recovering = pendingTransition !== undefined && pendingTransition.origin !== undefined && pendingTransition.status === 'failed';
  const blocked = Boolean(task.operation || (pendingTransition !== undefined && !recovering));
  const mode = preparing ? 'preparing' : counting ? 'counting' : sending ? 'sending' : 'play';
  const label = preparing ? 'Preparing ' + column.name + ' instruction' : counting ? 'Cancel automatic ' + column.name + ' instruction' : sending ? 'Sending ' + column.name + ' instruction' : 'Run ' + column.name + ' instruction';
  const marker = task.instructionPending!;
  const input: AutoRunInput = { taskId: task.id, columnId: column.id, enteredAt: marker.enteredAt, instruction: instruction ?? '' };
  const activate = mode === 'counting'
    ? () => controller.cancel(task.id)
    : mode === 'play' && playable
      ? () => { if (onRun !== undefined) onRun(input); else void controller.runNow(input); }
      : undefined;
  return <div className="kb-card-run" data-auto-run={mode === 'play' && failed ? 'failed' : mode}>
    <button
      type="button"
      className={'kb-button ' + (counting ? 'kb-card-countdown' : 'kb-card-action' + (mode === 'play' ? ' kb-icon-button' : ''))}
      aria-label={label}
      aria-busy={sending || preparing ? true : undefined}
      aria-disabled={sending || preparing ? true : undefined}
      title={preparing ? 'Preparing the first execution for the ' + column.name + ' instruction.' : counting ? 'Cancel the automatic ' + column.name + ' instruction.' : sending ? 'The ' + column.name + ' instruction is being admitted.' : 'Run ' + column.name + ' instruction in the first open conversation'}
      disabled={preparing || (mode === 'play' && blocked)}
      onClick={() => activate?.()}
    >
      {preparing ? '…' : counting ? <>
        <span className="kb-countdown-bar" aria-hidden="true" style={{ width: Math.max(0, Math.min(100, (seconds / (AUTO_RUN_DELAY_MS / 1000)) * 100)) + '%' }} />
        <span className="kb-countdown-label">{seconds}s</span>
        <span className="kb-countdown-cancel" aria-hidden="true">×</span>
      </> : sending ? '…' : <PlayIcon size={15} />}
    </button>
    {preparing && <span className="kb-sr" role="status">Preparing the first execution for the {column.name} instruction.</span>}
    {counting && <span className="kb-sr" role="status">Automatic {column.name} instruction armed.</span>}
  </div>;
}

export function DrawerAutoRunNotice({ task, controller, columns, sessionTitles }: {
  task: Task; controller: AutoRunController; columns: readonly Column[]; sessionTitles?: SessionTitleSource;
}) {
  const entry = useAutoRunEntry(controller, task.id);
  const seconds = useCountdown(entry?.status === 'counting' ? entry.deadline : null);
  if (!entry) return null;
  const column = columns.find(value => value.id === entry.columnId);
  const stage = column?.name ?? entry.columnId;
  // The countdown names the conversation the stage will actually reach: the agent's
  // own conversation when the stage names one, and the main conversation otherwise.
  const stageAgent = column?.agent;
  const targetSession = stageAgent === undefined || stageAgent === 'main'
    ? mainConversationId(task)
    : agentConversationId(task, stageAgent);
  const target = targetSession === undefined ? 'a new conversation' : conversationLabel(task, targetSession, sessionTitles);
  if (entry.status === 'preparing') return <div className="kb-drawer-autorun kb-drawer-autorun-preparing" data-status="preparing">
    <p role="status">Preparing the first execution for the {stage} instruction…</p>
  </div>;
  if (entry.status === 'failed') return <div className="kb-drawer-autorun kb-drawer-autorun-failed" data-status="failed">
    <p role="alert"><strong>{entry.failedAt === 'preparation' ? 'First execution preparation failed' : 'Automatic ' + stage + ' instruction failed'}</strong><span>{entry.error?.message ?? RUN_FAILURE_FALLBACK}</span></p>
  </div>;
  return <div className={'kb-drawer-autorun kb-drawer-autorun-' + entry.status} data-status={entry.status}>
    <p role={entry.status === 'sending' ? 'status' : undefined}>
      {entry.status === 'sending' ? 'Sending the ' + stage + ' instruction to ' + target + '…' : 'Sending the ' + stage + ' instruction to ' + target + ' in ' + seconds + 's.'}
    </p>
    {entry.status === 'counting' && <>
      <button type="button" className="kb-button" aria-label={'Cancel automatic ' + stage + ' instruction'} onClick={() => controller.cancel(task.id)}>Cancel</button>
      <span className="kb-sr" role="status">Automatic {stage} instruction armed.</span>
    </>}
  </div>;
}
