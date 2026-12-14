import { describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { InterCardMessaging } from '../../src/host/inter-card-messaging.js';
import { messageTools, type StandaloneMessageAccess } from '../../src/host/tools/messages.js';
import { createTaskMessageDelivery } from '../../src/host/task-message-delivery.js';
import { createTaskMessage, TASK_MESSAGE_SOURCE_KIND } from '../../src/host/task-message.js';
import { deliveryRecorded } from '../../src/host/plugin-message-delivery.js';
import { fakeLocatedTask } from './helpers.js';

function execution(id: string, callId = 'call-1'): ToolRunContext {
  return { signal: new AbortController().signal, agent: { id }, callId, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext;
}

function tool(tools: ToolDefinition[], name: string): ToolDefinition {
  const definition = tools.find(candidate => candidate.name === name);
  if (definition === undefined) throw new Error('Missing tool ' + name);
  return definition;
}

function fixture(input: { targetHubId?: string; targetOpen?: string[]; agents?: readonly string[]; stageAgents?: Record<string, string>; roles?: Record<string, { agent: string }>; columnId?: string; current?: () => { columnId?: string; sessionIds?: string[] } } = {}) {
  const opens = (): string[] => input.current?.().sessionIds ?? input.targetOpen ?? ['target-session'];
  let preparedSession: string | undefined;
  const target = () => fakeLocatedTask({
    taskId: 'target', title: 'Target', hubId: input.targetHubId ?? 'hub',
    open: preparedSession === undefined ? opens() : [...opens(), preparedSession],
    ...(input.agents === undefined ? {} : { agents: input.agents }),
    ...(input.stageAgents === undefined ? {} : { stageAgents: input.stageAgents }),
    ...(input.roles === undefined ? {} : { roles: input.roles }),
    ...(input.current?.().columnId === undefined ? {} : { columnId: input.current!().columnId }),
  });
  // The native seam resolves and dedupes first, then awaits verify and runs the
  // synchronous recipient check immediately before steering.
  const delivery = { deliver: vi.fn(async (_sessionId: string, value: { verify?: () => Promise<void>; assertCurrent?: () => void }) => { await value.verify?.(); value.assertCurrent?.(); }) };
  const prepare = vi.fn(async (_id: string, admit?: () => Promise<void>) => {
    await admit?.();
    preparedSession = 'prepared-session';
    return { sessionId: 'prepared-session', createdConversation: true };
  });
  const agentConversation = vi.fn(async () => 'agent-session');
  const prepareAgent = vi.fn(async () => {
    const open = (input.targetOpen ?? []).find(id => input.roles?.[id]?.agent !== undefined);
    return { sessionId: open ?? 'agent-session', createdConversation: open === undefined };
  });
  const service = new InterCardMessaging({
    locateBySession: () => undefined,
    locate: id => id === 'target' ? target() : undefined,
    prepare,
    hold: vi.fn(async () => {}),
    agentConversation,
    prepareAgent,
    delivery,
  });
  const authorize = vi.fn(async (_caller: string, targetId: string) => targetId === 'target' ? { hubId: 'hub', hubName: 'Hub' } : undefined);
  const executable = vi.fn<StandaloneMessageAccess['executable']>(() => send);
  const access: StandaloneMessageAccess = { hasTask: () => false, authorize, executable, currentHub: (_caller, target) => target === 'target' ? 'hub' : undefined };
  const send = tool(messageTools(service, access), 'send_task_message');
  return { send, delivery, prepare, prepareAgent, authorize, executable };
}

const PRINCIPAL_STANDALONE = {
  agents: ['principal'] as const,
  stageAgents: { todo: 'principal' },
  roles: { 'principal-session': { agent: 'principal' } },
  targetOpen: ['target-main', 'principal-session'],
};

describe('send_task_message from a standalone DSH chat', () => {
  it('delivers exactly once to the explicitly addressed task with the real sender identity', async () => {
    const f = fixture();
    const value = await f.send.execute({ task_id: 'target', message: 'Please check the handoff.' }, execution('standalone-session')) as { delivered: boolean; senderTaskId?: string; target: { sessionId: string } };
    expect(value.delivered).toBe(true);
    expect(value.senderTaskId).toBeUndefined();
    expect(value.target.sessionId).toBe('target-session');
    expect(f.delivery.deliver).toHaveBeenCalledTimes(1);
    const [sessionId, delivery] = f.delivery.deliver.mock.calls[0] as [string, { senderTaskId?: string; senderKind?: string; text: string; summary: string }];
    expect(sessionId).toBe('target-session');
    expect(delivery.senderTaskId).toBeUndefined();
    expect(delivery.senderKind).toBe('standalone');
    expect(delivery.text).toContain('standalone DSH agent conversation (session standalone-session)');
    expect(delivery.text).toContain('no task to reply to');
  });

  it('prepares a target that needs its first conversation and reports what it created', async () => {
    const f = fixture({ targetOpen: [] });
    const value = await f.send.execute({ task_id: 'target', message: 'Hello' }, execution('standalone-session')) as { target: { sessionId: string }; createdConversation: boolean };
    expect(f.prepare).toHaveBeenCalledTimes(1);
    expect(value.createdConversation).toBe(true);
    expect(value.target.sessionId).toBe('prepared-session');
  });

  it('rechecks authorization at the final awaited edge and refuses with zero deliveries', async () => {
    const target = fakeLocatedTask({ taskId: 'target', title: 'Target', open: ['target-session'] });
    const steer = vi.fn();
    // The native seam awaits verify and runs the recipient check before steering.
    const delivery = { deliver: vi.fn(async (_sessionId: string, value: { verify?: () => Promise<void>; assertCurrent?: () => void }) => { await value.verify?.(); value.assertCurrent?.(); steer(); }) };
    const service = new InterCardMessaging({
      locateBySession: () => undefined,
      locate: id => id === 'target' ? target : undefined,
      prepare: vi.fn(async () => ({ sessionId: 'prepared-session', createdConversation: true })),
      hold: vi.fn(async () => {}),
      agentConversation: vi.fn(async () => 'agent-session'),
      delivery,
    });
    await expect(service.send({
      senderSessionId: 'standalone-session', targetTaskId: 'target',
      standalone: { hubId: 'hub', hubName: 'Hub' }, body: 'Hello', callId: 'call-revoked',
      reauthorize: vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
    })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(delivery.deliver).toHaveBeenCalledTimes(1);
    expect(steer).not.toHaveBeenCalled();
  });

  it('refuses a sender whose workspace affiliation changes after the awaited delivery guard', async () => {
    const target = fakeLocatedTask({ taskId: 'target', title: 'Target', open: ['target-session'] });
    const steer = vi.fn();
    let inDelivery = false;
    let hub: string | undefined = 'hub';
    const service = new InterCardMessaging({
      locateBySession: () => undefined,
      locate: id => id === 'target' ? target : undefined,
      prepare: async () => { throw new Error('Already open'); },
      hold: async () => {},
      agentConversation: async () => { throw new Error('Not a specialist'); },
      delivery: createTaskMessageDelivery({
        resolveAgent: async id => ({ id }) as never,
        pending: () => false,
        events: async () => { inDelivery = true; return []; },
        steer,
      }),
    });
    const send = tool(messageTools(service, {
      hasTask: () => false,
      executable: () => send,
      authorize: async () => ({ hubId: 'hub', hubName: 'Hub' }),
      currentHub: () => {
        // Publish revocation after the asynchronous verification reads the grant,
        // but before native delivery resumes to perform its synchronous check.
        if (inDelivery) queueMicrotask(() => { hub = undefined; });
        return hub;
      },
    }), 'send_task_message');
    await expect(send.execute({ task_id: 'target', message: 'Hello' }, execution('standalone-session')))
      .rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED', message: 'This standalone conversation no longer has access to the target Hub.' });
    expect(inDelivery).toBe(true);
    expect(steer).not.toHaveBeenCalled();
  });

  it('refuses a replaced specialist through the exact open resolver before steering', async () => {
    const target = fakeLocatedTask({ taskId: 'target', title: 'Target', open: ['main', 'old-specialist'], roles: { 'old-specialist': { agent: 'reviewer' } }, agents: ['reviewer'] });
    const steer = vi.fn();
    const delivery = { deliver: vi.fn(async (_sessionId: string, value: { verify?: () => Promise<void>; assertCurrent?: () => void }) => { await value.verify?.(); value.assertCurrent?.(); steer(); }) };
    const service = new InterCardMessaging({
      locateBySession: () => undefined,
      locate: id => id === 'target' ? target : undefined,
      prepare: vi.fn(async () => ({ sessionId: 'prepared-session', createdConversation: true })),
      hold: vi.fn(async () => {}),
      agentConversation: vi.fn(async () => 'old-specialist'),
      // Selection would now run a different open conversation.
      currentAgentConversation: () => 'new-specialist',
      delivery,
    });
    await expect(service.send({
      senderSessionId: 'standalone-session', targetTaskId: 'target', agent: 'reviewer',
      standalone: { hubId: 'hub', hubName: 'Hub' }, body: 'Hello', callId: 'call-replaced',
    })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(steer).not.toHaveBeenCalled();
  });

  it('does not prepare a cold target when the tool is restricted during access verification', async () => {
    const f = fixture({ targetOpen: [] });
    f.authorize.mockImplementationOnce(async () => {
      f.executable.mockReturnValue(undefined);
      return { hubId: 'hub', hubName: 'Hub' };
    });
    await expect(f.send.execute({ task_id: 'target', message: 'Hello' }, execution('standalone-session')))
      .rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.delivery.deliver).not.toHaveBeenCalled();
  });

  it('refuses an unauthorized target before preparing or delivering anything', async () => {
    const f = fixture();
    await expect(f.send.execute({ task_id: 'other', message: 'Hello' }, execution('standalone-session'))).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.delivery.deliver).not.toHaveBeenCalled();
  });

  it('requires an explicit target and refuses a stage address before any side effect', async () => {
    const f = fixture();
    await expect(f.send.execute({ message: 'Hello' }, execution('standalone-session'))).rejects.toMatchObject({ code: 'STANDALONE_TARGET_REQUIRED' });
    await expect(f.send.execute({ task_id: 'target', deliver_at: 'review', message: 'Hello' }, execution('standalone-session'))).rejects.toMatchObject({ code: 'STANDALONE_STAGE_ADDRESS' });
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.delivery.deliver).not.toHaveBeenCalled();
  });

  it('delivers an unaddressed message to the conversation that owns the target stage', async () => {
    const f = fixture(PRINCIPAL_STANDALONE);
    const value = await f.send.execute({ task_id: 'target', message: 'Continue.' }, execution('standalone-session')) as { delivered: boolean; target: { sessionId: string } };
    expect(value.delivered).toBe(true);
    expect(value.target.sessionId).toBe('principal-session');
    expect(f.delivery.deliver.mock.calls.map(call => call[0])).toEqual(['principal-session']);
    expect(f.prepareAgent).toHaveBeenCalledWith('target', 'principal', expect.any(Function));
    expect(f.prepare).not.toHaveBeenCalled();
  });

  it('addresses the main conversation explicitly during an agent stage', async () => {
    const f = fixture(PRINCIPAL_STANDALONE);
    const value = await f.send.execute({ task_id: 'target', message: 'Hi main.', agent: 'main' }, execution('standalone-session')) as { target: { sessionId: string } };
    expect(value.target.sessionId).toBe('target-main');
    expect(f.delivery.deliver.mock.calls.map(call => call[0])).toEqual(['target-main']);
  });

  it('refuses an unaddressed send when the target stage changes before delivery', async () => {
    let columnId = 'todo';
    const f = fixture({ ...PRINCIPAL_STANDALONE, current: () => ({ columnId, sessionIds: ['target-main', 'principal-session'] }) });
    // The stage moves to one without an agent while the delivery is being resolved.
    f.prepareAgent.mockImplementation(async () => {
      columnId = 'plan';
      return { sessionId: 'principal-session', createdConversation: false };
    });
    await expect(f.send.execute({ task_id: 'target', message: 'Hi' }, execution('standalone-session')))
      .rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(f.delivery.deliver).toHaveBeenCalledTimes(1);
  });

  it('keeps a card sender on the existing card path', async () => {
    const sender = fakeLocatedTask({ taskId: 'sender', title: 'Sender', open: ['task-session'] });
    const target = fakeLocatedTask({ taskId: 'target', title: 'Target', open: ['target-session'] });
    const delivery = { deliver: vi.fn(async () => {}) };
    const service = new InterCardMessaging({
      locateBySession: id => id === 'task-session' ? sender : undefined,
      locate: id => id === 'target' ? target : id === 'sender' ? sender : undefined,
      prepare: async () => ({ sessionId: 'prepared', createdConversation: true }),
      hold: vi.fn(async () => {}),
      agentConversation: vi.fn(async () => 'agent-session'),
      delivery,
    });
    const access: StandaloneMessageAccess = { hasTask: () => true, authorize: vi.fn(async () => undefined), executable: () => undefined, currentHub: () => undefined };
    const send = tool(messageTools(service, access), 'send_task_message');
    const value = await send.execute({ task_id: 'target', message: 'Hello' }, execution('task-session')) as { senderTaskId?: string };
    expect(value.senderTaskId).toBe('sender');
    expect(access.authorize).not.toHaveBeenCalled();
  });
});

describe('standalone delivery deduplication', () => {
  it('keeps one admission across simultaneous retries and recipient replacement, including a fresh service', async () => {
    let open = ['initial'];
    const logs = new Map<string, unknown[]>();
    const steer = vi.fn((agent: { id: string }, message: unknown) => {
      logs.set(agent.id, [...(logs.get(agent.id) ?? []), { type: 'user/message', data: message }]);
    });
    const make = () => new InterCardMessaging({
      locateBySession: () => undefined,
      locate: () => fakeLocatedTask({ taskId: 'target', title: 'Target', open, closed: open[0] === 'initial' ? [] : ['initial'] }),
      prepare: async () => { throw new Error('Already open'); },
      agentConversation: async () => { throw new Error('Not a specialist'); },
      hold: async () => {},
      recordedDelivery: async (sessions, id) => sessions.find(session => deliveryRecorded(logs.get(session) ?? [], TASK_MESSAGE_SOURCE_KIND, id)),
      delivery: createTaskMessageDelivery({
        resolveAgent: async id => ({ id }) as never,
        pending: () => false, events: async id => logs.get(id) ?? [], steer,
      }),
    });
    const input = { senderSessionId: 'standalone', targetTaskId: 'target', standalone: { hubId: 'hub', hubName: 'Hub' }, body: 'Hello', callId: 'same-call', reauthorize: async () => true };
    const service = make();
    const [first, concurrent] = await Promise.all([service.send(input), service.send(input)]);
    expect(concurrent).toEqual(first);
    open = ['replacement'];
    expect((await service.send(input)).target.sessionId).toBe('initial');
    expect((await make().send(input)).target.sessionId).toBe('initial');
    expect(steer).toHaveBeenCalledTimes(1);
    expect(logs.has('replacement')).toBe(false);
  });

  it('steers the same delivery identity at most once', async () => {
    let events: unknown[] = [];
    const delivered: string[] = [];
    const delivery = createTaskMessageDelivery({
      resolveAgent: async () => ({ inbox: { nextTurn: [], nextStep: [] } }) as never,
      pending: () => false,
      events: async () => events,
      steer: (_agent, message) => {
        delivered.push(String((message.source as { requestId?: string }).requestId));
        events = [...events, { type: 'user/message', data: message }];
      },
    });
    const record = {
      requestId: 'task-message:standalone-session:call-1',
      senderSessionId: 'standalone-session',
      senderKind: 'standalone' as const,
      text: 'hello',
      summary: 'Task message from a standalone DSH agent',
    };
    const message = createTaskMessage(record);
    expect(message.source).toMatchObject({ kind: 'task-message', senderKind: 'standalone', senderSessionId: 'standalone-session' });
    await delivery.deliver('target-session', record);
    await delivery.deliver('target-session', record);
    expect(delivered).toEqual(['task-message:standalone-session:call-1']);
  });
});
