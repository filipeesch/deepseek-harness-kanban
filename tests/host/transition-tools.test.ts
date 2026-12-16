import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { productToolDefinitions } from '../../src/host/tools.js';
import { transitionTools, type TaskRoutingPort } from '../../src/host/tools/transitions.js';
import type { LocatedTask } from '../../src/host/hub-repository.js';
import type { Board, HubState, HubTask, Project, Workflow } from '../../src/shared/types.js';
import { fixture, taskWithConversation } from './helpers.js';

const now = '2026-01-01T00:00:00.000Z';

const BRANCHED_WORKFLOW = [
  'name: Branch',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions:',
  '      - to: done',
  '        when: The task needs no further work.',
  '      - to: plan',
  '        when: The task needs a plan.',
  '  - id: plan',
  '    label: Plan',
  '    on_enter_prompt: Plan it.',
  '  - id: done',
  '    label: Done',
  '',
].join(String.fromCharCode(10));

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const value of active.splice(0)) await value.close(); });

const PARAMETERIZED_WORKFLOW = [
  'name: Parameterized',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions:',
  '      - to: wait',
  '  - id: wait',
  '    label: Wait',
  '    scripted:',
  '      language: bash',
  '      code: echo ok',
  '      params:',
  '        - name: pipeline',
  '          description: CI workflow',
  '      exits:',
  '        ok: done',
  '  - id: done',
  '    label: Done',
  '',
].join(String.fromCharCode(10));

