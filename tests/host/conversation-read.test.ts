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
  await f.store.saveBoardWorkflow(f.board.id, f.board.workflowYaml + '\nagents:\n  - id: reviewer\n    name: Reviewer\n');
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

  async function recoverWhole(read: (input: Record<string, unknown>) => Promise<unknown>, page: { continuations: Array<{ seq: number; key: string; characters: number; cut: number }> }, index = 0): Promise<{ record: unknown; responses: number }> {
    const continuation = page.continuations[index]!;
    let offset = 0;
    let text = '';
    let responses = 0;
    for (;;) {
      const recovered = await read({ session_id: 'target-main', record_seq: continuation.seq, record_key: continuation.key, record_offset: offset, record_cut: continuation.cut }) as { text: string; nextOffset?: number };
      // The exact final object is what the host renders; every fragment must fit.
      expect(JSON.stringify(recovered, null, 2).length).toBeLessThan(8192);
      text += recovered.text;
      responses += 1;
      if (recovered.nextOffset === undefined) break;
      offset = recovered.nextOffset;
      if (responses > 400) throw new Error('fragments did not terminate');
    }
    expect(text.length, JSON.stringify({ expected: continuation.characters, got: text.length, head: text.slice(0, 80), tail: text.slice(-80) })).toBe(continuation.characters);
    return { record: JSON.parse(text), responses };
  }

  it('recovers a long escaped message as bounded whole-record fragments', async () => {
    const { events, read } = await setup();
    const long = 'quote\"' + 'x'.repeat(4000) + '\n' + 'back\\slash '.repeat(500) + 'end';
    events.set('target-main', [user(1, 'a', { kind: 'user' }, 'one'), user(2, 'b', { kind: 'user' }, long)]);
    const page = await read({ session_id: 'target-main', limit: 5 }) as { messages: Array<{ seq: number }>; continuations: Array<{ seq: number; key: string; characters: number; cut: number }>; next?: string };
    expect(JSON.stringify(page, null, 2).length).toBeLessThan(8192);
    expect(page.messages.length).toBeGreaterThanOrEqual(1);
    const { record, responses } = await recoverWhole(read, page, page.continuations.findIndex(value => value.seq === 2));
    expect((record as { text: string }).text).toBe(long);
    expect(responses).toBeGreaterThanOrEqual(2);
  });

  it('keeps final envelopes bounded and only returns continuations for displayed records', async () => {
    const { events, read } = await setup();
    const long = String.fromCharCode(92).repeat(5000);
    events.set('target-main', Array.from({ length: 45 }, (_, i) => user(i + 1, 'long-' + i, { kind: 'user' }, long)));
    let next: string | undefined;
    const seen: number[] = [];
    do {
      const page = await read({ session_id: 'target-main', limit: 50, ...(next === undefined ? {} : { before: next }) }) as {
        messages: Array<{ seq: number; key: string }>; continuations: Array<{ seq: number; key: string; cut: number }>; next?: string; hasMore: boolean;
      };
      expect(JSON.stringify(page, null, 2).length).toBeLessThanOrEqual(7600);
      expect(page.messages.length).toBeGreaterThan(0);
      expect(page.continuations.map(({ seq, key, cut }) => [seq, key, cut])).toEqual(
        page.messages.map(({ seq, key }) => [seq, key, 45]),
      );
      expect(page.hasMore).toBe(page.messages[0]!.seq > 1);
      seen.unshift(...page.messages.map(message => message.seq));
      next = page.next;
    } while (next !== undefined);
    expect(seen).toEqual(Array.from({ length: 45 }, (_, i) => i + 1));
  });

  it('recovers a many-option form whole and keeps paging past older short records', async () => {
    const { events, read } = await setup();
    const form = (options: number) => [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      user(2, 'h0', { kind: 'user' }, 'older short'),
      user(3, 'h1', { kind: 'user' }, 'newer short'),
      { type: 'tool/call', seq: 4, data: { turn: 1, step: 1, callId: 'q1', name: 'decision_request' } },
      { type: 'tool/result', seq: 5, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'q1', isError: false, source: { kind: 'tool', callId: 'q1' }, content: [] }, meta: { kind: 'kanban.question-page', version: 1, page: { question: 'q'.repeat(1000), type: 'exclusive', context: 'c'.repeat(1000), options: Array.from({ length: options }, (_, index) => ({ title: ('T' + index).padEnd(1000, 't'), description: ('D' + index).padEnd(1000, 'd') })) } } } },
      { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
    ];
    for (const count of [12, 64]) {
      events.set('target-main', form(count));
      // One record per page so the form anchor and the older short records are two
      // genuinely populated pages across the append.
      const first = await read({ session_id: 'target-main', limit: 1 }) as { messages: Array<{ seq: number; key: string; truncated?: boolean }>; continuations: Array<{ seq: number; key: string; characters: number; cut: number }>; next?: string; hasMore: boolean };
      // Forward progress: the newest record is present (as an anchor), with a cursor.
      expect(first.messages.length).toBeGreaterThanOrEqual(1);
      expect(first.messages.at(-1)!.truncated).toBe(true);
      expect(first.next).toEqual(expect.any(String));
      expect(JSON.stringify(first, null, 2).length).toBeLessThan(8192);
      const { record } = await recoverWhole(read, first, first.continuations.findIndex(value => value.key === first.messages.at(-1)!.key));
      const parsed = record as { text: string; question: { context: string; options: Array<{ title: string; description: string }> } };
      expect(parsed.text).toBe('q'.repeat(1000));
      expect(parsed.question.context).toBe('c'.repeat(1000));
      expect(parsed.question.options).toHaveLength(count);
      expect(parsed.question.options[0]).toEqual({ title: 'T0'.padEnd(1000, 't'), description: 'D0'.padEnd(1000, 'd') });
      // The older page holds the short records and is populated, not empty.
      const older = await read({ session_id: 'target-main', limit: 5, before: first.next }) as { messages: Array<{ seq: number; text: string }> };
      expect(older.messages.map(message => message.text)).toEqual(expect.arrayContaining(['older short', 'newer short']));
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
