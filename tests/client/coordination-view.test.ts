import { describe, expect, it } from 'vitest';
import type { Task } from '../../src/shared/types.js';
import type { CoordinationBoardGateView, CoordinationBoardPlanView, CoordinationReleaseView } from '../../src/shared/coordination.js';
import {
  buildCoordinationGates,
  buildCoordinationOverview,
  buildCoordinationReleaseHistory,
  coordinationFilterLabel,
  coordinationFocusTarget,
  coordinationHoldKindLabel,
  coordinationHoldLabel,
  coordinationHoldMarkers,
  releaseOutcomeLabel,
} from '../../src/client/coordination/coordination-view.js';

const COLUMNS = [{ id: 'explore', name: 'Explore' }, { id: 'propose', name: 'Propose' }, { id: 'apply', name: 'Apply' }];
const TASKS = [
  { id: 'coord-a', title: 'Define filter contract', columnId: 'propose' },
  { id: 'coord-b', title: 'Implement saved filters', columnId: 'explore' },
  { id: 'coord-invalid', title: 'Remove the legacy filter fallback', columnId: 'propose' },
  { id: 'coord-unconfirmed', title: 'Verify analytics reconciliation', columnId: 'apply' },
  { id: 'coord-c', title: 'Refresh migration docs', columnId: 'explore' },
];

function release(overrides: Partial<CoordinationReleaseView> = {}): CoordinationReleaseView {
  return { id: 'release', planRevision: 2, paragraph: 'Frozen paragraph.', outcome: 'confirmed', at: '2026-11-20T09:00:00.000Z', ...overrides };
}

function gate(overrides: Partial<CoordinationBoardGateView> = {}): CoordinationBoardGateView {
  return {
    planId: 'plan',
    gateId: 'gate',
    planState: 'active',
    planRevision: 3,
    destinationStageId: 'apply',
    destinationStageName: 'Apply',
    held: false,
    milestones: [],
    issues: [],
    paragraph: 'Context delivered on release.',
    releases: [],
    ...overrides,
  };
}

function plan(overrides: Partial<CoordinationBoardPlanView> = {}): CoordinationBoardPlanView {
  return {
    id: 'plan',
    ownerTaskId: 'coord-owner',
    ownerTitle: 'Plan the release',
    state: 'active',
    revision: 3,
    activeRevision: 3,
    members: 4,
    held: 2,
    issues: 1,
    holds: [
      { kind: 'entry', planId: 'plan', gateId: 'gate-b', taskId: 'coord-b', taskTitle: 'Implement saved filters', destinationStageId: 'propose', destinationStageName: 'Propose', reason: 'Waiting for Define filter contract.' },
      { kind: 'entry', planId: 'plan', gateId: 'gate-invalid', taskId: 'coord-invalid', taskTitle: 'Remove the legacy filter fallback', destinationStageId: 'apply', destinationStageName: 'Apply', reason: 'Milestone card coord-gone no longer exists.' },
    ],
    findings: [{ code: 'missing-task', message: 'Milestone card coord-gone no longer exists.', gateId: 'gate-invalid' }],
    ...overrides,
  };
}

function overview(gatesByTask: Record<string, CoordinationBoardGateView[]>, planView = plan()) {
  return buildCoordinationOverview({ plan: planView, gatesByTask, tasks: TASKS, columns: COLUMNS });
}

const GATES: Record<string, CoordinationBoardGateView[]> = {
  'coord-b': [gate({ gateId: 'gate-b', destinationStageId: 'propose', destinationStageName: 'Propose', held: true, milestones: [{ taskId: 'coord-a', title: 'Define filter contract', stageName: 'Propose', reached: false, invalid: false }] })],
  'coord-invalid': [gate({ gateId: 'gate-invalid', held: true, milestones: [{ taskId: 'coord-gone', stageName: 'Apply', reached: false, invalid: true }], issues: ['Milestone card coord-gone no longer exists.'] })],
  'coord-unconfirmed': [gate({ gateId: 'gate-unconfirmed', milestones: [{ taskId: 'coord-a', title: 'Define filter contract', stageName: 'Apply', reached: true, invalid: false }], releases: [release({ id: 'release-unconfirmed', outcome: 'unconfirmed' })] })],
  'coord-c': [gate({ gateId: 'gate-c', milestones: [{ taskId: 'coord-a', title: 'Define filter contract', stageName: 'Propose', reached: false, invalid: false }] })],
};