async function setup(workflow = BRANCHED_WORKFLOW) {
  const f = await fixture();
  active.push(f);
  await f.store.saveBoardWorkflow(f.board.id, workflow);
  const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Route', description: '' });
  const tools = productToolDefinitions(f.app);
  const exec = (sessionId: string = task.sessionIds[0]!) => ({ signal: new AbortController().signal, agent: { id: sessionId }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);
  const named = (name: string): ToolDefinition => {
    const definition = tools.find(value => value.name === name);
    if (!definition) throw new Error('Missing test tool ' + name);
    return definition;
  };
  return { ...f, task, tools, exec, named };
}

describe('transition tools', () => {
  it('lists the configured transitions and the default destination', async () => {
    const f = await setup();
    const value = await f.named('list_allowed_transitions').execute({}, f.exec()) as Record<string, unknown>;
    expect(value).toMatchObject({ taskId: f.task.id, stage: { columnId: 'backlog', kind: 'no-instruction' }, configured: true, defaultColumnId: 'done', recorded: null, armed: false });
    expect(value.targets).toEqual([
      { columnId: 'done', name: 'Done', kind: 'no-instruction', when: 'The task needs no further work.' },
      { columnId: 'plan', name: 'Plan', kind: 'agent-instruction', when: 'The task needs a plan.' },
    ]);
  });

  it('names the peer request as one trigger and keeps the stage rules', async () => {
    const f = await setup();
    const description = f.named('set_next_transition').description;
    expect(description).toContain('message from another task');
    expect(description).toContain('current stage configures');
    expect(description).toContain('scripted entry');
    expect(description).toContain('never moves the task');
  });

  it('says the conditions guide the choice, the host does not evaluate them, and a preset can be stricter', async () => {
    const f = await setup();
    const description = f.named('set_next_transition').description;
    expect(description).toContain('guide the choice and the host does not evaluate them');
    expect(description).toContain('a preset can set a stricter rule');
    expect(description).not.toContain('conditions, scripted entry, and pending work still decide');
  });

  it('declares, replaces, and clears the transition without moving the task', async () => {
    const f = await setup();
    const set = f.named('set_next_transition');
    const declared = await set.execute({ column_id: 'plan', reason: ' The work needs a plan. ' }, f.exec()) as Record<string, unknown>;
    expect(declared.recorded).toMatchObject({ columnId: 'plan', fromColumnId: 'backlog', reason: 'The work needs a plan.' });
    expect(declared.armed).toBe(true);
    expect(f.app.hubs.requireTask(f.task.id).task.columnId).toBe('backlog');
    const replaced = await set.execute({ column_id: 'done', reason: 'The work is complete.' }, f.exec()) as Record<string, unknown>;
    expect(replaced.recorded).toMatchObject({ columnId: 'done', reason: 'The work is complete.' });
    const cleared = await set.execute({}, f.exec()) as Record<string, unknown>;
    expect(cleared.recorded).toBeNull();
    expect(cleared.armed).toBe(false);
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toBeUndefined();
    expect(f.sessions.sent).toEqual([]);
  });

  it('rejects a declaration without a usable reason and keeps the previous one', async () => {
    const f = await setup();
    const set = f.named('set_next_transition');
    await set.execute({ column_id: 'plan', reason: 'The work needs a plan.' }, f.exec());
    await expect(set.execute({ column_id: 'done' }, f.exec())).rejects.toThrowError(/requires a reason/);
    await expect(set.execute({ column_id: 'done', reason: '   ' }, f.exec())).rejects.toThrowError(/nonempty/);
    await expect(set.execute({ column_id: 'done', reason: 'a'.repeat(201) }, f.exec())).rejects.toThrowError(/200 characters or fewer/);
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'plan', reason: 'The work needs a plan.' });
    expect(f.app.hubs.requireTask(f.task.id).task.columnId).toBe('backlog');
    expect(f.sessions.sent).toEqual([]);
  });

  it('rejects a target the stage does not configure and keeps the recording', async () => {
    const f = await setup();
    const set = f.named('set_next_transition');
    await set.execute({ column_id: 'plan', reason: 'The work needs a plan.' }, f.exec());
    await expect(set.execute({ column_id: 'backlog', reason: 'Round trip.' }, f.exec())).rejects.toMatchObject({ code: 'INVALID_TARGET' });
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'plan' });
  });

  it('fails closed rather than treating the exception flag as proof of an admissible turn', async () => {
    const f = await setup(BRANCHED_WORKFLOW + '  - id: extra\n    label: Extra\n');
    const set = f.named('set_next_transition');
    await set.execute({ column_id: 'plan', reason: 'A plan is needed.' }, f.exec());
    await expect(set.execute({ column_id: 'extra', reason: 'Go back.' }, f.exec())).rejects.toMatchObject({ code: 'TRANSITION_NOT_ALLOWED' });
    await expect(set.execute({ column_id: 'extra', reason: 'Go back.', exception: true }, f.exec()))
      .rejects.toMatchObject({ code: 'EXCEPTION_TURN_UNAVAILABLE' });
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'plan' });
  });

  it('reports a stage that configures no transitions', async () => {
    const f = await setup();
    const listed = await f.named('list_allowed_transitions').execute({ task_id: f.task.id }, f.exec()) as Record<string, unknown>;
    expect(listed.configured).toBe(true);
    await f.app.command({ type: 'task.recordTransition', taskId: f.task.id, columnId: 'plan', reason: 'The work needs a plan.' });
    await f.app.command({ type: 'task.move', taskId: f.task.id, columnId: 'plan' });
    const afterMove = await f.named('list_allowed_transitions').execute({ task_id: f.task.id }, f.exec()) as Record<string, unknown>;
    expect(afterMove).toMatchObject({ stage: { columnId: 'plan' }, configured: false, recorded: null });
    expect(afterMove.targets).toEqual([]);
    await expect(f.named('set_next_transition').execute({ column_id: 'done', reason: 'Done.' }, f.exec()))
      .rejects.toMatchObject({ code: 'TRANSITIONS_NOT_CONFIGURED' });
  });

  it('records only the task that owns the calling conversation', async () => {
    const f = await setup();
    const other = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Other', description: '' });
    await expect(f.named('set_next_transition').execute({ task_id: other.id, column_id: 'plan', reason: 'Route the other task.' }, f.exec()))
      .rejects.toMatchObject({ code: 'TASK_SCOPE_NOT_ACCEPTED' });
    expect(f.app.hubs.requireTask(other.id).task.recordedTransition).toBeUndefined();
    const own = await f.named('set_next_transition').execute({ column_id: 'plan', reason: 'The work needs a plan.' }, f.exec()) as Record<string, unknown>;
    expect(own.taskId).toBe(f.task.id);
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'plan' });
  });

  it('requires a task conversation for the write and reads another task when asked', async () => {
    const f = await setup();
    const ordinary = f.exec('ordinary-session');
    await expect(f.named('set_next_transition').execute({ column_id: 'plan', reason: 'Nowhere to route.' }, ordinary))
      .rejects.toMatchObject({ code: 'MISSING_TASK_CONTEXT' });
    const explicit = await f.named('list_allowed_transitions').execute({ task_id: f.task.id }, ordinary) as Record<string, unknown>;
    expect(explicit.taskId).toBe(f.task.id);
  });

  it('depends only on the routing port', async () => {
    const workflow: Workflow = {
      name: 'Flow', initialColumnId: 'backlog', groups: [],
      columns: [{ id: 'backlog', name: 'Backlog', allowedTransitions: [{ to: 'plan', when: 'Plan needed.' }] }, { id: 'plan', name: 'Plan' }],
    };
    const board: Board = { id: 'board', name: 'Board', workflowYaml: '', workflow, createdAt: now, updatedAt: now };
    const task: HubTask = {
      id: 'task', boardId: 'board', projectId: 'project', title: 'Task', description: '', columnId: 'backlog', position: 0,
      sessionIds: ['s1'], closedSessionIds: [], effectiveCwd: '/repo', worktree: null, operation: null, createdAt: now, updatedAt: now,
    };
    const project: Project = { id: 'project', projectKey: 'project', name: 'Project', projectPath: '/repo' };
    const located = (): LocatedTask => ({ hubId: 'hub', hub: {} as HubState, board, project, task });
    const writes: Array<{ taskId: string; write: unknown }> = [];
    const port: TaskRoutingPort = {
      locator: { bySession: sessionId => sessionId === 's1' ? located() : undefined, viewBySession: sessionId => sessionId === 's1' ? located() : undefined },
      hubs: { findTask: taskId => taskId === 'task' ? located() : undefined, findTaskView: taskId => taskId === 'task' ? located() : undefined },
      recordTransition: async (taskId, write) => { writes.push({ taskId, write }); return located(); },
    };
    const tools = transitionTools(port);
    const set = tools.find(value => value.name === 'set_next_transition')!;
    const exec = { signal: new AbortController().signal, agent: { id: 's1' }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext;
    const value = await set.execute({ column_id: 'plan', reason: 'The work needs a plan.' }, exec) as Record<string, unknown>;
    expect(value.taskId).toBe('task');
    expect(writes).toEqual([{ taskId: 'task', write: { columnId: 'plan', reason: 'The work needs a plan.' } }]);
    await set.execute({ column_id: 'plan', reason: 'The work needs a plan.', parameters: { pipeline: 'ci' } }, exec);
    expect(writes[1]).toEqual({ taskId: 'task', write: { columnId: 'plan', reason: 'The work needs a plan.', parameters: { pipeline: 'ci' } } });
  });
});

