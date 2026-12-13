import React, { useRef } from 'react';
import type { Attention, Column, SessionObservation, Task } from '../shared/types.js';
import type { TransitionDestination } from '../domain/transitions.js';
import { WorkingAnnouncement } from './activity.js';
import { AttentionDots } from './attention-dots.js';
import { autoRunEntryForColumn, RUN_FAILURE_FALLBACK, type AutoRunController, type AutoRunInput } from './auto-run.js';
import { CardInstructionAction, useAutoRunEntry } from './auto-run-view.js';
import { AutoModeControl, type AutoModeView } from './auto-mode.js';
import { cardStatusEntries, type CardStatusEntry } from './card-status-entries.js';
import { projectCardDominance } from '../domain/card-presence.js';
import { CardScriptActions, CardScriptParameters } from './scripted-actions.js';
import { useScriptSummary } from './scripted-context.js';
import { ownedScript, scriptActive, scriptAwaitingApproval, scriptCardLabel, scriptLabel } from './scripted-view.js';
import { advanceStageLabel } from './stage-advance.js';
import { AdvanceStageIcon, AlertIcon, ClockIcon, LockIcon } from './icons.js';
import { DecisionCountdown, useDecisionWindowEntry } from './decision-panel.js';
import type { DecisionWindowController } from './decision-window.js';

/** The route the current stage's agent conversation fell back from, if it did. */
function stageAgentFallback(task: Task, column: Column): { agent: string; model: { requested: { provider: string; model: string }; inUse?: { provider: string; model: string } } } | undefined {
  const agent = column.agent;
  if (agent === undefined) return undefined;
  for (const role of Object.values(task.sessionRoles ?? {})) {
    if (role.agent === agent && role.modelFallback !== undefined) return { agent, model: role.modelFallback };
  }
  return undefined;
}

export interface TaskCardProps {
  task: Task;
  column: Column;
  projectName: string;
  attention: Attention;
  selectionMode: boolean;
  selected: boolean;
  autoRun: AutoRunController;
  /** The board's decision window; absent only in isolated card harnesses. */
  decisionWindow?: DecisionWindowController;
  /** The unanswered decision gate this card presents, if any. */
  decision?: { label: string };
  autoMode: AutoModeView;
  autoModePending?: boolean;
  onToggleAutoMode: (taskId: string, enabled: boolean) => void;
  onOpen: (taskId: string) => void;
  onToggleSelect: (taskId: string) => void;
  onBeginDrag: (event: React.PointerEvent<HTMLElement>, taskId: string, columnId: string) => void;
  shouldSuppressClick: () => boolean;
  /** The next workflow stage, when the card may advance the task. */
  next?: TransitionDestination;
  /** Moves the task to the next stage through the board's move pipeline. */
  onMove?: (column: Column) => Promise<unknown> | void;
  /** True while a move from this card is in flight; the board owns it by task id. */
  advancePending?: boolean;
  /** Prepares the first execution before the card's run action sends anything. */
  onRun?: (input: AutoRunInput) => void;
  /** Changes when a transit reached this card, so its arrival pulse replays. */
  arrivalToken?: number;
  /** Clears the arrival pulse once the card presented that exact token. */
  onArrivalEnd?: (taskId: string, token: number) => void;
  /** The resolved Session observation of the card's conversations, when one failed. */
  sessionObservation?: SessionObservation;
  /** The neutral marker of an actually held entry request, when this card carries one. */
  coordinationHold?: string;
}

function CardContext({ taskId, title, projectName, attention, selectionMode, selected, onToggleSelect, onActivate }: {
  taskId: string; title: string; projectName: string; attention: Attention & { approval?: boolean; decision?: boolean }; selectionMode: boolean; selected: boolean;
  onToggleSelect: (taskId: string) => void; onActivate: () => void;
}) {
  return <div className="kb-card-context" onClick={onActivate}>
    {selectionMode && <input type="checkbox" className="kb-card-select" aria-label={'Select ' + title} checked={selected} onClick={event => event.stopPropagation()} onChange={() => onToggleSelect(taskId)} />}
    <span className="kb-card-project" title={projectName}>{projectName}</span>
    <AttentionDots value={attention} label={'Attention for ' + title} />
  </div>;
}

function CardActivity({ attention, label, controls, script, scriptTitle, scriptHeld }: { attention: Attention; label: string; controls: React.ReactNode; script?: string; scriptTitle?: string; scriptHeld?: boolean }) {
  return <div className="kb-card-activity">
    <WorkingAnnouncement running={attention.running} label={label} />
    {script && <span className="kb-script-card-label" role="status" data-held={scriptHeld ? 'true' : undefined} title={scriptTitle ?? script}>{script}</span>}
    <div className="kb-card-actions">{controls}</div>
  </div>;
}

function CardAdvanceAction({ next, disabled, onMove }: { next: TransitionDestination; disabled: boolean; onMove: () => void }) {
  const label = advanceStageLabel(next);
  return <button
    type="button"
    className="kb-button kb-card-action"
    aria-label={label}
    title={label}
    disabled={disabled}
    onPointerDown={event => event.stopPropagation()}
    onClick={onMove}
  ><AdvanceStageIcon size={15} /></button>;
}