describe('the plan overview index', () => {
  it('keeps only actual holds in Held and reads the destination and written reason', () => {
    const view = overview(GATES);
    expect(view.rows.held.map(row => row.key)).toEqual(['held:gate-b', 'held:gate-invalid']);
    expect(view.rows.held[0]).toMatchObject({ taskId: 'coord-b', origin: 'Explore', destination: 'Propose', reason: 'Waiting for Define filter contract.', tone: 'hold' });
    // The unconfirmed release is not a hold, and a future rule never counts as one.
    expect(view.rows.held.some(row => row.title === 'Verify analytics reconciliation')).toBe(false);
    expect(view.rows.held.some(row => row.title === 'Refresh migration docs')).toBe(false);
  });

  it('surfaces invalid references and unconfirmed delivery in Issues, overlapping Held', () => {
    const view = overview(GATES);
    const issues = view.rows.issues.map(row => row.key);
    expect(issues).toContain('issue:gate-invalid:0');
    expect(issues).toContain('unconfirmed:release-unconfirmed');
    expect(view.rows.issues).toHaveLength(2);
    // The invalid gate is both held and an issue; the unconfirmed entry is only an issue.
    expect(view.rows.held.some(row => row.key === 'held:gate-invalid')).toBe(true);
    expect(view.rows.issues.find(row => row.key === 'unconfirmed:release-unconfirmed')?.reason).toBe('Delivery unconfirmed for revision 2.');
    expect(view.rows.issues.some(row => row.title === 'Refresh migration docs')).toBe(false);
  });

  it('lists every member with a gate in All cards, held or not', () => {
    const view = overview(GATES);
    expect(view.rows.all.map(row => row.taskId)).toEqual(['coord-b', 'coord-c', 'coord-invalid', 'coord-unconfirmed']);
    expect(view.rows.all.find(row => row.taskId === 'coord-c')?.reason).toBe('Gate for Apply.');
    expect(view.counts.all).toBe(4);
    expect(view.summary).toBe('4 members · 2 held · 2 issues · 0 woken · 0 waiting · 0 finished');
    expect(view.rows.issues).toHaveLength(view.counts.issues);
  });

  it('labels every actual hold kind and keeps its destination and reason', () => {
    const view = overview(GATES, plan({
      holds: [
        { kind: 'entry', planId: 'plan', gateId: 'gate-b', taskId: 'coord-b', taskTitle: 'Implement saved filters', destinationStageId: 'propose', destinationStageName: 'Propose', reason: 'Waiting for Define filter contract.' },
        { kind: 'scripted', planId: 'plan', gateId: 'gate-c', taskId: 'coord-c', taskTitle: 'Refresh migration docs', destinationStageId: 'apply', destinationStageName: 'Apply', reason: 'Waiting for Define filter contract.' },
        { kind: 'first-start', planId: 'plan', taskId: 'coord-unconfirmed', taskTitle: 'Verify analytics reconciliation', destinationStageId: 'explore', destinationStageName: 'Explore', reason: 'Waiting for its entry gate.' },
      ],
    }));
    expect(view.rows.held.map(row => [row.taskId, row.kind, row.kindLabel, row.destination, row.reason])).toEqual([
      ['coord-b', 'entry', 'Entry gate', 'Propose', 'Waiting for Define filter contract.'],
      ['coord-c', 'scripted', 'Scripted result', 'Apply', 'Waiting for Define filter contract.'],
      ['coord-unconfirmed', 'first-start', 'Waiting to start', 'Explore', 'Waiting for its entry gate.'],
    ]);
    expect(coordinationHoldKindLabel('entry')).toBe('Entry gate');
    expect(coordinationHoldKindLabel('scripted')).toBe('Scripted result');
    expect(coordinationHoldKindLabel('first-start')).toBe('Waiting to start');
  });

  it('names a card\'s board only when it differs from the board being read', () => {
    const mixed = plan({
      holds: [
        { kind: 'entry', planId: 'plan', gateId: 'gate-b', taskId: 'coord-b', taskTitle: 'Implement saved filters', boardName: 'Delivery board', destinationStageId: 'propose', destinationStageName: 'Propose', reason: 'Waiting for Define filter contract.' },
        { kind: 'first-start', planId: 'plan', taskId: 'coord-remote', taskTitle: 'Remote planned card', boardName: 'Planning board', destinationStageId: 'explore', destinationStageName: 'Explore', reason: 'Waiting for the plan to start.' },
      ],
    });
    const view = buildCoordinationOverview({ plan: mixed, gatesByTask: {}, tasks: TASKS, columns: COLUMNS, currentBoardName: 'Delivery board' });
    // The local card's own board is not repeated; the cross-board card names its board and has no local navigation.
    expect(view.rows.held.find(row => row.taskId === 'coord-b')?.boardName).toBeUndefined();
    const remote = view.rows.held.find(row => row.title === 'Remote planned card')!;
    expect(remote.boardName).toBe('Planning board');
    expect(remote.taskId).toBeUndefined();
  });

  it('counts a member the board projection cannot name and keeps the index to named members', () => {
    const view = overview(GATES, plan({ members: 5 }));
    expect(view.counts.all).toBe(5);
    expect(view.rows.all).toHaveLength(4);
  });

  it('never carries a gate paragraph into any index row', () => {
    const view = overview(GATES);
    const serialized = JSON.stringify([...view.rows.held, ...view.rows.issues, ...view.rows.all]);
    expect(serialized).not.toContain('Context delivered on release.');
  });

  it('names the filter counts the overview offers', () => {
    const view = overview(GATES);
    expect(coordinationFilterLabel('held', view.counts)).toBe('Held · 2');
    expect(coordinationFilterLabel('issues', view.counts)).toBe('Issues · 2');
    expect(coordinationFilterLabel('all', view.counts)).toBe('All cards · 4');
  });
});