const DESCRIBED_WORKFLOW = [
  'name: Described',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    description: Owns intake.',
  '    allowed_transitions:',
  '      - to: plan',
  '        when: Intake is complete.',
  '  - id: plan',
  '    label: Plan',
  '    description: Owns the plan.',
  '    on_enter_prompt: SECRET INSTRUCTION',
  '  - id: done',
  '    label: Done',
  '',
].join(String.fromCharCode(10));

describe('transition discovery describes each stage', () => {
  it('reports the kind and responsibility of the stage and of every target', async () => {
    const f = await setup(DESCRIBED_WORKFLOW);
    const value = await f.named('list_allowed_transitions').execute({}, f.exec()) as Record<string, unknown>;
    expect(value.stage).toEqual({ columnId: 'backlog', name: 'Backlog', kind: 'no-instruction', responsibility: 'Owns intake.' });
    expect(value.targets).toEqual([{ columnId: 'plan', name: 'Plan', kind: 'agent-instruction', responsibility: 'Owns the plan.', when: 'Intake is complete.' }]);
  });

  it('describes an explicitly requested destination without claiming it is configured', async () => {
    const f = await setup(DESCRIBED_WORKFLOW);
    const list = f.named('list_allowed_transitions');
    const described = await list.execute({ destination_id: 'plan' }, f.exec()) as Record<string, unknown>;
    expect(described.requestedDestination).toMatchObject({ columnId: 'plan', kind: 'agent-instruction', responsibility: 'Owns the plan.' });
    const bare = await list.execute({ destination_id: 'done' }, f.exec()) as { requestedDestination: Record<string, unknown>; targets: Array<{ columnId: string }> };
    expect(bare.requestedDestination).toMatchObject({ columnId: 'done', kind: 'no-instruction' });
    expect(bare.requestedDestination).not.toHaveProperty('responsibility');
    expect(bare.targets.map(target => target.columnId)).toEqual(['plan']);
  });

  it('never reports an entry instruction', async () => {
    const f = await setup(DESCRIBED_WORKFLOW);
    const value = await f.named('list_allowed_transitions').execute({ destination_id: 'plan' }, f.exec());
    expect(JSON.stringify(value)).not.toContain('SECRET INSTRUCTION');
  });
});

