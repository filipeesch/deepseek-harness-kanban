import React, { memo } from 'react';
import type { Attention, Column, SessionObservation, Task, Workflow } from '../shared/types.js';
import { TaskCard } from './task-card.js';
import { autoModeView } from './auto-mode.js';
import { advanceDestination } from '../domain/transitions.js';
import { useScriptSummary } from './scripted-context.js';
import { ownedScript } from './scripted-view.js';
import type { AutoRunController, AutoRunInput } from './auto-run.js';
import type { DecisionWindowController } from './decision-window.js';
import { decisionGate, decisionLabel } from './decision-view.js';

export interface BoardCardProps {
  task: Task;
  column: Column;
  projectName: string;
  attention: Attention;
  workflow: Workflow;
  selectionMode: boolean;
  selected: boolean;
  autoRun: AutoRunController;
  decisionWindow?: DecisionWindowController;
  autoModePending: boolean;
  onToggleAutoMode: (taskId: string, enabled: boolean) => void;
  onOpen: (taskId: string) => void;
  onToggleSelect: (taskId: string) => void;
  onBeginDrag: (event: React.PointerEvent<HTMLElement>, taskId: string, columnId: string) => void;
  shouldSuppressClick: () => boolean;
  onMoveTask?: (task: Task, column: Column) => Promise<unknown> | void;
  advancePending?: boolean;
  onRun?: (input: AutoRunInput) => void;
  /** Restarts the card's arrival pulse; present once the card has arrived in a stage. */
  arrivalToken?: number;
  /** Clears the arrival pulse once the card presented that exact token. */
  onArrivalEnd?: (taskId: string, token: number) => void;
  /** The resolved Session observation of the card's conversations, when one failed. */
  sessionObservation?: SessionObservation;
  /** The neutral marker of an actually held entry request, when this card carries one. */
  coordinationHold?: string;
}

/**
 * One memoized board card. Every prop is either a stable reference or a scalar, so an
 * attention-only publication that leaves this task unchanged does not re-render it.
 * The auto-mode view and the next stage are derived here instead of being passed as
 * fresh objects.
 */
export const BoardCard = memo(function BoardCard({
  task, column, projectName, attention, workflow, selectionMode, selected, autoRun, decisionWindow, autoModePending,
  onToggleAutoMode, onOpen, onToggleSelect, onBeginDrag, shouldSuppressClick, onMoveTask, advancePending = false, onRun,
  arrivalToken, onArrivalEnd, sessionObservation, coordinationHold,
}: BoardCardProps) {
  const scriptOwned = ownedScript(task, useScriptSummary(task.id)) !== undefined;
  const gate = decisionGate(task, workflow.columns);
  return <TaskCard
    task={task}
    column={column}
    projectName={projectName}
    attention={attention}
    autoMode={autoModeView(task, workflow, attention.pending, scriptOwned)}
    selectionMode={selectionMode}
    selected={selected}
    autoRun={autoRun}
    {...(decisionWindow === undefined ? {} : { decisionWindow })}
    {...(gate === undefined ? {} : { decision: { label: decisionLabel(gate.decision!.options.length) } })}
    autoModePending={autoModePending}
    onToggleAutoMode={onToggleAutoMode}
    onOpen={onOpen}
    onToggleSelect={onToggleSelect}
    onBeginDrag={onBeginDrag}
    shouldSuppressClick={shouldSuppressClick}
    next={advanceDestination(workflow, task.columnId)}
    {...(onMoveTask === undefined ? {} : { onMove: (column: Column) => onMoveTask(task, column) })}
    advancePending={advancePending}
    {...(onRun === undefined ? {} : { onRun })}
    {...(arrivalToken === undefined ? {} : { arrivalToken })}
    {...(onArrivalEnd === undefined ? {} : { onArrivalEnd })}
    {...(sessionObservation === undefined ? {} : { sessionObservation })}
    {...(coordinationHold === undefined ? {} : { coordinationHold })}
  />;
});