import React, { useEffect, useRef, useState } from 'react';
import type { BoardState, Task } from '../../shared/types.js';
import { createTaskPageState, usePageField, type CoordinationView, type TaskPageState } from '../page-state.js';
import { SegmentedControl } from '../segmented.js';
import { formatMoment } from '../history/history-view.js';
import {
  buildCoordinationGates,
  buildCoordinationOverview,
  buildCoordinationReleaseHistory,
  coordinationFilterLabel,
  coordinationFocusTarget,
  type CoordinationGateDetail,
  type CoordinationIndexRow,
  type CoordinationMilestoneRow,
  type CoordinationPlanOverview,
  type CoordinationReleaseRow,
} from './coordination-view.js';

/**
 * The two Coordination Plan sections of the task drawer.
 *
 * Both are read-only: planning happens through tools. The overview index never
 * expands a gate paragraph; only the member's Entry gates section does. Scroll and
 * focus restoration belong to the overview panel, so a person returns to the same
 * filter, offset, and row.
 */

/** The empty index one view shows when the projection carries no row for it. */
const NO_ROWS: readonly CoordinationIndexRow[] = [];

const VIEW_OPTIONS = ['held', 'issues', 'all'] as const;

/**
 * Open one card through the native board/drawer path. The board id is passed only
 * when the Hub projection named it, so an unresolved card is never linked.
 */
function openCard(onOpenTask: ((taskId: string, boardId?: string) => void) | undefined, taskId: string, boardId: string | undefined): void {
  if (onOpenTask === undefined) return;
  if (boardId === undefined) onOpenTask(taskId);
  else onOpenTask(taskId, boardId);
}

export interface CoordinationPlanPanelProps {
  /** The planning card whose plan this section presents. */
  task: Task;
  state: BoardState;
  /** The drawer's page state, so the filter survives a close or a task switch. */
  viewState?: TaskPageState;
  /**
   * Opens another card through the native board/drawer path. The board id is the
   * one the Hub projection named, so a member on another board opens there.
   */
  onOpenTask?: (taskId: string, boardId?: string) => void;
  /** The board this panel is read on, so a card's own board is named only when it differs. */
  currentBoardName?: string;
}

export function CoordinationPlanPanel(props: CoordinationPlanPanelProps) {
  return <CoordinationPlanContent key={props.task.id} {...props} />;
}