describe('the plan revision view', () => {
  it('names a stopped plan\'s pending revision and its last active one', () => {
    const view = overview(GATES, plan({ state: 'stopped', revision: 4, activeRevision: 3 }));
    expect(view.stateLabel).toBe('Stopped');
    expect(view.revisionLabel).toBe('Pending revision 4');
    expect(view.activeRevisionLabel).toBe('Last active revision 3');
    expect(view.pendingRevisionLabel).toBe('Revision 4');
  });

  it('claims no active revision for a draft', () => {
    const view = overview(GATES, plan({ state: 'draft', revision: 2, activeRevision: undefined, held: 0 }));
    expect(view.stateLabel).toBe('Draft');
    expect(view.revisionLabel).toBe('Revision 2');
    expect(view.activeRevisionLabel).toBe('No active revision yet');
  });
});

describe('the entry gates of one card', () => {
  it('separates held, future, released pending, unconfirmed, and no-turn states', () => {
    const gates = buildCoordinationGates({
      taskId: 'coord-b',
      tasks: TASKS,
      columns: COLUMNS,
      gates: [
        gate({ gateId: 'held', destinationStageId: 'propose', destinationStageName: 'Propose', held: true }),
        gate({ gateId: 'future', destinationStageId: 'apply', destinationStageName: 'Apply' }),
        gate({ gateId: 'pending', destinationStageId: 'apply', destinationStageName: 'Apply', releases: [release({ id: 'pending-release', outcome: 'pending' })] }),
        gate({ gateId: 'unconfirmed', destinationStageId: 'apply', destinationStageName: 'Apply', releases: [release({ id: 'unconfirmed-release', outcome: 'unconfirmed' })] }),
        gate({ gateId: 'no-turn', destinationStageId: 'apply', destinationStageName: 'Apply', releases: [release({ id: 'no-turn-release', outcome: 'no-turn' })] }),
      ],
    });
    expect(gates.map(value => value.state)).toEqual(['held', 'future', 'released-pending', 'unconfirmed', 'recorded-without-turn']);
    expect(gates.map(value => value.stateLabel)).toEqual(['Held now', 'Future rule', 'Released · delivery pending', 'Released · delivery unconfirmed', 'Recorded · no agent turn']);
    expect(gates.find(value => value.gateId === 'held')?.route).toBe('Explore → Propose');
  });

  it('names a guarded card\'s board only when it differs from the board being read', () => {
    const details = buildCoordinationGates({
      taskId: 'coord-b', tasks: TASKS, columns: COLUMNS, currentBoardName: 'Delivery board',
      gates: [
        gate({ gateId: 'local', boardName: 'Delivery board', destinationStageName: 'Propose' }),
        gate({ gateId: 'remote', boardName: 'Planning board', destinationStageName: 'Apply' }),
      ],
    });
    expect(details.find(value => value.gateId === 'local')?.boardName).toBeUndefined();
    expect(details.find(value => value.gateId === 'remote')?.boardName).toBe('Planning board');
  });

  it('claims no hold for a draft plan and shows the current destination', () => {
    const [draft] = buildCoordinationGates({ taskId: 'coord-b', tasks: TASKS, columns: COLUMNS, gates: [gate({ planState: 'draft', held: true })] });
    expect(draft!.state).toBe('draft');
    expect(draft!.stateLabel).toBe('Draft');
    expect(draft!.destination).toBe('Apply');
  });

  it('labels reached, missing, and invalid milestones and navigates only a live card', () => {
    const [detail] = buildCoordinationGates({
      taskId: 'coord-b', tasks: TASKS, columns: COLUMNS,
      gates: [gate({
        milestones: [
          { taskId: 'coord-a', title: 'Define filter contract', stageName: 'Apply', reached: true, invalid: false },
          { taskId: 'coord-a', title: 'Define filter contract', stageName: 'Propose', reached: false, invalid: false },
          { taskId: 'coord-gone', stageName: 'Apply', reached: false, invalid: true },
          { taskId: 'coord-a', title: 'Define filter contract', reached: false, invalid: false },
        ],
      })],
    });
    expect(detail!.milestones.map(value => value.stateLabel)).toEqual(['Reached', 'Missing', 'Unavailable', 'Missing']);
    expect(detail!.milestones.map(value => value.state)).toEqual(['reached', 'missing', 'invalid', 'missing']);
    expect(detail!.milestones.map(value => value.stage)).toEqual(['Apply', 'Propose', 'Apply', undefined]);
    expect(detail!.milestones[0]!.taskId).toBe('coord-a');
    // A milestone whose card no longer exists offers no navigation.
    expect(detail!.milestones[2]!.taskId).toBeUndefined();
    expect(detail!.milestones[2]!.title).toBe('coord-gone');
  });

  it('separates a reached fact, a reachable future possibility, a missing entry, and a broken reference', () => {
    const [detail] = buildCoordinationGates({
      taskId: 'coord-b', tasks: TASKS, columns: COLUMNS,
      gates: [gate({
        milestones: [
          { taskId: 'coord-a', title: 'Define filter contract', stageName: 'Apply', reached: true, reachable: true, invalid: false },
          { taskId: 'coord-a', title: 'Define filter contract', stageName: 'Propose', reached: false, reachable: true, invalid: false },
          { taskId: 'coord-a', title: 'Define filter contract', stageName: 'Apply', reached: false, reachable: false, invalid: false },
          { taskId: 'coord-gone', stageName: 'Apply', reached: false, reachable: false, invalid: true },
        ],
      })],
    });
    expect(detail!.milestones.map(value => value.state)).toEqual(['reached', 'reachable', 'missing', 'invalid']);
    expect(detail!.milestones.map(value => value.stateLabel)).toEqual(['Reached', 'Not yet — reachable', 'Missing', 'Unavailable']);
  });

  it('names the board of a milestone on another board and keeps an unresolved one unlinked', () => {
    const [detail] = buildCoordinationGates({
      taskId: 'coord-b', tasks: TASKS, columns: COLUMNS, currentBoardName: 'Harness board',
      gates: [gate({
        milestones: [
          { taskId: 'coord-remote-deliver', title: 'Ship the delivery checklist', boardId: 'delivery-board', boardName: 'Delivery board', projectId: 'p2', stageId: 'apply', stageName: 'Ship', reached: false, reachable: true, invalid: false },
          { taskId: 'coord-gone-delivery', boardName: 'Delivery board', stageName: 'Ship', reached: false, reachable: false, invalid: true },
          { taskId: 'coord-a', title: 'Define filter contract', boardId: 'board', boardName: 'Harness board', stageName: 'Propose', reached: false, invalid: false },
        ],
      })],
    });
    // The remote milestone keeps its card, its board identity, and its own board's stage name.
    expect(detail!.milestones[0]).toMatchObject({ taskId: 'coord-remote-deliver', boardId: 'delivery-board', boardName: 'Delivery board', stage: 'Ship', stateLabel: 'Not yet — reachable' });
    // A reference the Hub cannot resolve is stated with its board but never linked.
    expect(detail!.milestones[1]!.taskId).toBeUndefined();
    expect(detail!.milestones[1]!.boardId).toBeUndefined();
    expect(detail!.milestones[1]!.boardName).toBe('Delivery board');
    // A milestone on this board repeats no board name and keeps its local card.
    expect(detail!.milestones[2]!.taskId).toBe('coord-a');
    expect(detail!.milestones[2]!.boardName).toBeUndefined();
  });

  it('keeps a stopped plan\'s authored paragraph separate from the effective one and states a pending removal', () => {
    const gates = buildCoordinationGates({
      taskId: 'coord-b', tasks: TASKS, columns: COLUMNS,
      gates: [
        gate({ gateId: 'revised', planState: 'stopped', planRevision: 3, authoredRevision: 4, authoredParagraph: 'Read the revised filter contract before implementing.', paragraph: 'Read the filter contract before implementing.', destinationStageName: 'Propose' }),
        gate({ gateId: 'removed', planState: 'stopped', planRevision: 3, authoredRevision: 4, pendingRemoval: true, destinationStageName: 'Apply' }),
      ],
    });
    const revised = gates.find(value => value.gateId === 'revised')!;
    expect(revised.paragraph).toBe('Read the filter contract before implementing.');
    expect(revised.authoredParagraph).toBe('Read the revised filter contract before implementing.');
    expect(revised.authoredRevision).toBe(4);
    expect(revised.pendingRemoval).toBeUndefined();
    const removed = gates.find(value => value.gateId === 'removed')!;
    expect(removed.pendingRemoval).toBe(true);
    expect(removed.paragraph).toBe('Context delivered on release.');
  });

  it('keeps the full paragraph and the revision of every release', () => {
    const [detail] = buildCoordinationGates({
      taskId: 'coord-b', tasks: TASKS, columns: COLUMNS,
      gates: [gate({ paragraph: 'Read the filter contract in card A before implementing the saved filters.', releases: [release({ id: 'old', planRevision: 2 }), release({ id: 'new', planRevision: 3, outcome: 'pending' })] })],
    });
    expect(detail!.paragraph).toBe('Read the filter contract in card A before implementing the saved filters.');
    expect(detail!.releases.map(value => value.revisionLabel)).toEqual(['Revision 3', 'Revision 2']);
    expect(detail!.releases.map(value => value.outcomeLabel)).toEqual(['Delivery pending', 'Delivered']);
    // The paragraph frozen with each release, not the gate's current one.
    expect(detail!.releases.map(value => value.paragraph)).toEqual(['Frozen paragraph.', 'Frozen paragraph.']);
    expect(detail!.releases.map(value => value.gateLabel)).toEqual(['Gate for Apply', 'Gate for Apply']);
  });

  it('keeps a removed gate\'s frozen release in the card history', () => {
    const known = release({ id: 'known', paragraph: 'Frozen at revision 2.' });
    const gates = buildCoordinationGates({
      taskId: 'coord-b', tasks: TASKS, columns: COLUMNS,
      gates: [gate({
        gateId: 'gate-b', destinationStageName: 'Propose',
        releases: [known, release({ id: 'newer', planRevision: 3, paragraph: 'Frozen at revision 3.', outcome: 'pending' })],
      })],
    });
    const history = buildCoordinationReleaseHistory({
      gates,
      releases: [known, release({ id: 'orphan', planRevision: 1, paragraph: 'Frozen before the gate was removed.' })],
    });
    expect(history.map(value => value.key)).toEqual(['orphan', 'known']);
    expect(history[0]).toMatchObject({ gateLabel: 'Removed gate', paragraph: 'Frozen before the gate was removed.', revisionLabel: 'Revision 1' });
    expect(history[0]!.gateId).toBeUndefined();
    expect(history[1]).toMatchObject({ gateId: 'gate-b', gateLabel: 'Gate for Propose', paragraph: 'Frozen at revision 2.' });
  });
});

