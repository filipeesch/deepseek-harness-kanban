import { describe, expect, it, vi } from 'vitest';
import { InterCardMessaging, type InterCardMessagingDeps } from '../../src/host/inter-card-messaging.js';
import type { LocatedTask } from '../../src/host/hub-repository.js';
import type { TaskActivity } from '../../src/shared/types.js';
import { KanbanError } from '../../src/shared/errors.js';
import { createTaskMessageDelivery } from '../../src/host/task-message-delivery.js';
import { fakeLocatedTask } from './helpers.js';

interface SetupOptions {
  hubId?: string;
  targetOpen?: string[];
  activity?: InterCardMessagingDeps['activity'];
  agents?: readonly string[];
  senderRole?: string;
  targetColumn?: string;
  stageAgents?: Record<string, string>;
  targetRoles?: Record<string, { agent: string }>;
  prepareAgent?: InterCardMessagingDeps['prepareAgent'];
  checkDelivery?: boolean;
  senderOpen?: string[];
  senderRoles?: Record<string, { agent: string }>;
}

function setup(options: SetupOptions = {}) {
  let sender = fakeLocatedTask({
    taskId: 'sender', title: 'Sender', open: options.senderOpen ?? ['sender-session'],
    ...(options.agents === undefined ? {} : { agents: options.agents }),
    ...(options.stageAgents === undefined ? {} : { stageAgents: options.stageAgents }),
    ...(options.senderRoles !== undefined ? { roles: options.senderRoles }
      : options.senderRole === undefined ? {} : { roles: { 'sender-session': { agent: options.senderRole } } }),
  });
  const openAgent = (taskId: string, agent: string): string | undefined => {
    const target = targets.get(taskId);
    return target?.task.sessionIds.find(id => !target.task.closedSessionIds.includes(id) && target.task.sessionRoles?.[id]?.agent === agent);
  };
  const targets = new Map<string, LocatedTask>([
    ['sender', sender],
    ['target', fakeLocatedTask({
      taskId: 'target', title: 'Target', open: options.targetOpen ?? [],
      ...(options.agents === undefined ? {} : { agents: options.agents }),
      ...(options.hubId === undefined ? {} : { hubId: options.hubId }),
      ...(options.targetColumn === undefined ? {} : { columnId: options.targetColumn }),
      ...(options.stageAgents === undefined ? {} : { stageAgents: options.stageAgents }),
      ...(options.targetRoles === undefined ? {} : { roles: options.targetRoles }),
    })],
  ]);
  const delivery = { deliver: vi.fn(async (_sessionId: string, value: { verify?: () => Promise<void>; assertCurrent?: () => void }) => {
    if (options.checkDelivery === true) { await value.verify?.(); value.assertCurrent?.(); }
  }) };
  const hold = vi.fn(async (_taskId: string, _message: unknown) => {});
  const prepare = vi.fn(async () => ({ sessionId: 'prepared-session', createdConversation: true, createdWorktree: { path: '/tree', branch: 'target' } }));
  const agentConversation = vi.fn(async (taskId: string, agent: string) => openAgent(taskId, agent) ?? 'agent-session');
  const prepareAgent = options.prepareAgent ?? vi.fn(async (taskId: string, agent: string) => {
    const open = openAgent(taskId, agent);
    return { sessionId: open ?? 'agent-session', createdConversation: open === undefined };
  });
  const service = new InterCardMessaging({
    locateBySession: id => id === 'sender-session' ? sender : undefined,
    locate: id => targets.get(id),
    prepare,
    hold,
    agentConversation,
    prepareAgent,
    delivery,
    ...(options.activity === undefined ? {} : { activity: options.activity }),
  });
  return {
    service, sender, targets, delivery, prepare, prepareAgent, hold, agentConversation,
    setTarget: (next: LocatedTask) => { targets.set('target', next); },
    setSender: (next: LocatedTask) => { sender = next; targets.set('sender', next); },
  };
}