function CoordinationPlanContent({ task, state, viewState, onOpenTask, currentBoardName }: CoordinationPlanPanelProps) {
  const [localViewState] = useState(createTaskPageState);
  const preferences = viewState ?? localViewState;
  const [filter, setFilter] = usePageField(preferences, 'coordinationView');
  const view: CoordinationView = filter ?? 'held';
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const restored = useRef(false);
  const restoring = useRef(false);
  // A plan spans the whole Hub, so a member card on another board still reads the
  // plan it belongs to; the board projection only carries this board's gates.
  const plans = state.coordination?.plans ?? [];
  const plan = plans.find(value => value.ownerTaskId === task.id)
    ?? plans.find(value => (value.memberIds ?? []).includes(task.id));
  const overview: CoordinationPlanOverview | undefined = plan === undefined ? undefined : buildCoordinationOverview({
    plan,
    gatesByTask: state.coordination?.gatesByTask ?? {},
    tasks: state.tasks,
    columns: state.workflow.columns,
    ...(currentBoardName === undefined ? {} : { currentBoardName }),
  });
  const rows = overview?.rows[view] ?? NO_ROWS;

  /** Record the row and the scroll offset the person leaves from. */
  function recordRow(row: CoordinationIndexRow): void {
    // The restored focus is not a new navigation: recording it would re-arm the row
    // for every later open.
    if (restoring.current) return;
    preferences.coordinationRowKey = row.key;
    const scroller = root.current?.closest('.kb-drawer-panel');
    if (scroller instanceof HTMLElement) preferences.coordinationScrollTop = scroller.scrollTop;
  }

  // A return to this section restores the offset and the row it left, once: a
  // later ordinary open must not steal focus from the drawer's own close button.
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const element = root.current;
    if (element === null) return;
    const scroller = element.closest('.kb-drawer-panel');
    const storedOffset = preferences.coordinationScrollTop;
    if (scroller instanceof HTMLElement && storedOffset !== undefined) scroller.scrollTop = storedOffset;
    const storedKey = preferences.coordinationRowKey;
    if (storedKey === undefined) return;
    delete preferences.coordinationRowKey;
    const target = coordinationFocusTarget(rows, storedKey);
    // The drawer's own mount effect focuses its close button, so the restored
    // focus runs after that effect instead of racing it.
    const timer = window.setTimeout(() => {
      if (target.kind === 'heading') { heading.current?.focus(); return; }
      const row = Array.from(element.querySelectorAll('[data-coordination-row-focus]')).find(candidate => candidate.getAttribute('data-coordination-row-focus') === target.key);
      restoring.current = true;
      if (row instanceof HTMLElement) row.focus();
      else heading.current?.focus();
      restoring.current = false;
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  if (plan === undefined || overview === undefined) {
    return <p className="kb-hint" role="status">No coordination plan includes this card.</p>;
  }

  const options = VIEW_OPTIONS.map(value => ({ value, label: coordinationFilterLabel(value, overview.counts) }));
  const empty = view === 'held'
    ? 'No entry is held by this plan.'
    : view === 'issues' ? 'No issue is reported for this plan.' : 'No member is listed for this plan.';
  return <div className="kb-coordination" ref={root}>
    <div className="kb-coordination-header">
      <h3 className="kb-coordination-title" ref={heading} tabIndex={-1}>Plan overview</h3>
      <span className="kb-coordination-state" data-state={overview.state}>{overview.stateLabel}</span>
    </div>
    <p className="kb-coordination-meta">{[overview.revisionLabel, overview.activeRevisionLabel].filter(value => value !== undefined).join(' · ')}</p>
    <p className="kb-coordination-meta">{overview.summary}</p>
    {overview.slotsLabel !== undefined && <p className="kb-coordination-meta" data-slots={overview.slots?.used + '/' + overview.slots?.limit}>{overview.slotsLabel}</p>}
    <SegmentedControl label="Plan overview cards" options={options} value={view} onChange={next => setFilter(next)} />
    {rows.length === 0
      ? <p className="kb-hint" role="status">{empty}</p>
      : <ul className="kb-coordination-rows" aria-label={coordinationFilterLabel(view, overview.counts)}>
        {rows.map(row => <li key={row.key} className="kb-coordination-row" data-tone={row.tone} data-coordination-row={row.key}>
          {row.taskId === undefined || onOpenTask === undefined
            ? <span className="kb-coordination-row-title">{row.title}</span>
            : <button type="button" className="kb-coordination-row-title is-navigable" data-coordination-row-focus={row.key} onClick={() => { recordRow(row); openCard(onOpenTask, row.taskId!, row.boardId); }} onFocus={() => recordRow(row)}>{row.title}</button>}
          <span className="kb-coordination-row-route">{[row.origin, row.destination].filter(value => value !== undefined).join(' → ')}</span>
          {row.kindLabel !== undefined && row.kind !== undefined && <span className="kb-coordination-row-kind" data-kind={row.kind}>{row.kindLabel}</span>}
          {row.autoStartLabel !== undefined && <span className="kb-coordination-auto-state" data-state={row.autoStartState}>{row.autoStartLabel}</span>}
          {row.boardName !== undefined && <span className="kb-coordination-board">{row.boardName}</span>}
          {row.reason !== undefined && <span className="kb-coordination-row-reason">{row.reason}</span>}
          {row.autoStartReasonLabel !== undefined && <span className="kb-coordination-auto-reason">{row.autoStartReasonLabel}</span>}
        </li>)}
      </ul>}
    {view === 'all' && overview.rows.all.length !== overview.counts.all
      ? <p className="kb-hint">Only members this board can name are listed here.</p>
      : null}
  </div>;
}

export interface EntryGatesPanelProps {
  /** The member card whose gates this section presents. */
  task: Task;
  state: BoardState;
  /** Opens a milestone card through the native board/drawer path, wherever it lives. */
  onOpenTask?: (taskId: string, boardId?: string) => void;
  /** The board this section is read on, so a card's own board is named only when it differs. */
  currentBoardName?: string;
}

export function EntryGatesPanel(props: EntryGatesPanelProps) {
  return <EntryGatesContent key={props.task.id} {...props} />;
}

function EntryGatesContent({ task, state, onOpenTask, currentBoardName }: EntryGatesPanelProps) {
  const gates = buildCoordinationGates({
    taskId: task.id,
    gates: state.coordination?.gatesByTask[task.id],
    tasks: state.tasks,
    columns: state.workflow.columns,
    ...(currentBoardName === undefined ? {} : { currentBoardName }),
  });
  // The card's own history is fed by the board projection, so a release whose gate
  // was removed keeps its frozen paragraph instead of disappearing with the gate.
  const releases = buildCoordinationReleaseHistory({
    releases: state.coordination?.releasesByTask[task.id],
    gates,
  });
  const deferred = task.deferredFirstStart?.status === 'held' ? task.deferredFirstStart : undefined;
  if (gates.length === 0 && deferred === undefined && releases.length === 0) return <p className="kb-hint" role="status">No entry gate guards this card.</p>;
  return <div className="kb-coordination">
    <h3 className="kb-coordination-title">Entry gates</h3>
    {deferred !== undefined && <p className="kb-coordination-meta">Planned creation · the first execution waits for the plan to start.</p>}
    {gates.length === 0 && <p className="kb-hint" role="status">No stage entry of this card is gated.</p>}
    {gates.map(gate => <GateSection key={gate.key} gate={gate} {...(onOpenTask === undefined ? {} : { onOpenTask })} />)}
    <div className="kb-coordination-history">
      <h3 className="kb-coordination-title">Delivery history</h3>
      <ReleaseList rows={releases} empty="No entry has been released for this card." showGate />
    </div>
  </div>;
}

function ReleaseList({ rows, empty, showGate = false }: { rows: readonly CoordinationReleaseRow[]; empty: string; showGate?: boolean }) {
  if (rows.length === 0) return <p className="kb-hint" role="status">{empty}</p>;
  return <ul className="kb-coordination-releases" aria-label="Delivery history">
    {rows.map(release => <li key={release.key} className="kb-coordination-release" data-outcome={release.outcome} data-orphan={release.gateId === undefined ? 'true' : undefined}>
      {showGate && <span className="kb-coordination-release-gate">{release.gateLabel}</span>}
      <span className="kb-coordination-release-revision">{release.revisionLabel}</span>
      <span className="kb-coordination-release-outcome">{release.outcomeLabel}</span>
      {release.originLabel !== undefined && <span className="kb-coordination-release-origin" data-origin={release.origin}>{release.originLabel}</span>}
      <time className="kb-coordination-release-time" dateTime={release.moment}>{formatMoment(release.moment)}</time>
      <p className="kb-coordination-release-paragraph">{release.paragraph}</p>
    </li>)}
  </ul>;
}

function GateSection({ gate, onOpenTask }: { gate: CoordinationGateDetail; onOpenTask?: (taskId: string) => void }) {
  return <section className="kb-coordination-gate" aria-label={gate.title} data-state={gate.state}>
    <div className="kb-coordination-header">
      <h4 className="kb-coordination-gate-title">{gate.title}</h4>
      {gate.boardName !== undefined && <span className="kb-coordination-board">{gate.boardName}</span>}
      <span className="kb-coordination-state" data-state={gate.state}>{gate.stateLabel}</span>
    </div>
    <p className="kb-coordination-meta">{gate.route} · {gate.revisionLabel}</p>
    {gate.autoStartReasonLabel !== undefined && <p className="kb-coordination-row-reason" data-auto-start-reason={gate.autoStartReason}>{gate.autoStartReasonLabel}</p>}
    {gate.holdReason !== undefined && <p className="kb-coordination-row-reason">{gate.holdReason}</p>}
    {gate.issues.length > 0 && <ul className="kb-coordination-issues" aria-label="Gate issues">
      {gate.issues.map((issue, index) => <li key={index}>{issue}</li>)}
    </ul>}
    <ul className="kb-coordination-milestones" aria-label="Milestones">
      {gate.milestones.map(milestone => <li key={milestone.key} className="kb-coordination-milestone" data-state={milestone.state}>
        <MilestoneTitle milestone={milestone} {...(onOpenTask === undefined ? {} : { onOpenTask })} />
        {milestone.boardName !== undefined && <span className="kb-coordination-board">{milestone.boardName}</span>}
        <span className="kb-coordination-milestone-stage">{milestone.stage ?? 'Unknown stage'}</span>
        <span className="kb-coordination-milestone-state">{milestone.stateLabel}</span>
      </li>)}
    </ul>
    <div className="kb-coordination-context">
      <p className="kb-coordination-context-label">Entry context</p>
      <p className="kb-coordination-paragraph">{gate.paragraph}</p>
    </div>
    {gate.authoredParagraph !== undefined && <div className="kb-coordination-context is-pending">
      <p className="kb-coordination-context-label">{gate.authoredRevision === undefined ? 'Pending revision' : 'Pending revision ' + gate.authoredRevision}</p>
      <p className="kb-coordination-paragraph">{gate.authoredParagraph}</p>
    </div>}
    {gate.pendingRemoval === true && <p className="kb-coordination-pending" role="status">
      {gate.authoredRevision === undefined ? 'The pending revision removes this gate.' : 'Pending revision ' + gate.authoredRevision + ' removes this gate.'}
    </p>}
    <div className="kb-coordination-history">
      <p className="kb-coordination-context-label">Deliveries for this gate</p>
      <ReleaseList rows={gate.releases} empty="No entry has been released for this rule." />
    </div>
  </section>;
}

function MilestoneTitle({ milestone, onOpenTask }: { milestone: CoordinationMilestoneRow; onOpenTask?: (taskId: string, boardId?: string) => void }) {
  if (milestone.taskId === undefined || onOpenTask === undefined) return <span className="kb-coordination-milestone-title">{milestone.title}</span>;
  return <button type="button" className="kb-coordination-milestone-title is-navigable" onClick={() => openCard(onOpenTask, milestone.taskId!, milestone.boardId)}>{milestone.title}</button>;
}
