import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { productToolDefinitions } from '../../src/host/tools.js';
import { authorizeTranscript, type ConversationAccessPorts } from '../../src/host/conversation-access.js';
import type { ConversationTranscriptPorts } from '../../src/host/tools/conversation.js';
import { conversationAgent } from '../../src/domain/conversation-role.js';
import { questionIdForCall, questionRevisionRequestId } from '../../src/shared/question-revision.js';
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
  it('does not skip a long record or its escaped text at the output limit', async () => {
    const { events, read } = await setup();
    const long = 'start-"quoted"-back\\slash\\n' + 'x'.repeat(6300);
    events.set('target-main', [
      user(1, 'a', { kind: 'user' }, 'one'),
      user(2, 'b', { kind: 'user' }, 'two'),
      user(3, 'c', { kind: 'user' }, long),
    ]);
    const bySeq = new Map<number, string>();
    let page = await read({ session_id: 'target-main', limit: 2 }) as { messages: Array<{ seq: number; text: string }>; continuations: Array<{ seq: number; field: string; option?: number; offset: number; nextOffset: number; characters: number; cut: number }>; next?: string };
    let guard = 0;
    for (;;) {
      for (const message of page.messages) bySeq.set(message.seq, message.text);
      for (const continuation of page.continuations) {
        let offset = continuation.offset;
        let full = '';
        for (;;) {
          const recovered = await read({ session_id: 'target-main', record_seq: continuation.seq, record_field: continuation.field, ...(continuation.option === undefined ? {} : { record_option: continuation.option }), record_offset: offset, record_cut: continuation.cut }) as { text: string; nextOffset?: number };
          full += recovered.text;
          if (recovered.nextOffset === undefined) break;
          offset = recovered.nextOffset;
        }
        if (continuation.field === 'text') bySeq.set(continuation.seq, full);
      }
      if (page.next === undefined) break;
      if (guard++ > 10) throw new Error('page chain did not terminate');
      page = await read({ session_id: 'target-main', limit: 2, before: page.next }) as typeof page;
    }
    expect([...bySeq.entries()].sort((left, right) => left[0] - right[0]).map(([, value]) => value)).toEqual(['one', 'two', long]);
    expect([...bySeq.keys()]).toHaveLength(3);
  });

  it('keeps a continued form page on the revision at its own cut and shows the revision in a new tail', async () => {
    const { events, read } = await setup();
    const questionId = questionIdForCall('q1');
    const pageOf = (question: string, callId: string, turn: number) => ({
      type: 'tool/result',
      data: { turn, step: 1, message: { role: 'tool', toolCallId: callId, isError: false, source: { kind: 'tool', callId }, content: [] }, meta: { kind: 'kanban.question-page', version: 1, page: { question, type: 'exclusive', options: [{ title: 'A', description: 'a' }, { title: 'B', description: 'b' }] } } },
    });
    events.set('target-main', [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      user(2, 'h1', { kind: 'user' }, 'first'),
      { type: 'tool/call', seq: 3, data: { turn: 1, step: 1, callId: 'q1', name: 'decision_request' } },
      { ...pageOf('Original question?', 'q1', 1), seq: 4 },
      { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'turn/start', seq: 6, data: { turn: 2 } },
      user(7, 'h2', { kind: 'user' }, 'second'),
      { type: 'turn/end', seq: 8, data: { turn: 2, reason: { kind: 'completed' } } },
    ]);
    const first = await read({ session_id: 'target-main', limit: 1 }) as { next: string };
    const revised = pageOf('Revised question?', 'q2', 3);
    events.get('target-main')!.push(
      { type: 'turn/start', seq: 9, data: { turn: 3 } },
      user(10, 'revision', { kind: 'user', rpcId: questionRevisionRequestId('question-round:target-main:1', questionId, '0123456789abcdef') }, 'Please revise the question.'),
      { type: 'tool/call', seq: 11, data: { turn: 3, step: 1, callId: 'q2', name: 'decision_request' } },
      { ...revised, seq: 12, data: { ...revised.data, meta: { ...revised.data.meta, replaces: questionId } } },
      { type: 'turn/end', seq: 13, data: { turn: 3, reason: { kind: 'completed' } } },
    );
    const continued = await read({ session_id: 'target-main', limit: 5, before: first.next }) as { messages: Array<{ text: string; kind: string }> };
    expect(continued.messages.find(message => message.kind === 'question')!.text).toBe('Original question?');
    const fresh = await read({ session_id: 'target-main', limit: 5 }) as { messages: Array<{ text: string; kind: string }> };
    expect(fresh.messages.find(message => message.kind === 'question')!.text).toBe('Revised question?');
  });

  it('keeps every recovery fragment under the host result ceiling and reconstructs a long escaped message', async () => {
    const { events, read } = await setup();
    const long = 'quote\"' + 'x'.repeat(4000) + '\n' + 'back\\slash '.repeat(500) + 'end';
    events.set('target-main', [user(1, 'a', { kind: 'user' }, 'one'), user(2, 'b', { kind: 'user' }, long)]);
    const page = await read({ session_id: 'target-main', limit: 5 }) as { messages: Array<{ seq: number; text: string }>; continuations: Array<{ seq: number; field: string; offset: number; nextOffset: number; cut: number }>; next?: string };
    const continuation = page.continuations.find(value => value.seq === 2 && value.field === 'text');
    expect(continuation).toBeDefined();
    let offset = continuation!.offset;
    let full = '';
    let fragments = 0;
    for (;;) {
      const recovered = await read({ session_id: 'target-main', record_seq: 2, record_field: 'text', record_offset: offset, record_cut: continuation!.cut });
      // The native transport renders the pretty-printed value; a fragment must fit the
      // 8,192-character prune ceiling with the whole envelope, not only its text.
      expect(JSON.stringify(recovered, null, 2).length).toBeLessThan(8192);
      full += (recovered as { text: string }).text;
      fragments += 1;
      const nextOffset = (recovered as { nextOffset?: number }).nextOffset;
      if (nextOffset === undefined) break;
      offset = nextOffset;
      if (fragments > 30) throw new Error('fragments did not terminate');
    }
    expect(fragments).toBeGreaterThanOrEqual(3);
    expect(full).toBe(long);
    // The page envelope itself stays under the same ceiling.
    expect(JSON.stringify(page, null, 2).length).toBeLessThan(8192);
  });

  it('bounds and recovers a large question title, option title, description, and context', async () => {
    const { events, read } = await setup();
    const huge = 'q'.repeat(9000);
    const pageOf = (question: string) => ({
      type: 'tool/result',
      data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'q1', isError: false, source: { kind: 'tool', callId: 'q1' }, content: [] }, meta: { kind: 'kanban.question-page', version: 1, page: { question, type: 'exclusive', context: 'c'.repeat(9000), options: [{ title: 'T'.repeat(9000), description: 'd'.repeat(9000) }, { title: 'short', description: 's' }] } } },
    });
    events.set('target-main', [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      user(2, 'h0', { kind: 'user' }, 'ask me'),
      { type: 'tool/call', seq: 3, data: { turn: 1, step: 1, callId: 'q1', name: 'decision_request' } },
      { ...pageOf(huge), seq: 4 },
      { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
    ]);
    const page = await read({ session_id: 'target-main', limit: 5 }) as { messages: Array<{ seq: number; kind: string; text: string; question?: { context?: string; options?: Array<{ title: string; description?: string }> } }>; continuations: Array<{ seq: number; field: string; option?: number; cut: number }> };
    expect(JSON.stringify(page, null, 2).length).toBeLessThan(8192);
    expect(page.continuations.map(value => value.field)).toEqual(expect.arrayContaining(['text', 'context', 'option-title', 'option']));
    const fields: Array<{ field: string; option?: number; expected: string }> = [
      { field: 'text', expected: huge },
      { field: 'context', expected: 'c'.repeat(9000) },
      { field: 'option-title', option: 0, expected: 'T'.repeat(9000) },
      { field: 'option', option: 0, expected: 'd'.repeat(9000) },
    ];
    for (const field of fields) {
      let offset = 0;
      let full = '';
      for (;;) {
        const recovered = await read({ session_id: 'target-main', record_seq: 3, record_field: field.field, ...(field.option === undefined ? {} : { record_option: field.option }), record_offset: offset, record_cut: page.continuations[0]!.cut }) as { text: string; nextOffset?: number };
        expect(JSON.stringify(recovered, null, 2).length).toBeLessThan(8192);
        full += recovered.text;
        if (recovered.nextOffset === undefined) break;
        offset = recovered.nextOffset;
      }
      expect(full).toBe(field.expected);
    }
  });

  it('reads a fresh revision whose turn-end is newer than its visible record and keeps its cursor valid', async () => {
    const { events, read } = await setup();
    const questionId = questionIdForCall('q1');
    const pageOf = (question: string, callId = 'q1') => ({
      type: 'tool/result',
      data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: callId, isError: false, source: { kind: 'tool', callId }, content: [] }, meta: { kind: 'kanban.question-page', version: 1, page: { question, type: 'exclusive', options: [{ title: 'A', description: 'a' }, { title: 'B', description: 'b' }] } } },
    });
    events.set('target-main', [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      user(2, 'h1', { kind: 'user' }, 'first'),
      { type: 'tool/call', seq: 3, data: { turn: 1, step: 1, callId: 'q1', name: 'decision_request' } },
      { ...pageOf('Original question?'), seq: 4 },
      { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'turn/start', seq: 6, data: { turn: 2 } },
      user(7, 'h2', { kind: 'user' }, 'second'),
      { type: 'turn/end', seq: 8, data: { turn: 2, reason: { kind: 'completed' } } },
      { type: 'turn/start', seq: 9, data: { turn: 3 } },
      user(10, 'revision', { kind: 'user', rpcId: questionRevisionRequestId('question-round:target-main:1', questionId, '0123456789abcdef') }, 'Please revise the question.'),
      { type: 'tool/call', seq: 11, data: { turn: 3, step: 1, callId: 'q2', name: 'decision_request' } },
      { ...pageOf('Revised question?', 'q2'), seq: 12 },
      { type: 'turn/end', seq: 13, data: { turn: 3, reason: { kind: 'completed' } } },
    ]);
    const fresh = await read({ session_id: 'target-main', limit: 1 }) as { messages: Array<{ text: string; kind: string }>; next: string };
    // The raw cut includes the revision turn-end (13), which is newer than its visible record.
    expect(fresh.messages[0]).toMatchObject({ kind: 'question', text: 'Revised question?' });
    // The fresh cursor stays valid for the older page and does not invalidate itself.
    const continued = await read({ session_id: 'target-main', limit: 5, before: fresh.next }) as { messages: Array<{ text: string; kind: string }> };
    expect(continued.messages.map(message => message.text)).toEqual(expect.arrayContaining(['first', 'second']));
  });

});