function CardStatus({ entries, parameters }: { entries: readonly CardStatusEntry[]; parameters?: React.ReactNode }) {
  if (entries.length === 0 && parameters === undefined) return null;
  return <div className="kb-card-status">
    {parameters}
    {entries.map(entry => <p key={entry.key} className={'kb-card-status-line is-' + entry.tone} role={entry.alert ? 'alert' : undefined}>
      {entry.tone === 'danger' ? <AlertIcon size={12} /> : entry.tone === 'hold' ? <LockIcon size={12} /> : <ClockIcon size={12} />}
      <span>{entry.label}</span>
    </p>)}
  </div>;
}

/** One task card; every board concern arrives through props. */
export function TaskCard({ task, column, projectName, attention, selectionMode, selected, autoRun, autoMode, autoModePending, decisionWindow, decision, onToggleAutoMode, onOpen, onToggleSelect, onBeginDrag, shouldSuppressClick, next, onMove, advancePending = false, onRun, arrivalToken, onArrivalEnd, sessionObservation, coordinationHold }: TaskCardProps) {
  const openButton = useRef<HTMLButtonElement>(null);
  const script = ownedScript(task, useScriptSummary(task.id));
  const activeScript = scriptActive(script);
  const awaitingApproval = scriptAwaitingApproval(script);
  const decisionEntry = useDecisionWindowEntry(decisionWindow, task.id);
  const presenceAttention = { ...attention, approval: awaitingApproval, decision: decision !== undefined };
  const presence = projectCardDominance(presenceAttention);
  const runEntry = useAutoRunEntry(autoRun, task.id);
  const currentRun = autoRunEntryForColumn(runEntry, column.id);
  const runFailure = currentRun?.status === 'failed' ? currentRun.error?.message ?? RUN_FAILURE_FALLBACK : undefined;
  const blocked = Boolean(task.operation || task.pendingTransition);
  function activate() {
    openButton.current?.focus();
    if (shouldSuppressClick()) return;
    if (selectionMode) { onToggleSelect(task.id); return; }
    onOpen(task.id);
  }
  const advance = () => {
    if (next === undefined || onMove === undefined || advancePending || blocked) return;
    void onMove(next.column);
  };
  const controls = selectionMode ? null : <>
    {decisionEntry !== undefined && decisionWindow !== undefined && <DecisionCountdown entry={decisionEntry} onCancel={() => decisionWindow.cancel(task.id)} />}
    <AutoModeControl view={autoMode} pending={autoModePending === true} onToggle={enabled => onToggleAutoMode(task.id, enabled)} />
    <CardScriptActions task={task} column={column} />
    {!script && <CardInstructionAction key={column.id} task={task} column={column} controller={autoRun} {...(onRun === undefined ? {} : { onRun })} />}
    {next !== undefined && !attention.running && <CardAdvanceAction next={next} disabled={blocked || advancePending} onMove={advance} />}
  </>;
  return <article className={'kb-card' + (selected ? ' kb-card-selected' : '')} data-task-id={task.id} data-working={attention.running || activeScript ? 'true' : undefined} data-presence={presence}
    onPointerDown={event => {
      if (selectionMode) return;
      if ((event.target as Element).closest('.kb-card-activity, .kb-card-parameters, .kb-auto-chip, input, select, textarea, a')) return;
      onBeginDrag(event, task.id, task.columnId);
    }}>
    <button ref={openButton} type="button" className="kb-card-open" aria-label={(selectionMode ? 'Select task ' : 'Open task ') + task.title} aria-pressed={selectionMode ? selected : undefined} onClick={activate}>
      <strong>{task.title}</strong>
    </button>
    <CardContext taskId={task.id} title={task.title} projectName={projectName} attention={presenceAttention} selectionMode={selectionMode} selected={selected} onToggleSelect={onToggleSelect} onActivate={activate} />
    <CardActivity attention={attention} label={task.title} controls={controls} script={script && !awaitingApproval ? scriptCardLabel(script) : undefined} {...(script?.hold === undefined || awaitingApproval ? {} : { scriptTitle: scriptLabel(script) })} scriptHeld={script?.hold !== undefined && !awaitingApproval} />
    <CardStatus parameters={script !== undefined && (column.scripted?.params?.length ?? 0) > 0 ? <CardScriptParameters task={task} column={column} selectionMode={selectionMode} /> : undefined} entries={[...cardStatusEntries(task, runFailure, autoMode.status, autoMode.secondaryStatuses, sessionObservation, decision?.label, stageAgentFallback(task, column), coordinationHold), ...(awaitingApproval ? [{ key: 'script-approval', tone: 'pending' as const, label: 'Awaiting approval' }] : []), ...(script?.error ? [{ key: 'script-error', tone: 'danger' as const, label: script.error.message.slice(0, 512), alert: true }] : [])]} />
    {arrivalToken !== undefined && <span key={arrivalToken} className="kb-card-arrival" aria-hidden="true" onAnimationEnd={() => onArrivalEnd?.(task.id, arrivalToken)} />}
  </article>;
}