describe('agent-declared transition reason limit', () => {
  it('accepts a reason of exactly 200 characters', async () => {
    const f = await setup();
    const reason = 'r'.repeat(200);
    const declared = await f.named('set_next_transition').execute({ column_id: 'plan', reason }, f.exec()) as Record<string, unknown>;
    expect(declared.recorded).toMatchObject({ columnId: 'plan', reason });
  });

  it('rejects 201 characters with an error that states the limit and keeps the recording', async () => {
    const f = await setup();
    const set = f.named('set_next_transition');
    await set.execute({ column_id: 'plan', reason: 'The work needs a plan.' }, f.exec());
    await expect(set.execute({ column_id: 'done', reason: 'r'.repeat(201) }, f.exec())).rejects.toMatchObject({
      code: 'TRANSITION_REASON_TOO_LONG', message: 'A transition reason must be 200 characters or fewer.',
    });
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'plan', reason: 'The work needs a plan.' });
  });

  it('applies the limit to an exceptional declaration before anything else about the exception', async () => {
    const f = await setup(BRANCHED_WORKFLOW + '  - id: extra\n    label: Extra\n');
    await expect(f.named('set_next_transition').execute({ column_id: 'extra', reason: 'r'.repeat(201), exception: true }, f.exec()))
      .rejects.toMatchObject({ code: 'TRANSITION_REASON_TOO_LONG' });
  });

  it('refuses a reason without a destination and keeps the recording', async () => {
    const f = await setup();
    const set = f.named('set_next_transition');
    await set.execute({ column_id: 'plan', reason: 'The work needs a plan.' }, f.exec());
    // A reason justifies a destination: without one the call is a malformed
    // declaration, not the empty clear, so it must not erase the recording.
    await expect(set.execute({ reason: 'A declaration fragment.' }, f.exec())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(set.execute({ reason: '   ' }, f.exec())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(set.execute({ reason: 'r'.repeat(201) }, f.exec())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'plan' });
    // The intentional empty clear still clears, and a valid declaration still records.
    expect((await set.execute({}, f.exec()) as Record<string, unknown>).recorded).toBeNull();
    expect((await set.execute({ column_id: 'done', reason: 'The work is complete.' }, f.exec()) as Record<string, unknown>).recorded).toMatchObject({ columnId: 'done' });
  });

  it('refuses parameters and a supplied exception flag without a destination and keeps the recording', async () => {
    const f = await setup(BRANCHED_WORKFLOW + '  - id: extra\n    label: Extra\n');
    const set = f.named('set_next_transition');
    await set.execute({ column_id: 'plan', reason: 'The work needs a plan.' }, f.exec());
    await expect(set.execute({ parameters: { tone: 'brief' } }, f.exec())).rejects.toMatchObject({ code: 'INVALID_PARAMETERS' });
    // The presence of the field decides, not its value: a supplied false is still a
    // declaration fragment, so it cannot erase the route as the empty clear would.
    for (const exception of [true, false]) {
      await expect(set.execute({ exception }, f.exec())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'plan' });
    }
    // An explicit false with a destination still follows the ordinary declaration path.
    await set.execute({ column_id: 'done', reason: 'Ship it.', exception: false }, f.exec());
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'done' });
    // The empty call remains the intentional clear.
    await set.execute({}, f.exec());
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toBeUndefined();
  });

  it('states the limit in the tool description and in the reason parameter', async () => {
    const f = await setup();
    const definition = f.named('set_next_transition');
    expect(definition.description).toContain('at most 200 characters');
    expect(JSON.stringify(definition.parameters)).toContain('Required with a destination, nonblank, and at most 200 characters');
  });

  it('states the non-owner rule and still records a non-owner declaration', async () => {
    const ownedWorkflow = [
      'name: Owned',
      'initial_column: design',
      'agents:',
      '  - id: designer',
      '    name: UX Design',
      'columns:',
      '  - id: design',
      '    label: Design',
      '    agent: designer',
      '    on_enter_prompt: Design it.',
      '    allowed_transitions:',
      '      - to: plan',
      '        when: The design is ready.',
      '  - id: plan',
      '    label: Plan',
      '',
    ].join(String.fromCharCode(10));
    const f = await fixture();
    active.push(f);
    await f.store.saveBoardWorkflow(f.board.id, ownedWorkflow);
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Owned route', description: '' });
    await f.app.conversationForAgent(task.id, 'designer');
    const set = productToolDefinitions(f.app).find(value => value.name === 'set_next_transition')!;
    expect(set.description).toContain('does not own the current stage keeps answering normally');
    expect(set.description).toContain('does not refuse such a declaration');
    const current = f.store.requireTask(task.id);
    const mainSession = current.sessionIds.find(sessionId => current.sessionRoles?.[sessionId] === undefined)!;
    const exec = { signal: new AbortController().signal, agent: { id: mainSession }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext;
    await set.execute({ column_id: 'plan', reason: 'The design is ready.' }, exec);
    expect(f.app.hubs.requireTask(task.id).task.recordedTransition).toMatchObject({ columnId: 'plan', reason: 'The design is ready.' });
  });

  it('leaves the stored ceiling to reasons the host composes', async () => {
    const f = await setup();
    await f.app.command({ type: 'task.recordTransition', taskId: f.task.id, columnId: 'plan', reason: 'r'.repeat(500) });
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'plan', reason: 'r'.repeat(500) });
  });
});