describe('the marker of a held entry in its destination', () => {
  function placedTask(overrides: Partial<Task> = {}): Task {
    return {
      id: 'coord-b', title: 'Implement saved filters', columnId: 'propose',
      heldEntry: { entryId: 'entry', columnId: 'propose', mode: 'move', since: '2026-11-20T09:00:00.000Z', hold: { planId: 'plan', gateId: 'gate-b', planRevision: 3, planState: 'active', missing: [{ prerequisiteId: 'p', taskId: 'coord-a', stageIdentity: 'propose-key' }], at: '2026-11-20T09:00:00.000Z' } },
      ...overrides,
    } as Task;
  }
  const held = gate({ gateId: 'gate-b', destinationStageId: 'propose', destinationStageName: 'Propose', held: true, milestones: [{ taskId: 'coord-a', title: 'Define filter contract', stageName: 'Ship', reached: false } as never] });
  const gates = { 'coord-b': [held] } as never;

  it('names the stage the card sits in and the milestone it waits for, without the retained-at-source wording', () => {
    const label = coordinationHoldLabel({ task: placedTask(), coordination: { plans: [], gatesByTask: gates, releasesByTask: {} } });
    expect(label).toBe('Held for Propose · Waiting for Define filter contract to enter Ship.');
  });

  it('reads a slot hold as waiting for a free slot, never as a milestone', () => {
    const task = placedTask({ heldEntry: { ...placedTask().heldEntry!, hold: { ...placedTask().heldEntry!.hold, reason: 'waiting-for-slot', missing: [] } } });
    expect(coordinationHoldLabel({ task, coordination: { plans: [], gatesByTask: gates, releasesByTask: {} } })).toBe('Held for Propose · Waiting for a free slot.');
  });

  it('shows no marker for a card whose entry was released, so a working card never reads as held', () => {
    const released = placedTask(); delete (released as { heldEntry?: unknown }).heldEntry;
    expect(coordinationHoldLabel({ task: released, coordination: { plans: [], gatesByTask: gates, releasesByTask: {} } })).toBeUndefined();
    expect(coordinationHoldMarkers({ plans: [], gatesByTask: gates, releasesByTask: {} }, [released, placedTask({ id: 'coord-c' })], COLUMNS)).toEqual({
      'coord-c': expect.stringContaining('Held for'),
    });
  });

  it('keeps naming the stage when no gate view is loaded yet, using the board columns', () => {
    const task = placedTask({ heldEntry: { ...placedTask().heldEntry!, hold: { ...placedTask().heldEntry!.hold, gateId: undefined } } });
    expect(coordinationHoldLabel({ task, coordination: undefined, columns: COLUMNS })).toBe('Held for Propose · Waiting for its entry gate.');
  });
});