const PRINCIPAL = {
  agents: ['principal'] as const,
  targetRoles: { 'principal-session': { agent: 'principal' } },
  stageAgents: { todo: 'principal' },
};

describe('inter-card messaging service', () => {
  it('delivers to the first open conversation and reports the result', async () => {
    const f = setup({ targetOpen: ['target-session'] });
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Ship it.', callId: 'call-1' });
    expect(result).toEqual({
      delivered: true,
      requestId: 'task-message:sender-session:call-1',
      senderTaskId: 'sender',
      target: {
        taskId: 'target', title: 'Target', sessionId: 'target-session', columnId: 'todo',
        activity: { available: false, running: false, pending: [], queuedPrompts: 0, backgroundCount: 0, settledTurns: [] },
      },
      createdConversation: false,
    });
    expect(f.prepare).not.toHaveBeenCalled();
    const [sessionId, raw] = f.delivery.deliver.mock.calls[0]!;
    const sent = raw as { requestId: string; senderSessionId: string; senderTaskId: string; summary: string; text: string };
    expect(sessionId).toBe('target-session');
    expect(sent).toMatchObject({
      requestId: 'task-message:sender-session:call-1',
      senderSessionId: 'sender-session',
      senderTaskId: 'sender',
      summary: 'Task message from Sender',
    });
    expect(sent.text).toContain('Sender');
    expect(sent.text).toContain('sender');
    expect(sent.text).toContain('Hub');
    expect(sent.text).toContain('Board');
    expect(sent.text).toContain('Ship it.');
  });

  it('reports the target stage and activity at delivery', async () => {
    const running: TaskActivity = { available: true, running: true, pending: ['approval'], queuedPrompts: 0, backgroundCount: 0, settledTurns: [] };
    const activity: InterCardMessagingDeps['activity'] = vi.fn(async () => running);
    const f = setup({ targetOpen: ['target-session'], activity });
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Check the build.', callId: 'call-1' });
    expect(result.target).toMatchObject({
      columnId: 'todo',
      activity: { available: true, running: true, pending: ['approval'] },
    });
    // The target's open conversations are the ones read, never the closed ones.
    expect(activity).toHaveBeenCalledWith(expect.objectContaining({ sessionIds: ['target-session'] }));
  });

  it('delivers even when the target activity cannot be read', async () => {
    const activity: InterCardMessagingDeps['activity'] = vi.fn(async () => { throw new Error('native facts lost'); });
    const f = setup({ targetOpen: ['target-session'], activity });
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Check the build.', callId: 'call-1' });
    expect(result.delivered).toBe(true);
    expect(f.delivery.deliver).toHaveBeenCalledTimes(1);
    expect(result.target.activity).toMatchObject({ available: false, running: false });
  });

  it('prepares the first conversation and reports the created resources', async () => {
    const f = setup();
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Ship it.', callId: 'call-1' });
    expect(f.prepare).toHaveBeenCalledWith('target');
    expect(result).toMatchObject({
      createdConversation: true,
      createdWorktree: { path: '/tree', branch: 'target' },
      target: { sessionId: 'prepared-session' },
    });
    expect(f.delivery.deliver.mock.calls[0]![0]).toBe('prepared-session');
  });

  it('uses a conversation that appeared while the preparation ran', async () => {
    const f = setup();
    f.prepare.mockImplementation(async () => {
      f.setTarget(fakeLocatedTask({ taskId: 'target', title: 'Target', open: ['concurrent'] }));
      return { sessionId: 'prepared-session', createdConversation: true, createdWorktree: { path: '/tree', branch: 'target' } };
    });
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Ship it.', callId: 'call-1' });
    expect(f.delivery.deliver.mock.calls[0]![0]).toBe('concurrent');
    expect(result).toMatchObject({ createdConversation: false, createdWorktree: { path: '/tree', branch: 'target' } });
  });

  it('derives a stable identity from the sending conversation and the call', async () => {
    const f = setup({ targetOpen: ['target-session'] });
    await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'One', callId: 'call-1' });
    await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'One again', callId: 'call-1' });
    await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Two', callId: 'call-2' });
    const ids = f.delivery.deliver.mock.calls.map(call => (call[1] as { requestId: string }).requestId);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).not.toBe(ids[2]);
  });

  it('skips a closed conversation and delivers to the next open one', async () => {
    const f = setup();
    const target = fakeLocatedTask({ taskId: 'target', title: 'Target', open: ['open-2'], closed: ['open-1'] });
    target.task.sessionIds = ['open-1', 'open-2'];
    target.task.closedSessionIds = ['open-1'];
    f.setTarget(target);
    await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Ship it.', callId: 'call-1' });
    expect(f.delivery.deliver.mock.calls[0]![0]).toBe('open-2');
    expect(f.prepare).not.toHaveBeenCalled();
  });

  it('prepares a conversation when every target conversation is closed', async () => {
    const f = setup();
    const target = fakeLocatedTask({ taskId: 'target', title: 'Target', open: ['closed-1'] });
    target.task.sessionIds = ['closed-1'];
    target.task.closedSessionIds = ['closed-1'];
    f.setTarget(target);
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Ship it.', callId: 'call-1' });
    expect(f.prepare).toHaveBeenCalledWith('target');
    expect(result.createdConversation).toBe(true);
    expect(f.delivery.deliver.mock.calls[0]![0]).toBe('prepared-session');
  });

  it('rejects a sender outside a task conversation', async () => {
    const f = setup();
    await expect(f.service.send({ senderSessionId: 'ordinary-session', targetTaskId: 'target', body: 'Hi', callId: 'c' }))
      .rejects.toMatchObject({ code: 'MISSING_TASK_CONTEXT' });
    expect(f.delivery.deliver).not.toHaveBeenCalled();
  });

  it('rejects an empty body', async () => {
    const f = setup({ targetOpen: ['target-session'] });
    await expect(f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: '   ', callId: 'c' }))
      .rejects.toMatchObject({ code: 'EMPTY_MESSAGE' });
    expect(f.delivery.deliver).not.toHaveBeenCalled();
  });

  it('rejects a missing target', async () => {
    const f = setup();
    await expect(f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'missing', body: 'Hi', callId: 'c' }))
      .rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
  });

  it('rejects a target in another Hub', async () => {
    const f = setup({ hubId: 'other', targetOpen: ['target-session'] });
    await expect(f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Hi', callId: 'c' }))
      .rejects.toMatchObject({ code: 'CROSS_HUB_MESSAGE' });
    expect(f.delivery.deliver).not.toHaveBeenCalled();
  });

  it('delivers a message to the sending task main conversation', async () => {
    const f = setup();
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'sender', body: 'Hi', callId: 'c' });
    expect(result).toMatchObject({ delivered: true, target: { taskId: 'sender', sessionId: 'sender-session' } });
    expect(f.delivery.deliver).toHaveBeenCalledTimes(1);
    const [sessionId, raw] = f.delivery.deliver.mock.calls[0]!;
    expect(sessionId).toBe('sender-session');
    expect((raw as { text: string }).text).toContain('main conversation of this task');
  });

  it('addresses an agent of another task and refuses one it does not declare', async () => {
    const f = setup({ targetOpen: ['target-session'], agents: ['designer'] });
    // A reply to a specialist reaches that specialist's conversation on the other task.
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Hi', agent: 'designer', callId: 'c' });
    expect(result).toMatchObject({ delivered: true, target: { sessionId: 'agent-session' } });
    expect(f.prepareAgent).toHaveBeenCalledWith('target', 'designer');
    await expect(f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Hi', agent: 'missing', callId: 'c' }))
      .rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' });
    // A destination stage still addresses only the sending task.
    await expect(f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Hi', deliverAt: 'todo', callId: 'c' }))
      .rejects.toMatchObject({ code: 'CROSS_TASK_ADDRESS' });
  });

  it('names the sending specialist so the reply reaches the conversation that asked', async () => {
    const f = setup({ targetOpen: ['target-session'], agents: ['designer'], senderRole: 'designer' });
    await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Design is done.', callId: 'c' });
    const sent = f.delivery.deliver.mock.calls[0]![1] as { text: string };
    expect(sent.text).toContain('designer conversation of task');
    expect(sent.text).toContain('agent "designer"');
  });

  it('holds a message for a later stage instead of delivering it now', async () => {
    const f = setup();
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'sender', body: 'Design is ready.', deliverAt: 'todo', callId: 'c' });
    expect(result).toMatchObject({ delivered: false, held: { columnId: 'todo' } });
    expect(f.delivery.deliver).not.toHaveBeenCalled();
    expect(f.hold).toHaveBeenCalledTimes(1);
    expect(f.hold.mock.calls[0]![1]).toMatchObject({ fromSessionId: 'sender-session', columnId: 'todo', body: 'Design is ready.' });
  });

  it('refuses a stage the workflow does not define', async () => {
    const f = setup();
    await expect(f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'sender', body: 'Hi', deliverAt: 'missing', callId: 'c' }))
      .rejects.toMatchObject({ code: 'STAGE_NOT_FOUND' });
  });

  it('delivers an unaddressed message to the conversation that owns the target stage', async () => {
    const f = setup({ ...PRINCIPAL, targetOpen: ['target-main', 'principal-session'] });
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Continue the diagnosis.', callId: 'probe' });
    expect(result).toMatchObject({ delivered: true, target: { sessionId: 'principal-session' } });
    expect(f.delivery.deliver.mock.calls.map(call => call[0])).toEqual(['principal-session']);
    expect(f.prepareAgent).toHaveBeenCalledWith('target', 'principal');
    expect(f.delivery.deliver).not.toHaveBeenCalledWith('target-main', expect.anything());
  });

  it('keeps the main conversation for a stage that names no agent', async () => {
    const f = setup({ targetOpen: ['target-session'] });
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Hi', callId: 'c' });
    expect(result).toMatchObject({ delivered: true, target: { sessionId: 'target-session' } });
    expect(f.prepareAgent).not.toHaveBeenCalled();
  });

  it('addresses the main conversation explicitly during an agent stage', async () => {
    const f = setup({ ...PRINCIPAL, targetOpen: ['target-main', 'principal-session'] });
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Hi', agent: 'main', callId: 'c' });
    expect(result).toMatchObject({ delivered: true, target: { sessionId: 'target-main' } });
    expect(f.prepareAgent).not.toHaveBeenCalled();
  });

  it('creates only the agent conversation for an agent stage with no open conversation', async () => {
    const f = setup({ ...PRINCIPAL, targetOpen: [] });
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Start.', callId: 'c' });
    expect(result).toMatchObject({ delivered: true, createdConversation: true, target: { sessionId: 'agent-session' } });
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.delivery.deliver.mock.calls.map(call => call[0])).toEqual(['agent-session']);
  });

  it('refuses an unaddressed send when the target agent preset is unavailable', async () => {
    const unavailable = vi.fn(async () => { throw new KanbanError('AGENT_PRESET_UNAVAILABLE', 'The stage agent preset is not available on this host.'); });
    const f = setup({ ...PRINCIPAL, targetOpen: ['target-main'], prepareAgent: unavailable });
    await expect(f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Hi', callId: 'c' }))
      .rejects.toMatchObject({ code: 'AGENT_PRESET_UNAVAILABLE' });
    expect(f.delivery.deliver).not.toHaveBeenCalled();
    expect(f.prepare).not.toHaveBeenCalled();
  });

  it('refuses an unaddressed send when the target stage changes before delivery', async () => {
    const changed = vi.fn(async () => {
      f.setTarget(fakeLocatedTask({
        taskId: 'target', title: 'Target', open: ['target-main', 'principal-session'],
        agents: ['principal'], roles: { 'principal-session': { agent: 'principal' } }, columnId: 'plan',
      }));
      return { sessionId: 'principal-session', createdConversation: false };
    });
    const f = setup({ ...PRINCIPAL, targetOpen: ['target-main', 'principal-session'], prepareAgent: changed, checkDelivery: true });
    await expect(f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Hi', callId: 'c' }))
      .rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
  });

  it('refuses an unaddressed within-task send when the stage changes before delivery', async () => {
    const changed = vi.fn(async () => {
      f.setSender(fakeLocatedTask({
        taskId: 'sender', title: 'Sender', open: ['sender-session', 'principal-session'],
        agents: ['principal'], stageAgents: { todo: 'principal' }, roles: { 'principal-session': { agent: 'principal' } }, columnId: 'plan',
      }));
      return { sessionId: 'principal-session', createdConversation: false };
    });
    const f = setup({
      agents: ['principal'], stageAgents: { todo: 'principal' },
      senderOpen: ['sender-session', 'principal-session'], senderRoles: { 'principal-session': { agent: 'principal' } },
      checkDelivery: true, prepareAgent: changed,
    });
    await expect(f.service.send({ senderSessionId: 'sender-session', body: 'Hi', callId: 'c' }))
      .rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(f.delivery.deliver).toHaveBeenCalledTimes(1);
  });

  it('honors the within-task stage recheck through the real delivery seam', async () => {
    let sender = fakeLocatedTask({
      taskId: 'sender', title: 'Sender', open: ['sender-session', 'principal-session'],
      agents: ['principal'], stageAgents: { todo: 'principal' }, roles: { 'principal-session': { agent: 'principal' } },
    });
    const steer = vi.fn();
    const service = new InterCardMessaging({
      locateBySession: id => id === 'sender-session' ? sender : undefined,
      locate: () => sender,
      prepare: async () => ({ sessionId: 'sender-session', createdConversation: false }),
      hold: async () => {},
      agentConversation: async () => 'principal-session',
      prepareAgent: async () => {
        sender = fakeLocatedTask({
          taskId: 'sender', title: 'Sender', open: ['sender-session', 'principal-session'],
          agents: ['principal'], stageAgents: { todo: 'principal' }, roles: { 'principal-session': { agent: 'principal' } }, columnId: 'plan',
        });
        return { sessionId: 'principal-session', createdConversation: false };
      },
      delivery: createTaskMessageDelivery({ resolveAgent: async id => ({ id }) as never, pending: () => false, events: async () => [], steer }),
    });
    await expect(service.send({ senderSessionId: 'sender-session', body: 'Hi', callId: 'real-port' }))
      .rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(steer).not.toHaveBeenCalled();
  });

  it('holds a message for the destination stage owner and keeps an explicit main address', async () => {
    const f = setup({ agents: ['principal'], stageAgents: { plan: 'principal' } });
    await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'sender', body: 'For the principal.', deliverAt: 'plan', callId: 'c1' });
    expect(f.hold.mock.calls[0]![1]).toMatchObject({ columnId: 'plan', agent: 'principal', body: 'For the principal.' });
    await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'sender', body: 'For main.', deliverAt: 'plan', agent: 'main', callId: 'c2' });
    expect(f.hold.mock.calls[1]![1]).not.toHaveProperty('agent');
  });

  it('delivers a main reply to the target main conversation during an agent stage', async () => {
    const f = setup({ ...PRINCIPAL, targetOpen: ['target-main', 'principal-session'] });
    const result = await f.service.send({ senderSessionId: 'sender-session', targetTaskId: 'target', body: 'Reply.', agent: 'main', callId: 'reply' });
    expect(result.target.sessionId).toBe('target-main');
    expect(f.delivery.deliver.mock.calls[0]![0]).toBe('target-main');
  });
});