describe('parameterized transition targets', () => {
  it('reports the declared parameters of every target that declares them', async () => {
    const f = await setup(PARAMETERIZED_WORKFLOW);
    const value = await f.named('list_allowed_transitions').execute({}, f.exec()) as Record<string, unknown>;
    expect(value.targets).toEqual([{ columnId: 'wait', name: 'Wait', kind: 'scripted', parameters: [{ name: 'pipeline', description: 'CI workflow' }] }]);
  });

  it('inspects an explicitly requested destination without adding it to configured targets', async () => {
    const f = await setup(PARAMETERIZED_WORKFLOW.replace('      - to: wait', '      - to: done'));
    const list = f.named('list_allowed_transitions');
    const value = await list.execute({ destination_id: 'wait' }, f.exec()) as Record<string, unknown>;
    expect(value.targets).toEqual([{ columnId: 'done', name: 'Done', kind: 'no-instruction' }]);
    expect(value.requestedDestination).toEqual({ columnId: 'wait', name: 'Wait', kind: 'scripted', parameters: [{ name: 'pipeline', description: 'CI workflow' }] });
    expect(JSON.stringify(value)).not.toContain('echo ok');
    await expect(list.execute({ destination_id: 'missing' }, f.exec())).rejects.toMatchObject({ code: 'INVALID_TARGET' });
  });

  it('resolves requested destinations only on the task board', async () => {
    const f = await setup(PARAMETERIZED_WORKFLOW);
    const other = await f.store.addBoard('Other');
    await f.store.saveBoardWorkflow(other.id, 'name: Other\ninitial_column: foreign\ncolumns:\n  - id: foreign\n    label: Foreign\n');
    const list = f.named('list_allowed_transitions');
    await expect(list.execute({ task_id: f.task.id, destination_id: 'foreign' }, f.exec())).rejects.toMatchObject({ code: 'INVALID_TARGET' });
  });

  it('records every declared value and echoes the recorded set', async () => {
    const f = await setup(PARAMETERIZED_WORKFLOW);
    const value = await f.named('set_next_transition').execute({ column_id: 'wait', reason: 'Monitor the CI workflow.', parameters: { pipeline: 'ci-main' } }, f.exec()) as Record<string, unknown>;
    expect(value.recorded).toMatchObject({ columnId: 'wait', fromColumnId: 'backlog', parameters: { pipeline: 'ci-main' } });
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ parameters: { pipeline: 'ci-main' } });
    expect(f.app.hubs.requireTask(f.task.id).task.columnId).toBe('backlog');
  });

  it('rejects a missing, unknown, empty, or undeclared value set and keeps the recording', async () => {
    const f = await setup(PARAMETERIZED_WORKFLOW);
    const set = f.named('set_next_transition');
    await set.execute({ column_id: 'wait', reason: 'Monitor.', parameters: { pipeline: 'ci-main' } }, f.exec());
    await expect(set.execute({ column_id: 'wait', reason: 'Monitor.', parameters: {} }, f.exec())).rejects.toThrow(/Missing required parameter: pipeline/);
    await expect(set.execute({ column_id: 'wait', reason: 'Monitor.', parameters: { pipeline: 'ci', app: 'checkout' } }, f.exec())).rejects.toThrow(/Undeclared parameter: app/);
    await expect(set.execute({ column_id: 'wait', reason: 'Monitor.', parameters: { pipeline: '' } }, f.exec())).rejects.toThrow(/Missing required parameter: pipeline/);
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ parameters: { pipeline: 'ci-main' } });
    expect(f.app.hubs.requireTask(f.task.id).task.columnId).toBe('backlog');
  });

  it('rejects any value set for a target that declares none', async () => {
    const f = await setup();
    await expect(f.named('set_next_transition').execute({ column_id: 'done', reason: 'Done.', parameters: { pipeline: 'ci' } }, f.exec()))
      .rejects.toThrow(/declares no parameters/);
    await expect(f.named('set_next_transition').execute({ column_id: 'done', reason: 'Done.', parameters: {} }, f.exec()))
      .rejects.toThrow(/declares no parameters/);
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toBeUndefined();
  });

  it('rejects parameters without a destination and keeps the recording', async () => {
    const f = await setup(PARAMETERIZED_WORKFLOW);
    const set = f.named('set_next_transition');
    await set.execute({ column_id: 'wait', reason: 'Monitor.', parameters: { pipeline: 'ci-main' } }, f.exec());
    await expect(set.execute({ parameters: { pipeline: 'ci-other' } }, f.exec())).rejects.toThrow(/Parameters require a destination stage/);
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toMatchObject({ columnId: 'wait', parameters: { pipeline: 'ci-main' } });
  });
});

