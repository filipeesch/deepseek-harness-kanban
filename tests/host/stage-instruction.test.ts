import { describe, expect, it } from 'vitest';
import type { Board, Column, HubState, HubTask, Workflow } from '../../src/shared/types.js';
import type { StageInstructionDelivery } from '../../src/shared/ports.js';
import { admitStageInstruction, type StageInstructionDeps } from '../../src/host/stage-instruction.js';
import { transitions } from '../support/transition-rules.js';

const now = '2026-01-01T00:00:00.000Z';
const column = (id: string, extra: Partial<Column> = {}): Column => ({ id, name: id.toUpperCase(), ...extra });
const flow = (...columns: Column[]): Workflow => ({ name: 'Flow', initialColumnId: columns[0]!.id, columns, groups: [] });

function board(workflow: Workflow): Board {
  return { id: 'board', name: 'Board', workflowYaml: '', workflow, createdAt: now, updatedAt: now };
}

function task(overrides: Partial<HubTask> = {}): HubTask {
  return {
    id: 'task', boardId: 'board', projectId: 'project', title: 'Task', description: '', columnId: 'review', position: 0,
    sessionIds: ['s1'], closedSessionIds: [], effectiveCwd: '/repo', worktree: null, operation: null,
    instructionPending: { columnId: 'review', enteredAt: 1 }, createdAt: now, updatedAt: now, ...overrides,
  };
}

function fixture(value: HubTask, workflow: Workflow) {
  const target = board(workflow);
  const draft = { tasks: [value] } as unknown as HubState;
  const delivered: Array<{ sessionId: string; delivery: StageInstructionDelivery }> = [];
  const deps: StageInstructionDeps = {
    locate: () => ({ hubId: 'hub', task: value, board: target }),
    transact: async (_hubId, change) => { change(draft); },
    resolveSession: async () => 's1',
    assertExecutionContext: async () => {},
    deliver: async (sessionId, delivery) => { delivered.push({ sessionId, delivery }); },
  };
  return { deps, delivered };
}

const twoTargets = () => flow(
  column('review', { onEnterPrompt: 'Review it.', allowedTransitions: transitions('done', 'rework') }),
  column('rework'),
  column('done'),
);

