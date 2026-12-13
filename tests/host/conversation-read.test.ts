import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { productToolDefinitions } from '../../src/host/tools.js';
import { authorizeTranscript, type ConversationAccessPorts } from '../../src/host/conversation-access.js';
import type { ConversationTranscriptPorts } from '../../src/host/tools/conversation.js';
import { conversationAgent } from '../../src/domain/conversation-role.js';
import { fixture } from './helpers.js';

const fixtures: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of fixtures.splice(0)) await f.close(); });

function exec(sessionId: string): ToolRunContext {
  return { signal: new AbortController().signal, agent: { id: sessionId }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext;
}

function user(seq: number, id: string, source: Record<string, unknown>, text: string) {
  return { type: 'user/message', seq, data: { id, role: 'user', source, content: [{ type: 'text', text }] } };
}
function assistant(seq: number, id: string, content: unknown[]) {
  return { type: 'assistant/message', seq, data: { turn: 1, step: 1, message: { id, role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content } } };
}

async function setup(options: { revokeOnRead?: boolean } = {}) {
  let revoked = false;
  const events = new Map<string, unknown[]>([
    ['target-main', [
      user(1, 'h1', { kind: 'user' }, 'first'),
      assistant(2, 'a1', [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'second visible' }, { type: 'tool-call', id: 'c', name: 'bash', arguments: '{}' }]),
      user(3, 'ctx', { kind: 'runtime-context' }, 'runtime context'),
      user(4, 'h2', { kind: 'user' }, 'third'),
      user(5, 'm1', { kind: 'task-message', requestId: 'r1', senderTaskId: 'sender-task', senderSessionId: 'sender-session' }, 'from another card'),
    ]],
    ['target-closed', [user(1, 'h1', { kind: 'user' }, 'closed but readable')]],
    ['target-agent', [
      user(1, 'n1', { kind: 'agent-message', form: 'relay', senderSessionId: 'manager-session' }, 'native agent message'),
    ]],
  ]);
  const history = vi.fn(async (sessionId: string) => {
    const value = [...(events.get(sessionId) ?? [])];
    if (options.revokeOnRead === true) revoked = true;
    return value;
  });
  const f = await fixture({ history });
  fixtures.push(f);
  const target = await f.store.createTask({ projectId: f.project.id, title: 'Target', description: '' });
  await f.store.addSession(target.id, 'target-main');
  await f.store.addSession(target.id, 'target-agent', undefined, 'reviewer');
  await f.store.addSession(target.id, 'target-closed');
  await f.store.closeSession(target.id, 'target-closed');
  const manager = await f.store.createTask({ projectId: f.project.id, title: 'Manager', description: '' });
  await f.store.addSession(manager.id, 'manager-session');
  const access: ConversationAccessPorts = {
    bySession: id => {
      if (revoked && id === 'manager-session') return undefined;
      const located = f.app.locator.bySession(id);
      return located === undefined ? undefined : { hubId: located.hubId, taskId: located.task.id };
    },
    byTask: id => { const located = f.app.locator.byTask(id); return located === undefined ? undefined : { hubId: located.hubId }; },
    lineage: async id => id === 'standalone' ? {} : undefined,
    workspaces: async () => [{ id: 'workspace', sessionIds: ['standalone'] }],
    hubs: () => [{ id: f.hub.id, projects: [{ workspaceId: 'workspace' }] }],
  };
  const ports: ConversationTranscriptPorts = {
    history,
    authorize: (caller, sessionId) => authorizeTranscript(access, caller, sessionId),
    conversation: sessionId => {
      const located = f.app.locator.bySession(sessionId);
      if (located === undefined) return undefined;
      const agent = conversationAgent(located.task, sessionId);
      return { taskId: located.task.id, ...(agent === undefined ? {} : { agent }), open: !located.task.closedSessionIds.includes(sessionId), columnId: located.task.columnId };
    },
    receivedSender: source => {
      const senderSessionId = typeof source.senderSessionId === 'string' ? source.senderSessionId : undefined;
      const senderTaskId = typeof source.senderTaskId === 'string' ? source.senderTaskId : senderSessionId === undefined ? undefined : f.app.locator.bySession(senderSessionId)?.task.id;
      return senderTaskId === undefined
        ? { kind: 'standalone', ...(senderSessionId === undefined ? {} : { sessionId: senderSessionId }) }
        : { kind: 'card', taskId: senderTaskId, ...(senderSessionId === undefined ? {} : { sessionId: senderSessionId }) };
    },
  };
  const tools = productToolDefinitions(f.app, f.app.boards, undefined, { conversations: ports });
  const read = (args: Record<string, unknown>, caller = 'manager-session') => named(tools, 'read_conversation').execute(args, exec(caller));
  return { f, events, history, read };
}

