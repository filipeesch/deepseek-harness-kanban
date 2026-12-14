// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { BoardState, Task } from '../../src/shared/types.js';
import type { CoordinationBoardGateView, CoordinationBoardPlanView, CoordinationReleaseView } from '../../src/shared/coordination.js';
import { createTaskPageState } from '../../src/client/page-state.js';
import { buildCoordinationGates, buildCoordinationOverview, coordinationHoldLabel } from '../../src/client/coordination/coordination-view.js';
import { CoordinationPlanPanel, EntryGatesPanel } from '../../src/client/coordination/coordination-panels.js';

afterEach(cleanup);
const COLUMNS = [{ id: 'explore', name: 'Explore' }, { id: 'apply', name: 'Apply' }];
const TASKS = [
  { id: 'owner', title: 'Plan owner', columnId: 'explore' },
  { id: 'member', title: 'Member card', columnId: 'explore' },
] as unknown as Task[];

function release(overrides: Partial<CoordinationReleaseView> = {}): CoordinationReleaseView {
  return { id: 'release', planRevision: 2, paragraph: 'Frozen paragraph.', outcome: 'confirmed', at: '2026-11-20T09:00:00.000Z', ...overrides };
}
function gate(overrides: Partial<CoordinationBoardGateView> = {}): CoordinationBoardGateView {
  return { planId: 'plan', gateId: 'gate', planState: 'active', planRevision: 3, destinationStageId: 'apply', destinationStageName: 'Apply', held: false, milestones: [], issues: [], paragraph: 'Context delivered on release.', releases: [], ...overrides };
}
const PLAN: CoordinationBoardPlanView = {
  id: 'plan', ownerTaskId: 'owner', ownerTitle: 'Plan owner', state: 'active', revision: 3, activeRevision: 3,
  members: 1, held: 0, issues: 0, holds: [], findings: [], slots: { used: 2, limit: 6 },
};

function boardState(gates: Record<string, CoordinationBoardGateView[]>, plan: CoordinationBoardPlanView = PLAN): BoardState {
  return {
    schemaVersion: 2, revision: 1, workflowYaml: '',
    workflow: { name: 'Delivery', initialColumnId: 'explore', columns: COLUMNS.map(column => ({ id: column.id, name: column.name })), groups: [] },
    projects: [], tasks: TASKS, notes: [], coordination: { plans: [plan], gatesByTask: gates, releasesByTask: {} }, settings: {},
  };
}

describe('automatic-start states in the drawers', () => {
  it('reads ready-waiting with its skip reason and the slot count', () => {
    const details = buildCoordinationGates({
      taskId: 'member',
      tasks: TASKS,
      columns: COLUMNS,
      gates: [gate({ autoStart: true, autoStartState: 'ready-waiting', autoStartReason: 'no-slot' })],
    });
    expect(details[0]).toMatchObject({
      state: 'ready-waiting',
      stateLabel: 'Ready, waiting for a slot',
      autoStartState: 'ready-waiting',
      autoStartReason: 'no-slot',
      autoStartReasonLabel: 'No in-progress slot is free.',
    });
    render(<EntryGatesPanel task={TASKS[1]!} state={boardState({ member: [gate({ autoStart: true, autoStartState: 'ready-waiting', autoStartReason: 'no-slot' })] })} />);
    expect(screen.getByText('Ready, waiting for a slot')).toBeTruthy();
    expect(screen.getByText('No in-progress slot is free.')).toBeTruthy();
  });

  it('shows a generic host-admission reason for a ready gate without a skip reason', () => {
    const details = buildCoordinationGates({
      taskId: 'member', tasks: TASKS, columns: COLUMNS,
      gates: [gate({ autoStart: true, autoStartState: 'ready-waiting' })],
    });
    expect(details[0]).toMatchObject({
      state: 'ready-waiting',
      stateLabel: 'Ready, waiting for a slot',
      autoStartState: 'ready-waiting',
      autoStartReasonLabel: 'Waiting for the host to admit the start.',
    });
  });

  it('reads auto-started for a release that began with an automatic start', () => {
    const started = gate({ autoStart: true, autoStartState: 'auto-started', releases: [release({ origin: 'auto-start' })] });
    const details = buildCoordinationGates({ taskId: 'member', tasks: TASKS, columns: COLUMNS, gates: [started] });
    expect(details[0]).toMatchObject({ state: 'auto-started', stateLabel: 'Started automatically' });
    expect(details[0]!.releases[0]).toMatchObject({ origin: 'auto-start', originLabel: 'Started automatically' });
    render(<EntryGatesPanel task={TASKS[1]!} state={boardState({ member: [started] })} />);
    expect(screen.getAllByText('Started automatically').length).toBeGreaterThan(0);
  });

  it('shows the plan slots and the member automatic-start state in the planner overview', () => {
    const overview = buildCoordinationOverview({
      plan: PLAN,
      gatesByTask: { member: [gate({ autoStart: true, autoStartState: 'ready-waiting', autoStartReason: 'busy' })] },
      tasks: TASKS,
      columns: COLUMNS,
    });
    expect(overview.slots).toEqual({ used: 2, limit: 6 });
    expect(overview.slotsLabel).toBe('2 of 6 slots in progress');
    expect(overview.rows.all.find(row => row.taskId === 'member')).toMatchObject({
      autoStartState: 'ready-waiting',
      autoStartLabel: 'Ready, waiting for a slot',
      autoStartReasonLabel: 'The card is busy or paused.',
    });
    render(<CoordinationPlanPanel task={TASKS[0]!} state={boardState({ member: [gate({ autoStart: true, autoStartState: 'ready-waiting', autoStartReason: 'busy' })] })} viewState={createTaskPageState()} />);
    expect(screen.getByText('2 of 6 slots in progress')).toBeTruthy();
  });

  it('keeps automatic states out of the workflow hold marker', () => {
    const task = { ...TASKS[1]!, pendingTransition: undefined, deferredFirstStart: undefined } as Task;
    expect(coordinationHoldLabel({ task, coordination: undefined })).toBeUndefined();
  });

  it('never claims a hold on a draft gate', () => {
    const [draft] = buildCoordinationGates({
      taskId: 'member', tasks: TASKS, columns: COLUMNS,
      gates: [gate({ planState: 'draft', held: true, autoStart: true })],
    });
    expect(draft).toMatchObject({ state: 'draft', stateLabel: 'Draft' });
  });
});