describe('stage instruction composition', () => {
  it('appends the transition briefing after the instruction', async () => {
    const f = fixture(task(), twoTargets());
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.' });
    expect(f.delivered).toHaveLength(1);
    expect(f.delivered[0]!.delivery.text.startsWith('Review it.\n\nWorkflow transitions from REVIEW:')).toBe(true);
    expect(f.delivered[0]!.delivery.text).toContain('set_next_transition');
  });

  it('leaves the task flow record untouched when the instruction is delivered', async () => {
    const history = [{ kind: 'created' as const, at: now, columnId: 'review' }];
    const f = fixture(task({ history }), flow(column('review', { onEnterPrompt: 'Review it.' }), column('done')));
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.' });
    expect(history).toEqual([{ kind: 'created', at: now, columnId: 'review' }]);
  });

  it('delivers the instruction alone when the stage configures one target', async () => {
    const workflow = flow(column('review', { onEnterPrompt: 'Review it.', allowedTransitions: transitions('done') }), column('done'));
    const f = fixture(task(), workflow);
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.' });
    expect(f.delivered[0]!.delivery.text).toBe('Review it.');
  });

  it('delivers the instruction alone when the stage configures no transitions', async () => {
    const f = fixture(task(), flow(column('review', { onEnterPrompt: 'Review it.' }), column('done')));
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.' });
    expect(f.delivered[0]!.delivery.text).toBe('Review it.');
  });

  it('derives the briefing from the workflow as it is at delivery time', async () => {
    const workflow = flow(
      column('review', { onEnterPrompt: 'Review it.', allowedTransitions: [{ to: 'done', when: 'Approved.' }, { to: 'rework', when: 'Changes requested.' }] }),
      column('rework'),
      column('done'),
    );
    const value = task();
    const f = fixture(value, workflow);
    const assertExecutionContext = f.deps.assertExecutionContext;
    // The workflow changes during the admission of the same delivery.
    f.deps.assertExecutionContext = async sessionId => {
      await assertExecutionContext(sessionId);
      workflow.columns[0]!.allowedTransitions = [{ to: 'done', when: 'Approved without comments.' }, { to: 'rework', when: 'Changes requested.' }];
    };
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.' });
    expect(f.delivered[0]!.delivery.text).toContain('- DONE — Approved without comments.');
    expect(f.delivered[0]!.delivery.text).not.toContain('- DONE — Approved.');
  });

  it('names the recorded transition in the briefing', async () => {
    const f = fixture(task({ recordedTransition: { fromColumnId: 'review', columnId: 'done', at: now } }), twoTargets());
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.' });
    expect(f.delivered[0]!.delivery.text).toContain('Recorded transition: DONE.');
  });

  it('delivers the declared reason between the instruction and the briefing', async () => {
    const value = task({ columnId: 'rework', instructionPending: { columnId: 'rework', enteredAt: 1 } });
    const f = fixture(value, flow(
      column('review', { onEnterPrompt: 'Review it.' }),
      column('rework', { onEnterPrompt: 'Rework it.', allowedTransitions: [{ to: 'done', when: 'Approved.' }, { to: 'review', when: 'Still wrong.' }] }),
      column('done'),
    ));
    await admitStageInstruction(f.deps, {
      taskId: 'task', columnId: 'rework', instruction: 'Rework it.', reviewedInstruction: 'Rework it.',
      transition: { fromColumnId: 'review', reason: 'Changes are needed.' },
    });
    const text = f.delivered[0]!.delivery.text;
    expect(text.startsWith('Rework it.\n\nTransition reason (from REVIEW):\nChanges are needed.')).toBe(true);
    expect(text).toContain('Workflow transitions from REWORK:');
    expect(text.indexOf('Transition reason')).toBeLessThan(text.indexOf('Workflow transitions from REWORK:'));
  });

  it('delivers no reason block without a declared transition', async () => {
    const value = task({ columnId: 'rework', instructionPending: { columnId: 'rework', enteredAt: 1 } });
    const f = fixture(value, flow(column('review'), column('rework', { onEnterPrompt: 'Rework it.' })));
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'rework', instruction: 'Rework it.', reviewedInstruction: 'Rework it.' });
    expect(f.delivered[0]!.delivery.text).toBe('Rework it.');
  });

  it('names the source stage as the workflow carries it at delivery time', async () => {
    const workflow = flow(column('review', { onEnterPrompt: 'Review it.' }), column('rework', { onEnterPrompt: 'Rework it.' }));
    const value = task({ columnId: 'rework', instructionPending: { columnId: 'rework', enteredAt: 1 } });
    const f = fixture(value, workflow);
    const assertExecutionContext = f.deps.assertExecutionContext;
    f.deps.assertExecutionContext = async sessionId => {
      await assertExecutionContext(sessionId);
      workflow.columns[0]!.name = 'CODE REVIEW';
    };
    await admitStageInstruction(f.deps, {
      taskId: 'task', columnId: 'rework', instruction: 'Rework it.', reviewedInstruction: 'Rework it.',
      transition: { fromColumnId: 'review', reason: 'Changes are needed.' },
    });
    expect(f.delivered[0]!.delivery.text).toContain('Transition reason (from CODE REVIEW):');
  });

  it('keeps the captured instruction as the pending delivery text', async () => {
    const value = task();
    const f = fixture(value, twoTargets());
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', requestId: 'request-1' });
    expect(f.delivered[0]).toMatchObject({ sessionId: 's1', delivery: { requestId: 'request-1' } });
    expect(value.instructionPending).toBeUndefined();
  });

  it('mints a delivery identity when the request carries none', async () => {
    const f = fixture(task(), twoTargets());
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.' });
    expect(f.delivered[0]!.delivery.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('summarizes the stage and the target that applies', async () => {
    const f = fixture(task(), twoTargets());
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.' });
    expect(f.delivered[0]!.delivery.summary).toBe('Stage: REVIEW - next: DONE');
  });

  it('summarizes the recorded transition instead of the default target', async () => {
    const f = fixture(task({ recordedTransition: { fromColumnId: 'review', columnId: 'rework', at: now } }), twoTargets());
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.' });
    expect(f.delivered[0]!.delivery.summary).toBe('Stage: REVIEW - next: REWORK');
  });

  it('summarizes the stage alone when no target applies', async () => {
    const f = fixture(task(), flow(column('review', { onEnterPrompt: 'Review it.' })));
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.' });
    expect(f.delivered[0]!.delivery.summary).toBe('Stage: REVIEW');
  });

  it('rejects the review text when a workflow edit lands after the context check', async () => {
    const workflow = flow(column('review', { onEnterPrompt: 'Review it.' }), column('done'));
    const f = fixture(task(), workflow);
    f.deps.assertExecutionContext = async () => { workflow.columns[0]!.onEnterPrompt = 'Review the new thing.'; };
    await expect(admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.' }))
      .rejects.toMatchObject({ code: 'INSTRUCTION_CHANGED' });
    expect(f.delivered).toEqual([]);
  });

  it('rejects a replaced instruction at the adapter final guard after its last async read', async () => {
    const workflow = flow(column('review', { onEnterPrompt: 'Review it.' }), column('done'));
    const f = fixture(task(), workflow);
    f.deps.deliver = async (_sessionId, delivery) => {
      workflow.columns[0]!.onEnterPrompt = 'Review the new thing.';
      delivery.assertCurrent!();
      f.delivered.push({ sessionId: 's1', delivery });
    };
    await expect(admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.' }))
      .rejects.toMatchObject({ code: 'INSTRUCTION_CHANGED' });
    expect(f.delivered).toEqual([]);
  });

  it('settles the accepted record in the same transaction that clears the entry marker', async () => {
    const value = task();
    const f = fixture(value, flow(column('review', { onEnterPrompt: 'Review it.' }), column('done')));
    const settled: string[] = [];
    await admitStageInstruction(f.deps, {
      taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.', expectedEnteredAt: 1,
      onAccepted: (current, sessionId) => settled.push(sessionId + ':' + String(current.instructionPending?.enteredAt)),
    });
    expect(settled).toEqual(['s1:1']);
    expect(value.instructionPending).toBeUndefined();
  });

  it('keeps native acceptance when the local finalization write fails', async () => {
    const value = task();
    const f = fixture(value, flow(column('review', { onEnterPrompt: 'Review it.' }), column('done')));
    const reports: unknown[] = [];
    f.deps.report = error => reports.push(error);
    f.deps.transact = async () => { throw new Error('storage unavailable'); };
    const sessionId = await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.', expectedEnteredAt: 1, onAccepted: () => undefined });
    expect(sessionId).toBe('s1');
    expect(f.delivered).toHaveLength(1);
    expect(reports).toHaveLength(1);
    expect(value.instructionPending).toEqual({ columnId: 'review', enteredAt: 1 });
  });

  it('reports a finalization failure to a caller without the recovery contract', async () => {
    const value = task();
    const f = fixture(value, flow(column('review', { onEnterPrompt: 'Review it.' }), column('done')));
    f.deps.transact = async () => { throw new Error('storage unavailable'); };
    await expect(admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.', expectedEnteredAt: 1 }))
      .rejects.toThrow('storage unavailable');
    expect(f.delivered).toHaveLength(1);
    expect(value.instructionPending).toEqual({ columnId: 'review', enteredAt: 1 });
  });

  it('refuses a competing admission while a first start is pending for the entry', async () => {
    const value = task({ firstStart: { columnId: 'review', enteredAt: 1, instruction: 'Review it.', deliveryId: 'delivery-1', status: 'pending', at: now } });
    const f = fixture(value, flow(column('review', { onEnterPrompt: 'Review it.' }), column('done')));
    await expect(admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.', expectedEnteredAt: 1 }))
      .rejects.toMatchObject({ code: 'FIRST_START_PENDING' });
    expect(f.delivered).toEqual([]);
    // The owning attempt still admits with the identity its record carries.
    await admitStageInstruction(f.deps, { taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.', expectedEnteredAt: 1, requestId: 'delivery-1' });
    expect(f.delivered).toHaveLength(1);
  });

  it('does not clear a replacement entry when finalization runs after the entry changed', async () => {
    const value = task();
    const f = fixture(value, flow(column('review', { onEnterPrompt: 'Review it.' }), column('done')));
    let accepted = 0;
    f.deps.deliver = async () => { value.instructionPending = { columnId: 'review', enteredAt: 2 }; };
    await admitStageInstruction(f.deps, {
      taskId: 'task', columnId: 'review', instruction: 'Review it.', reviewedInstruction: 'Review it.', expectedEnteredAt: 1,
      onAccepted: () => { accepted += 1; },
    });
    expect(value.instructionPending).toEqual({ columnId: 'review', enteredAt: 2 });
    expect(accepted).toBe(1);
  });
});