describe('decision stage transition tools', () => {
  const GATED_WORKFLOW = [
    'name: Gated',
    'initial_column: backlog',
    'columns:',
    '  - id: backlog',
    '    label: Backlog',
    '  - id: gate',
    '    label: Gate',
    '    decision:',
    '      question: Proceed?',
    '      options:',
    '        - id: ship',
    '          title: Ship it',
    '          to: done',
    '  - id: done',
    '    label: Done',
    '',
  ].join(String.fromCharCode(10));

  async function gated() {
    const f = await setup(GATED_WORKFLOW);
    await f.app.command({ type: 'task.move', taskId: f.task.id, columnId: 'gate' });
    return f;
  }

  it('reports the routing owner and the gate options without a declarable target', async () => {
    const f = await gated();
    const value = await f.named('list_allowed_transitions').execute({}, f.exec()) as Record<string, unknown>;
    expect(value).toMatchObject({ stage: { columnId: 'gate' }, routingOwner: 'decision', declarable: false, configured: false, armed: false, recorded: null, targets: [] });
    expect(value.defaultColumnId).toBeUndefined();
    expect(value.decision).toEqual({ question: 'Proceed?', answeredBy: 'person', options: [{ id: 'ship', title: 'Ship it', to: 'done' }] });
  });

  it('refuses an ordinary and an exceptional declaration from the gate', async () => {
    const f = await gated();
    const set = f.named('set_next_transition');
    await expect(set.execute({ column_id: 'done', reason: 'Ship it.' }, f.exec())).rejects.toThrow(/decision gate/i);
    await expect(set.execute({ column_id: 'backlog', reason: 'Back.', exception: true }, f.exec())).rejects.toThrow(/decision gate/i);
    expect(f.app.hubs.requireTask(f.task.id).task.recordedTransition).toBeUndefined();
    expect(f.app.hubs.requireTask(f.task.id).task.columnId).toBe('gate');
  });
});