function named(definitions: ToolDefinition[], name: string): ToolDefinition {
  const definition = definitions.find(value => value.name === name);
  if (definition === undefined) throw new Error('Missing tool ' + name);
  return definition;
}

describe('read_conversation', () => {
  it('reads two small pages while messages arrive, with no gap, duplicate, or new turn', async () => {
    const { f, events, read } = await setup();
    const first = await read({ session_id: 'target-main', limit: 2 }) as { messages: Array<{ seq: number; text: string }>; next?: string; hasMore: boolean };
    expect(first.messages.map(message => message.text)).toEqual(['third', 'from another card']);
    expect(first.hasMore).toBe(true);
    // A newer message arrives before the older page is requested.
    events.get('target-main')!.push(user(6, 'h3', { kind: 'user' }, 'newest append'));
    const before = f.sessions.sent.length;
    const older = await read({ session_id: 'target-main', limit: 2, before: first.next }) as { messages: Array<{ seq: number; text: string }> };
    expect(older.messages.map(message => message.text)).toEqual(['first', 'second visible']);
    expect(f.sessions.sent.length).toBe(before);
    // The mixed assistant message carries visible text only, and the runtime context is absent.
    expect(older.messages[1]!.text).toBe('second visible');
    // A fresh tail read includes the append, so the chain has neither gap nor duplicate.
    const tail = await read({ session_id: 'target-main', limit: 1 }) as { messages: Array<{ text: string }> };
    expect(tail.messages.map(message => message.text)).toEqual(['newest append']);
  });

  it('reads a closed conversation under the same authorization without reopening it', async () => {
    const { read } = await setup();
    const value = await read({ session_id: 'target-closed' }) as { conversation: { open: boolean }; messages: Array<{ text: string }> };
    expect(value.conversation.open).toBe(false);
    expect(value.messages.map(message => message.text)).toEqual(['closed but readable']);
  });

  it('denies an unverified caller before reading any target history', async () => {
    const { history, read } = await setup();
    await expect(read({ session_id: 'target-main' }, 'stranger')).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(history).not.toHaveBeenCalled();
  });

  it('denies an unknown target exactly like an unauthorized one', async () => {
    const { read } = await setup();
    await expect(read({ session_id: 'ghost-session' })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
  });

  it('lets a verified standalone conversation read its Hub', async () => {
    const { read } = await setup();
    const value = await read({ session_id: 'target-main' }, 'standalone') as { messages: Array<{ text: string }> };
    expect(value.messages.map(message => message.text)).toEqual(['first', 'second visible', 'third', 'from another card']);
  });

  it('attributes a native agent message to the card that owns its sending session', async () => {
    const { read } = await setup();
    const value = await read({ session_id: 'target-agent' }) as { messages: Array<{ text: string; sender: Record<string, unknown> }> };
    expect(value.messages.map(message => message.text)).toEqual(['native agent message']);
    expect(value.messages[0]!.sender).toMatchObject({ kind: 'card', sessionId: 'manager-session' });
  });

  it('refuses the result when authorization is lost before the response', async () => {
    const { read } = await setup({ revokeOnRead: true });
    await expect(read({ session_id: 'target-main' })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
  });

  it('refuses a cursor from another conversation and a malformed one', async () => {
    const { read } = await setup();
    const first = await read({ session_id: 'target-main', limit: 1 }) as { next: string };
    await expect(read({ session_id: 'target-closed', before: first.next })).rejects.toMatchObject({ code: 'CURSOR_SESSION_MISMATCH' });
    await expect(read({ session_id: 'target-main', before: 'nonsense' })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
  });
});