describe('release outcome labels', () => {
  it('keeps the four outcomes distinct', () => {
    expect(releaseOutcomeLabel('pending')).toBe('Delivery pending');
    expect(releaseOutcomeLabel('confirmed')).toBe('Delivered');
    expect(releaseOutcomeLabel('unconfirmed')).toBe('Delivery unconfirmed');
    expect(releaseOutcomeLabel('no-turn')).toBe('Recorded without an agent turn');
  });
});

describe('the card hold marker', () => {
  function heldTask(overrides: Partial<Task> = {}): Task {
    return {
      id: 'coord-b', title: 'Implement saved filters', columnId: 'explore',
      pendingTransition: { id: 'hold', fromColumnId: 'explore', columnId: 'propose', mode: 'move', status: 'waiting', origin: 'auto', coordination: { planId: 'plan', gateId: 'gate-b', planRevision: 3, planState: 'active', missing: [], at: '2026-11-20T09:00:00.000Z' } },
      ...overrides,
    } as Task;
  }

  it('names the required stage entry on the milestone card board, not the retained destination', () => {
    const remote = { ...GATES, 'coord-b': [gate({ gateId: 'gate-b', destinationStageId: 'propose', destinationStageName: 'Propose', held: true, milestones: [{ taskId: 'coord-a', title: 'Define filter contract', stageName: 'Ship', reached: false, invalid: false }] })] };
    expect(coordinationHoldLabel({ task: heldTask(), coordination: { plans: [], gatesByTask: remote, releasesByTask: {} } }))
      .toBe('Held for Propose · Waiting for Define filter contract to enter Ship.');
  });

  it('names the destination and the missing milestone of an actual hold', () => {
    expect(coordinationHoldLabel({ task: heldTask(), coordination: { plans: [], gatesByTask: GATES, releasesByTask: {} } }))
      .toBe('Held for Propose · Waiting for Define filter contract to enter Propose.');
  });

  it('names the invalid reference instead of a milestone', () => {
    const task = heldTask({
      id: 'coord-invalid',
      pendingTransition: { id: 'hold', fromColumnId: 'propose', columnId: 'apply', mode: 'move', status: 'waiting', origin: 'auto', coordination: { planId: 'plan', gateId: 'gate-invalid', planRevision: 3, planState: 'active', missing: [], at: '2026-11-20T09:00:00.000Z' } },
    });
    expect(coordinationHoldLabel({ task, coordination: { plans: [], gatesByTask: GATES, releasesByTask: {} } }))
      .toBe('Held for Apply · Milestone card coord-gone no longer exists.');
  });

  it('distinguishes Start-only, a missing milestone, and a broken reference in a stopped plan', () => {
    const task = heldTask();
    const missing = { ...GATES, 'coord-b': [{ ...GATES['coord-b']![0]!, planState: 'stopped' as const, destinationStageName: 'Propose' }] };
    expect(coordinationHoldLabel({ task, coordination: { plans: [], gatesByTask: missing, releasesByTask: {} } }))
      .toBe('Held for Propose · Waiting for the plan to start; still needs Define filter contract to enter Propose.');
    const reached = { ...GATES, 'coord-b': [{ ...GATES['coord-b']![0]!, planState: 'stopped' as const, destinationStageName: 'Propose', milestones: [] }] };
    expect(coordinationHoldLabel({ task, coordination: { plans: [], gatesByTask: reached, releasesByTask: {} } }))
      .toBe('Held for Propose · Waiting for the plan to start.');
    const invalid = { ...GATES, 'coord-b': [{ ...GATES['coord-b']![0]!, planState: 'stopped' as const, destinationStageName: 'Propose', issues: ['Milestone card coord-gone no longer exists.'] }] };
    expect(coordinationHoldLabel({ task, coordination: { plans: [], gatesByTask: invalid, releasesByTask: {} } }))
      .toBe('Held for Propose · Milestone card coord-gone no longer exists.');
  });

  it('marks nothing without an actual hold, so a future rule or a pending delivery gets no marker', () => {
    const futureOnly = heldTask({ pendingTransition: undefined });
    expect(coordinationHoldLabel({ task: futureOnly, coordination: { plans: [], gatesByTask: GATES, releasesByTask: {} } })).toBeUndefined();
    const markers = coordinationHoldMarkers({ plans: [], gatesByTask: GATES, releasesByTask: {} }, [futureOnly, heldTask()]);
    expect(Object.keys(markers)).toEqual(['coord-b']);
  });

  it('marks a scripted result and a planned first start with the same neutral marker', () => {
    const coordination = { plans: [], gatesByTask: GATES, releasesByTask: {} };
    const scripted = {
      ...heldTask(),
      pendingTransition: undefined,
      scripted: {
        entryId: 'entry', executionId: 'execution', stageIdentity: 'harness-propose-identity',
        definition: { language: 'bash' as const, directory: 'task' as const, exits: {} },
        phase: 'delivering' as const, startedAt: '2026-11-20T09:00:00.000Z', attempt: 1, restartCount: 0,
        hold: {
          code: 'coordination-gate' as const, at: '2026-11-20T09:00:00.000Z',
          coordination: { planId: 'plan', gateId: 'gate-b', planRevision: 3, planState: 'active' as const, missing: [], at: '2026-11-20T09:00:00.000Z' },
        },
      },
    } as unknown as Task;
    expect(coordinationHoldLabel({ task: scripted, coordination }))
      .toBe('Scripted result held for Propose · Waiting for Define filter contract to enter Propose.');

    const planned = {
      id: 'coord-deferred', title: 'Backfill preference metadata', columnId: 'explore',
      deferredFirstStart: { planId: 'plan', mode: 'agent' as const, columnId: 'apply', enteredAt: 1, deliveryId: 'delivery', status: 'held' as const, at: '2026-11-20T09:00:00.000Z' },
    } as unknown as Task;
    expect(coordinationHoldLabel({ task: planned, coordination, columns: COLUMNS }))
      .toBe('Planned start held for Apply · Waiting for its entry gate.');
    const markers = coordinationHoldMarkers(coordination, [heldTask(), scripted, planned], COLUMNS);
    expect(Object.keys(markers).sort()).toEqual(['coord-b', 'coord-deferred']);
  });
});

