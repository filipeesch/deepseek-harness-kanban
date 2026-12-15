// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { BoardState, Task } from '../../src/shared/types.js';
import type { CoordinationBoardGateView, CoordinationBoardPlanView, CoordinationReleaseView } from '../../src/shared/coordination.js';
import type { TaskPageState } from '../../src/client/page-state.js';
import { createTaskPageState } from '../../src/client/page-state.js';
import { CoordinationPlanPanel, EntryGatesPanel } from '../../src/client/coordination/coordination-panels.js';

afterEach(cleanup);

const COLUMNS = [{ id: 'explore', name: 'Explore' }, { id: 'propose', name: 'Propose' }, { id: 'apply', name: 'Apply' }];
const TASKS = [
  { id: 'coord-a', title: 'Define filter contract', columnId: 'propose' },
  { id: 'coord-b', title: 'Implement saved filters', columnId: 'explore' },
  { id: 'coord-invalid', title: 'Remove the legacy filter fallback', columnId: 'propose' },
  { id: 'coord-unconfirmed', title: 'Verify analytics reconciliation', columnId: 'apply' },
  { id: 'coord-owner', title: 'Plan the release', columnId: 'explore' },
] as unknown as Task[];

function release(overrides: Partial<CoordinationReleaseView> = {}): CoordinationReleaseView {
  return { id: 'release', planRevision: 2, paragraph: 'Frozen paragraph.', outcome: 'confirmed', at: '2026-11-20T09:00:00.000Z', ...overrides };
}

function gate(overrides: Partial<CoordinationBoardGateView> = {}): CoordinationBoardGateView {
  return { planId: 'plan', gateId: 'gate', planState: 'active', planRevision: 3, destinationStageId: 'apply', destinationStageName: 'Apply', held: false, milestones: [], issues: [], paragraph: 'Context delivered on release.', releases: [], ...overrides };
}

const PLAN: CoordinationBoardPlanView = {
  id: 'plan', ownerTaskId: 'coord-owner', ownerTitle: 'Plan the release', state: 'active', revision: 3, activeRevision: 3, members: 3, held: 2, issues: 1,
  holds: [
    { kind: 'entry', planId: 'plan', gateId: 'gate-b', taskId: 'coord-b', taskTitle: 'Implement saved filters', destinationStageId: 'propose', destinationStageName: 'Propose', reason: 'Waiting for Define filter contract.' },
    { kind: 'entry', planId: 'plan', gateId: 'gate-invalid', taskId: 'coord-invalid', taskTitle: 'Remove the legacy filter fallback', destinationStageId: 'apply', destinationStageName: 'Apply', reason: 'Milestone card coord-gone no longer exists.' },
  ],
  findings: [{ code: 'missing-task', message: 'Milestone card coord-gone no longer exists.', gateId: 'gate-invalid' }],
};

const GATES_BY_TASK: Record<string, CoordinationBoardGateView[]> = {
  'coord-b': [
    gate({ gateId: 'gate-b', destinationStageId: 'propose', destinationStageName: 'Propose', held: true, milestones: [{ taskId: 'coord-a', title: 'Define filter contract', stageName: 'Propose', reached: false, invalid: false }], releases: [release({ id: 'release-pending', planRevision: 2, outcome: 'pending' })] }),
    gate({ gateId: 'gate-b-apply', destinationStageId: 'apply', destinationStageName: 'Apply', paragraph: 'Check the saved-filter implementation against the final contract from card A before merging.' }),
  ],
  'coord-invalid': [gate({ gateId: 'gate-invalid', held: true, milestones: [{ taskId: 'coord-gone', stageName: 'Apply', reached: false, invalid: true }], issues: ['Milestone card coord-gone no longer exists.'] })],
  'coord-unconfirmed': [gate({ gateId: 'gate-unconfirmed', milestones: [{ taskId: 'coord-a', title: 'Define filter contract', stageName: 'Apply', reached: true, invalid: false }], releases: [release({ id: 'release-unconfirmed', outcome: 'unconfirmed' })] })],
};

function boardState(coordination: BoardState['coordination'] = { plans: [PLAN], gatesByTask: GATES_BY_TASK, releasesByTask: {} }): BoardState {
  return {
    schemaVersion: 2, revision: 1, workflowYaml: '',
    workflow: { name: 'Delivery', initialColumnId: 'explore', columns: COLUMNS.map(column => ({ id: column.id, name: column.name })), groups: [] },
    projects: [], tasks: TASKS, notes: [], coordination, settings: {},
  };
}

