import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import { createCoordinationPlan, patchCoordinationPlan, reachedCoordinationStage, recordCoordinationEntry, seedCoordinationEntries, validateCoordinationPlan, withholdEntryFact, currentStageIdentity } from '../../src/domain/coordination-plan.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { operationDeps, sampleHub } from './hub-helpers.js';

const FLOW = [
  'name: Flow',
  'initial_column: queue',
  'columns:',
  '  - id: queue',
  '    label: Queue',
  '    allowed_transitions: [work]',
  '  - id: work',
  '    label: Work',
  '    allowed_transitions: [done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

function hubWithFlow(): HubState {
  const hub = sampleHub();
  const board = hub.boards[0]!;
  board.workflowYaml = FLOW;
  board.workflow = parseWorkflow(FLOW);
  return hub;
}
const addTask = (hub: HubState, deps: ReturnType<typeof operationDeps>, title: string): HubTask => operations.createTask(hub, { boardId: 'board', projectId: 'project', title, description: '' }, deps);

describe('a milestone is proven by a released entry', () => {
  it('does not count a card that arrived in the stage while its entry is held, and counts it once released', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const provider = addTask(hub, deps, 'Provider');
    operations.placeTask(hub, provider.id, 'work', 'start', 1, { at: deps.now() });
    const board = hub.boards[0]!;
    const identity = currentStageIdentity(board, 'work')!;
    // The placement proves the milestone as an ordinary entry would.
    expect(reachedCoordinationStage(hub, provider.id, identity)).toBe(true);
    // A plan holds this entry: the fact is withdrawn and the marker names the entry.
    withholdEntryFact(hub, provider.stageEntry!.id);
    provider.heldEntry = { entryId: provider.stageEntry!.id, columnId: 'work', hold: { planId: 'p', planRevision: 1, planState: 'active', missing: [], at: deps.now() }, mode: 'move', since: deps.now() };
    expect(reachedCoordinationStage(hub, provider.id, identity)).toBe(false);
    // Released: the marker is gone and the entry is recorded again, once.
    delete provider.heldEntry;
    expect(reachedCoordinationStage(hub, provider.id, identity)).toBe(true);
  });

  it('keeps a held entry from satisfying a dependent gate even when the entry fact was never withdrawn', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const provider = addTask(hub, deps, 'Provider');
    operations.placeTask(hub, provider.id, 'work', 'start', 1, { at: deps.now() });
    const identity = currentStageIdentity(hub.boards[0]!, 'work')!;
    provider.heldEntry = { entryId: provider.stageEntry!.id, columnId: 'work', hold: { planId: 'p', planRevision: 1, planState: 'active', missing: [], at: deps.now() }, mode: 'move', since: deps.now() };
    expect(reachedCoordinationStage(hub, provider.id, identity)).toBe(false);
  });

  it('does not re-stamp a held entry on a reload, so its proof is dated at the release', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const provider = addTask(hub, deps, 'Provider');
    operations.placeTask(hub, provider.id, 'work', 'start', 1, { at: deps.now() });
    const board = hub.boards[0]!;
    withholdEntryFact(hub, provider.stageEntry!.id);
    provider.heldEntry = { entryId: provider.stageEntry!.id, columnId: 'work', hold: { planId: 'p', planRevision: 1, planState: 'active', missing: [], at: deps.now() }, mode: 'move', since: deps.now() };
    // A load seeds the entries of every card; the held one proves nothing yet.
    seedCoordinationEntries(hub);
    expect((hub.coordination?.entries ?? []).some(fact => fact.entryId === provider.stageEntry!.id)).toBe(false);
    // The release records the fact then, at the release time.
    const releasedAt = '2099-01-01T00:00:00.000Z';
    delete provider.heldEntry;
    recordCoordinationEntry(hub, board, provider, releasedAt);
    expect(hub.coordination!.entries.find(fact => fact.entryId === provider.stageEntry!.id)?.at).toBe(releasedAt);
  });

  it('still seeds a resumed card, whose entry was released before it paused', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    operations.placeTask(hub, member.id, 'work', 'start', 1, { at: deps.now() });
    member.heldEntry = { entryId: member.stageEntry!.id, columnId: 'work', hold: { planId: 'p', planRevision: 1, planState: 'active', missing: [], reason: 'waiting-for-slot', at: deps.now() }, mode: 'resume', since: deps.now() };
    seedCoordinationEntries(hub);
    expect((hub.coordination?.entries ?? []).some(fact => fact.entryId === member.stageEntry!.id)).toBe(true);
  });

  it('keeps proving a stage the card has already left, whatever its current entry does', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const provider = addTask(hub, deps, 'Provider');
    operations.placeTask(hub, provider.id, 'work', 'start', 1, { at: deps.now() });
    const workIdentity = currentStageIdentity(hub.boards[0]!, 'work')!;
    operations.placeTask(hub, provider.id, 'done', 'start', 2, { at: deps.now() });
    provider.heldEntry = { entryId: provider.stageEntry!.id, columnId: 'done', hold: { planId: 'p', planRevision: 1, planState: 'active', missing: [], at: deps.now() }, mode: 'move', since: deps.now() };
    expect(reachedCoordinationStage(hub, provider.id, workIdentity)).toBe(true);
  });

  it('still reports a ring of gates, where no provider can ever be released, as unreachable', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const owner = addTask(hub, deps, 'Planner');
    const a = addTask(hub, deps, 'A');
    const b = addTask(hub, deps, 'B');
    const draft = createCoordinationPlan(hub, { ownerTaskId: owner.id }, deps);
    const plan = patchCoordinationPlan(hub, draft.id, { expectedRevision: draft.revision, addMembers: [a.id, b.id], upsertGates: [
      { taskId: a.id, columnId: 'work', prerequisites: [{ taskId: b.id, columnId: 'work' }], unlockContext: 'A waits for B.' },
      { taskId: b.id, columnId: 'work', prerequisites: [{ taskId: a.id, columnId: 'work' }], unlockContext: 'B waits for A.' },
    ] }, deps).plan;
    const validation = validateCoordinationPlan(hub, hub.coordination!.plans.find(value => value.id === plan.id)!);
    expect(validation.ok).toBe(false);
    expect(!validation.ok && validation.findings.some(finding => finding.code === 'unreachable-prerequisite')).toBe(true);
  });
});