describe('the overview focus target', () => {
  const rows = overview(GATES).rows.held;
  it('returns to the surviving row it left', () => {
    expect(coordinationFocusTarget(rows, 'held:gate-b')).toEqual({ kind: 'row', key: 'held:gate-b' });
  });
  it('falls back to the heading when the row is gone or nothing was stored', () => {
    expect(coordinationFocusTarget(rows, 'held:gone')).toEqual({ kind: 'heading' });
    expect(coordinationFocusTarget(rows, undefined)).toEqual({ kind: 'heading' });
  });
});

describe('the plan overview index across boards', () => {
  const CROSS_BOARD_PLAN = plan({
    id: 'cross-plan',
    members: 3,
    memberViews: [
      { taskId: 'coord-b', title: 'Implement saved filters', boardId: 'board', boardName: 'Harness board', projectId: 'p', stageId: 'explore', stageName: 'Explore', gated: true, held: true },
      { taskId: 'coord-remote', title: 'Deliver the remote checklist', boardId: 'delivery-board', boardName: 'Delivery board', projectId: 'p2', stageId: 'explore', stageName: 'Intake', gated: false, held: false },
      { taskId: 'coord-foreign' },
    ],
    holds: [],
    held: 0,
    findings: [],
  });

  it('lists every member the Hub names, including one on another board', () => {
    const view = buildCoordinationOverview({ plan: CROSS_BOARD_PLAN, gatesByTask: {}, tasks: TASKS, columns: COLUMNS, currentBoardName: 'Harness board' });
    expect(view.rows.all.map(row => row.key)).toEqual(['member:coord-remote', 'member:coord-b', 'member:coord-foreign']);
    const remote = view.rows.all.find(row => row.key === 'member:coord-remote')!;
    // The stage is the one its own board names, never this board's homonymous stage.
    expect(remote).toMatchObject({ taskId: 'coord-remote', boardId: 'delivery-board', boardName: 'Delivery board', origin: 'Intake', reason: 'Member of this plan; no entry gate yet.' });
    const local = view.rows.all.find(row => row.key === 'member:coord-b')!;
    expect(local).toMatchObject({ taskId: 'coord-b', boardId: 'board', origin: 'Explore' });
    expect(local.boardName).toBeUndefined();
    // The row count now matches the plan's own member total.
    expect(view.rows.all).toHaveLength(view.counts.all);
  });

  it('states a member the Hub cannot resolve without linking it', () => {
    const view = buildCoordinationOverview({ plan: CROSS_BOARD_PLAN, gatesByTask: {}, tasks: TASKS, columns: COLUMNS, currentBoardName: 'Harness board' });
    const foreign = view.rows.all.find(row => row.key === 'member:coord-foreign')!;
    expect(foreign.taskId).toBeUndefined();
    expect(foreign.boardId).toBeUndefined();
    expect(foreign.title).toBe('Untitled card');
  });

  it('states a member gated on its own board without claiming it authors no gate', () => {
    const gatedElsewhere = plan({
      id: 'cross-plan',
      members: 1,
      memberViews: [{ taskId: 'coord-remote-gated', title: 'Backfill the remote contract', boardId: 'delivery-board', boardName: 'Delivery board', projectId: 'p2', stageId: 'propose', stageName: 'Draft', gated: true, held: false }],
      holds: [],
      held: 0,
      findings: [],
    });
    const view = buildCoordinationOverview({ plan: gatedElsewhere, gatesByTask: {}, tasks: TASKS, columns: COLUMNS, currentBoardName: 'Harness board' });
    expect(view.rows.all[0]).toMatchObject({ taskId: 'coord-remote-gated', boardId: 'delivery-board', origin: 'Draft', reason: 'Gate on its own board; no entry gate on this board.' });
  });

  it('reads the true origin and destination of a held row from its own board', () => {
    const remoteHold = plan({
      members: 1,
      memberIds: ['coord-remote'],
      holds: [{ kind: 'entry', planId: 'plan', gateId: 'gate-remote', taskId: 'coord-remote', taskTitle: 'Deliver the remote checklist', boardId: 'delivery-board', boardName: 'Delivery board', projectId: 'p2', originStageId: 'explore', originStageName: 'Intake', destinationStageId: 'apply', destinationStageName: 'Ship', reason: 'Waiting for Ship the delivery checklist.' }],
    });
    const view = buildCoordinationOverview({ plan: remoteHold, gatesByTask: {}, tasks: TASKS, columns: COLUMNS, currentBoardName: 'Harness board' });
    expect(view.rows.held[0]).toMatchObject({ taskId: 'coord-remote', boardId: 'delivery-board', title: 'Deliver the remote checklist', origin: 'Intake', destination: 'Ship', boardName: 'Delivery board', reason: 'Waiting for Ship the delivery checklist.' });
    // A hold that names a board but carries no Hub identity is never linked.
    const unnamed = plan({
      members: 1,
      holds: [{ kind: 'entry', planId: 'plan', gateId: 'gate-remote', taskId: 'coord-remote', taskTitle: 'Deliver the remote checklist', boardName: 'Delivery board', originStageName: 'Intake', destinationStageId: 'apply', destinationStageName: 'Ship', reason: 'Waiting for Ship the delivery checklist.' }],
    });
    const unnamedView = buildCoordinationOverview({ plan: unnamed, gatesByTask: {}, tasks: TASKS, columns: COLUMNS, currentBoardName: 'Harness board' });
    expect(unnamedView.rows.held[0]!.taskId).toBeUndefined();
    expect(unnamedView.rows.held[0]!.boardName).toBe('Delivery board');
  });
});

describe('the plan overview index with a gate-less member', () => {
  it('lists every projected member in All cards, including one with no gate yet', () => {
    const view = buildCoordinationOverview({
      plan: plan({ members: 5, memberIds: ['coord-a', 'coord-b', 'coord-invalid', 'coord-unconfirmed', 'coord-bare'] }),
      gatesByTask: GATES,
      tasks: [...TASKS, { id: 'coord-bare', title: 'Bare member', columnId: 'explore' }],
      columns: COLUMNS,
    });
    const row = view.rows.all.find(value => value.taskId === 'coord-bare');
    expect(row).toMatchObject({ title: 'Bare member', tone: 'member' });
    expect(row?.reason).toContain('no entry gate');
    expect(view.rows.all.some(value => value.key === 'member:coord-bare')).toBe(true);
  });
});