function ownerTask(): Task { return TASKS.find(task => task.id === 'coord-owner')!; }
function memberTask(): Task { return TASKS.find(task => task.id === 'coord-b')!; }

function viewState(filter?: TaskPageState['coordinationView']): TaskPageState {
  const page = createTaskPageState();
  if (filter !== undefined) page.coordinationView = filter;
  return page;
}

describe('the Coordination plan section', () => {
  it('opens on the Held index with the plan revision and its compact counts', () => {
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState()} viewState={viewState()} />);
    expect(screen.getByRole('heading', { name: 'Plan overview' })).toBeTruthy();
    expect(screen.getByText('Active')).toBeTruthy();
    expect(screen.getByText('Revision 3')).toBeTruthy();
    expect(screen.getByText('3 members · 2 held · 2 issues · 0 woken · 0 waiting · 0 finished')).toBeTruthy();
    const filters = screen.getAllByRole('radio');
    expect(filters.map(filter => filter.textContent)).toEqual(['Held · 2', 'Issues · 2', 'All cards · 3']);
    expect(filters[0]!.getAttribute('aria-checked')).toBe('true');
    // Only actual holds are listed here.
    const rows = screen.getByRole('list', { name: 'Held · 2' }).querySelectorAll('li');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Implement saved filters');
    expect(rows[0]!.textContent).toContain('Explore → Propose');
    expect(rows[0]!.textContent).toContain('Waiting for Define filter contract.');
    expect(screen.queryByText(/Context delivered on release/)).toBeNull();
    expect(document.querySelector('.kb-coordination-paragraph')).toBeNull();
  });

  it('offers no write control and no paragraph in the index', () => {
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState()} viewState={viewState()} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Plan overview cards' })).toBeTruthy();
  });

  it('shows the overlapping invalid hold in Held and Issues while the unconfirmed delivery stays out of Held', async () => {
    const user = userEvent.setup();
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState()} viewState={viewState()} />);
    await user.click(screen.getByRole('radio', { name: 'Issues · 2' }));
    const issues = screen.getByRole('list', { name: 'Issues · 2' });
    expect(within(issues).getByText(/Milestone card coord-gone no longer exists/)).toBeTruthy();
    expect(within(issues).getByText('Delivery unconfirmed for revision 2.')).toBeTruthy();
    expect(within(issues).queryByText(/Define filter contract/)).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Held · 2' }));
    expect(screen.getByRole('list', { name: 'Held · 2' }).textContent).toContain('Remove the legacy filter fallback');
    await user.click(screen.getByRole('radio', { name: 'All cards · 3' }));
    expect(screen.getByRole('list', { name: 'All cards · 3' }).querySelectorAll('li')).toHaveLength(3);
  });

  it('says when the index cannot name every member the plan counts', async () => {
    const user = userEvent.setup();
    const plan = { ...PLAN, members: 4 };
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState({ plans: [plan], gatesByTask: GATES_BY_TASK, releasesByTask: {} })} viewState={viewState()} />);
    await user.click(screen.getByRole('radio', { name: 'All cards · 4' }));
    expect(screen.getByText('Only members this board can name are listed here.')).toBeTruthy();
  });

  it('keeps the chosen filter in the drawer page state', async () => {
    const user = userEvent.setup();
    const page = viewState();
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState()} viewState={page} />);
    await user.click(screen.getByRole('radio', { name: 'All cards · 3' }));
    expect(page.coordinationView).toBe('all');
  });

  it('navigates to a held card through the row title', async () => {
    const user = userEvent.setup();
    const onOpenTask = vi.fn();
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState()} viewState={viewState()} onOpenTask={onOpenTask} />);
    await user.click(screen.getByRole('button', { name: 'Implement saved filters' }));
    expect(onOpenTask).toHaveBeenCalledWith('coord-b');
    // The row that navigation leaves from is remembered for the return.
  });

  it('restores the stored row focus once, on the return to the overview', async () => {
    const page = viewState();
    page.coordinationRowKey = 'held:gate-b';
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState()} viewState={page} onOpenTask={() => {}} />);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-coordination-row-focus')).toBe('held:gate-b');
    expect(page.coordinationRowKey).toBeUndefined();
  });

  it('labels the kind of every held row', () => {
    const mixed = {
      ...PLAN,
      held: 3,
      holds: [
        PLAN.holds[0]!,
        { kind: 'scripted' as const, planId: 'plan', gateId: 'gate-c', taskId: 'coord-c', taskTitle: 'Refresh migration docs', destinationStageId: 'apply', destinationStageName: 'Apply', reason: 'Waiting for Define filter contract.' },
        { kind: 'first-start' as const, planId: 'plan', taskId: 'coord-deferred', taskTitle: 'Backfill preference metadata', destinationStageId: 'explore', destinationStageName: 'Explore', reason: 'Waiting for its entry gate.' },
      ],
    };
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState({ plans: [mixed], gatesByTask: GATES_BY_TASK, releasesByTask: {} })} viewState={viewState()} />);
    const rows = screen.getByRole('list', { name: 'Held · 3' }).querySelectorAll('li');
    expect(rows).toHaveLength(3);
    expect(Array.from(rows).map(row => row.querySelector('.kb-coordination-row-kind')?.textContent))
      .toEqual(['Waiting to start', 'Entry gate', 'Scripted result']);
    expect(Array.from(rows).map(row => row.querySelector('.kb-coordination-row-route')?.textContent))
      .toEqual(['Explore', 'Explore → Propose', 'Apply']);
  });

  it('states that no plan includes the card instead of presenting an empty index', () => {
    render(<CoordinationPlanPanel task={memberTask()} state={boardState()} viewState={viewState()} />);
    expect(screen.getByRole('status').textContent).toBe('No coordination plan includes this card.');
  });

  it('keeps the plan overview on a member card and names a cross-board hold', () => {
    const crossBoard = {
      ...PLAN,
      members: 2,
      memberIds: ['coord-b', 'coord-remote'],
      held: 2,
      holds: [
        { kind: 'entry' as const, planId: 'plan', gateId: 'gate-b', taskId: 'coord-b', taskTitle: 'Implement saved filters', boardName: 'Delivery board', destinationStageId: 'propose', destinationStageName: 'Propose', reason: 'Waiting for Define filter contract.' },
        { kind: 'first-start' as const, planId: 'plan', taskId: 'coord-remote', taskTitle: 'Remote planned card', boardName: 'Planning board', destinationStageId: 'explore', destinationStageName: 'Explore', reason: 'Waiting for the plan to start.' },
      ],
    };
    render(<CoordinationPlanPanel task={memberTask()} state={boardState({ plans: [crossBoard], gatesByTask: GATES_BY_TASK, releasesByTask: {} })} viewState={viewState()} currentBoardName="Delivery board" />);
    // The member card on this board still reads the plan it belongs to.
    expect(screen.getByRole('heading', { name: 'Plan overview' })).toBeTruthy();
    const rows = screen.getByRole('list', { name: 'Held · 2' }).querySelectorAll('li');
    expect(rows).toHaveLength(2);
    expect(Array.from(rows).map(row => row.querySelector('.kb-coordination-board')?.textContent ?? null))
      .toEqual([null, 'Planning board']);
    // A cross-board card has no local navigation.
    expect(screen.queryByRole('button', { name: 'Remote planned card' })).toBeNull();
  });

  it('lists and opens a member on another board, and states an unresolved member unlinked', async () => {
    const user = userEvent.setup();
    const onOpenTask = vi.fn();
    const crossBoard = {
      ...PLAN,
      members: 3,
      memberIds: ['coord-b', 'coord-remote', 'coord-foreign'],
      memberViews: [
        { taskId: 'coord-b', title: 'Implement saved filters', boardId: 'board', boardName: 'Harness board', projectId: 'p', stageId: 'explore', stageName: 'Explore', gated: true, held: true },
        { taskId: 'coord-remote', title: 'Deliver the remote checklist', boardId: 'delivery-board', boardName: 'Delivery board', projectId: 'p2', stageId: 'explore', stageName: 'Intake', gated: false, held: false },
        { taskId: 'coord-foreign' },
      ],
      holds: [],
      held: 0,
      issues: 0,
      findings: [],
    };
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState({ plans: [crossBoard], gatesByTask: {}, releasesByTask: {} })} viewState={viewState('all')} onOpenTask={onOpenTask} currentBoardName="Harness board" />);
    const rows = screen.getByRole('list', { name: 'All cards · 3' }).querySelectorAll('li');
    expect(rows).toHaveLength(3);
    // The remote row states its board and its own stage, and opens that board's card.
    const remote = screen.getByRole('button', { name: 'Deliver the remote checklist' });
    expect(remote.closest('li')?.textContent).toContain('Delivery board');
    expect(remote.closest('li')?.textContent).toContain('Intake');
    await user.click(remote);
    expect(onOpenTask).toHaveBeenCalledWith('coord-remote', 'delivery-board');
    // A member the Hub cannot resolve is stated as a row but never linked.
    expect(screen.queryByRole('button', { name: 'Untitled card' })).toBeNull();
    expect(screen.getByText('Untitled card')).toBeTruthy();
  });

  it('states an empty filter instead of presenting an empty list', () => {
    const draft = { ...PLAN, state: 'draft' as const, activeRevision: undefined, holds: [], held: 0, findings: [] };
    render(<CoordinationPlanPanel task={ownerTask()} state={boardState({ plans: [draft], gatesByTask: {}, releasesByTask: {} })} viewState={viewState()} />);
    expect(screen.getByRole('status').textContent).toBe('No entry is held by this plan.');
    expect(screen.getByText(/No active revision yet/)).toBeTruthy();
  });
});

describe('the Entry gates section', () => {
  it('shows one section per destination with the full paragraph and the delivery history', () => {
    render(<EntryGatesPanel task={memberTask()} state={boardState()} />);
    expect(screen.getByRole('heading', { name: 'Entry gates' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Enter Propose' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Enter Apply' })).toBeTruthy();
    expect(screen.getByText('Held now')).toBeTruthy();
    expect(screen.getByText('Future rule')).toBeTruthy();
    // The whole authored paragraph, not a truncated summary.
    expect(screen.getByText('Check the saved-filter implementation against the final contract from card A before merging.')).toBeTruthy();
    const heldGate = screen.getByRole('region', { name: 'Enter Propose' });
    expect(within(heldGate).getByText('Entry context')).toBeTruthy();
    expect(within(heldGate).getByText('Delivery pending')).toBeTruthy();
    expect(within(heldGate).getByText('Revision 2')).toBeTruthy();
  });

  it('navigates from a milestone to its card and keeps the invalid reference unlinked', async () => {
    const user = userEvent.setup();
    const onOpenTask = vi.fn();
    render(<EntryGatesPanel task={memberTask()} state={boardState()} onOpenTask={onOpenTask} />);
    await user.click(screen.getByRole('button', { name: 'Define filter contract' }));
    expect(onOpenTask).toHaveBeenCalledWith('coord-a');
    // A milestone whose card no longer exists is stated as unavailable, with no link.
    expect(screen.queryByRole('button', { name: 'coord-gone' })).toBeNull();
  });

  it('keeps release outcomes visually and textually distinct', () => {
    const state = boardState({
      plans: [PLAN],
      gatesByTask: { 'coord-unconfirmed': GATES_BY_TASK['coord-unconfirmed']! },
      releasesByTask: {},
    });
    render(<EntryGatesPanel task={TASKS.find(task => task.id === 'coord-unconfirmed')!} state={state} />);
    expect(screen.getByText('Released · delivery unconfirmed')).toBeTruthy();
    expect(screen.getByText('Delivery unconfirmed')).toBeTruthy();
  });

  it('keeps the effective paragraph, shows the pending revision, and states a pending removal', () => {
    const pending = {
      'coord-b': [
        gate({ gateId: 'gate-b-apply', destinationStageName: 'Apply', planState: 'stopped', planRevision: 3, authoredRevision: 4, authoredParagraph: 'Check the revised saved-filter contract before merging.', paragraph: 'Check the saved-filter implementation against the final contract.' }),
        gate({ gateId: 'gate-b-propose', destinationStageId: 'propose', destinationStageName: 'Propose', planState: 'stopped', planRevision: 3, authoredRevision: 4, pendingRemoval: true, paragraph: 'Read the filter contract before implementing.' }),
      ],
    };
    const state = boardState({ plans: [{ ...PLAN, state: 'stopped', revision: 4, activeRevision: 3 }], gatesByTask: pending, releasesByTask: {} });
    render(<EntryGatesPanel task={memberTask()} state={state} />);
    // The effective paragraph stays readable beside the pending authored one.
    expect(screen.getByText('Check the saved-filter implementation against the final contract.')).toBeTruthy();
    expect(screen.getByText('Check the revised saved-filter contract before merging.')).toBeTruthy();
    expect(screen.getByText('Pending revision 4')).toBeTruthy();
    expect(screen.getByText('Pending revision 4 removes this gate.')).toBeTruthy();
  });

  it('renders the frozen paragraph of every release and keeps a removed gate in the card history', () => {
    const releasesByTask = {
      'coord-b': [
        release({ id: 'release-orphan', planRevision: 1, paragraph: 'Frozen before the gate was removed.' }),
        release({ id: 'release-pending', planRevision: 2, outcome: 'pending', paragraph: 'Frozen saved-filter context.' }),
      ],
    };
    render(<EntryGatesPanel task={memberTask()} state={boardState({ plans: [PLAN], gatesByTask: GATES_BY_TASK, releasesByTask })} />);
    expect(screen.getByText('Frozen before the gate was removed.')).toBeTruthy();
    expect(screen.getByText('Frozen saved-filter context.')).toBeTruthy();
    expect(screen.getByText('Removed gate')).toBeTruthy();
    expect(screen.getByText('Gate for Propose')).toBeTruthy();
    const orphan = document.querySelector('.kb-coordination-release[data-orphan="true"]');
    expect(orphan?.textContent).toContain('Revision 1');
  });

  it('states a neutral empty state and the planned first execution', () => {
    const deferred: Task = { ...memberTask(), id: 'coord-deferred', deferredFirstStart: { planId: 'plan', mode: 'agent', columnId: 'explore', enteredAt: 1, instruction: 'Backfill.', deliveryId: 'delivery', status: 'held', at: '2026-11-20T09:00:00.000Z' } };
    const state = boardState({ plans: [PLAN], gatesByTask: {}, releasesByTask: {} });
    state.tasks = [...TASKS, deferred];
    render(<EntryGatesPanel task={deferred} state={state} />);
    expect(screen.getByText(/first execution waits for the plan to start/)).toBeTruthy();
    expect(screen.getAllByRole('status').map(node => node.textContent)).toContain('No stage entry of this card is gated.');
  });

  it('opens a milestone on another board through the board the Hub names and leaves a dangling one unlinked', async () => {
    const user = userEvent.setup();
    const onOpenTask = vi.fn();
    const state = boardState({
      plans: [PLAN],
      gatesByTask: {
        'coord-b': [gate({ gateId: 'gate-cross', destinationStageId: 'propose', destinationStageName: 'Propose', milestones: [
          { taskId: 'coord-remote-deliver', title: 'Ship the delivery checklist', boardId: 'delivery-board', boardName: 'Delivery board', projectId: 'p2', stageId: 'apply', stageName: 'Ship', reached: false, reachable: true, invalid: false },
          { taskId: 'coord-gone-delivery', boardName: 'Delivery board', stageName: 'Ship', reached: false, reachable: false, invalid: true },
        ] })],
      },
      releasesByTask: {},
    });
    render(<EntryGatesPanel task={memberTask()} state={state} onOpenTask={onOpenTask} currentBoardName="Harness board" />);
    // The remote board and its own stage name are stated on the milestone rows.
    const milestones = screen.getByRole('list', { name: 'Milestones' });
    expect(within(milestones).getAllByText('Delivery board')).toHaveLength(2);
    expect(within(milestones).getAllByText('Ship')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Ship the delivery checklist' }));
    expect(onOpenTask).toHaveBeenCalledWith('coord-remote-deliver', 'delivery-board');
    // A milestone the Hub cannot resolve offers no navigation at all.
    expect(screen.queryByRole('button', { name: 'coord-gone-delivery' })).toBeNull();
    expect(screen.getByText('Unavailable')).toBeTruthy();
  });

  it('offers no write control beyond milestone navigation', () => {
    render(<EntryGatesPanel task={memberTask()} state={boardState()} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    const withNavigation = render(<EntryGatesPanel task={memberTask()} state={boardState()} onOpenTask={() => {}} />);
    expect(withNavigation.container.querySelectorAll('button').length).toBeGreaterThan(0);
    expect(withNavigation.container.querySelectorAll('[aria-label="Add gate"], [aria-label="Edit gate"]').length).toBe(0);
  });
});
