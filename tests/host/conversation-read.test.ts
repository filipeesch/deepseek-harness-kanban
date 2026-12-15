import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { productToolDefinitions } from '../../src/host/tools.js';
import { authorizeTranscript, type ConversationAccessPorts } from '../../src/host/conversation-access.js';
import type { ConversationTranscriptPorts } from '../../src/host/tools/conversation.js';
import { conversationAgent } from '../../src/domain/conversation-role.js';
import { ConversationReadTracker } from '../../src/host/host-metrics.js';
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

async function setup(options: { revokeOnRead?: boolean; revalidate?: 'kind' | 'hub' | 'standalone-to-card'; readMetrics?: ConversationReadTracker; hostMetrics?: boolean } = {}) {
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
    ['standalone-target', [user(1, 's1', { kind: 'user' }, 'standalone visible')]],
    ['foreign-session', [user(1, 'f1', { kind: 'user' }, 'foreign visible')]],
  ]);
  const history = vi.fn(async (sessionId: string) => {
    const value = [...(events.get(sessionId) ?? [])];
    if (options.revokeOnRead === true) revoked = true;
    return value;
  });
  const f = await fixture({ history, ...(options.hostMetrics === undefined ? {} : { hostMetrics: options.hostMetrics }) });
  fixtures.push(f);
  await f.store.saveBoardWorkflow(f.board.id, f.board.workflowYaml + '\nagents:\n  - id: reviewer\n    name: Reviewer\n');
  const target = await f.store.createTask({ projectId: f.project.id, title: 'Target', description: '' });
  await f.store.addSession(target.id, 'target-main');
  await f.store.addSession(target.id, 'target-agent', undefined, 'reviewer');
  await f.store.addSession(target.id, 'target-closed');
  await f.store.closeSession(target.id, 'target-closed');
  const manager = await f.store.createTask({ projectId: f.project.id, title: 'Manager', description: '' });
  await f.store.addSession(manager.id, 'manager-session');
  const otherHub = await f.hubs.createHub('Other Hub');
  const otherStore = f.hubs.hub(otherHub.id);
  await otherStore.addBoard('Other board');
  const otherProject = await otherStore.saveProject({ name: 'Other', projectPath: f.projectPath, gitRootPath: f.gitRoot });
  const foreignTask = await otherStore.createTask({ projectId: otherProject.id, title: 'Foreign', description: '' });
  await otherStore.addSession(foreignTask.id, 'foreign-session');
  const access: ConversationAccessPorts = {
    bySession: id => {
      if (revoked && id === 'manager-session') return undefined;
      const located = f.app.locator.bySession(id);
      return located === undefined ? undefined : { hubId: located.hubId, taskId: located.task.id };
    },
    byTask: id => { const located = f.app.locator.byTask(id); return located === undefined ? undefined : { hubId: located.hubId }; },
    lineage: async id => {
      if (id === 'standalone' || id === 'standalone-target') return {};
      if (id === 'standalone-delegate') return { origin: 'subagent', parentSessionId: 'standalone' };
      if (id === 'target-card-delegate') return { origin: 'subagent', parentSessionId: 'manager-session' };
      if (id === 'target-standalone-delegate') return { origin: 'subagent', parentSessionId: 'standalone' };
      return undefined;
    },
    workspaces: async () => [{ id: 'workspace', sessionIds: ['standalone'] }],
    hubs: () => [
      { id: f.hub.id, projects: [{ workspaceId: 'workspace' }] },
      { id: otherHub.id, projects: [] },
    ],
  };
  let authorizeCalls = 0;
  const forgetListeners = new Set<(sessionId: string) => void>();
  const ports: ConversationTranscriptPorts = {
    history,
    workMetrics: f.app.workMetrics,
    readMetrics: options.readMetrics ?? f.app.conversationReads,
    onForget: listener => {
      forgetListeners.add(listener);
      const off = f.app.onConversationForgotten(listener);
      return () => { forgetListeners.delete(listener); off(); };
    },
    authorize: async (caller, sessionId) => {
      const result = await authorizeTranscript(access, caller, sessionId);
      authorizeCalls += 1;
      if (authorizeCalls === 1 || options.revalidate === undefined) return result;
      if (options.revalidate === 'kind') return { kind: 'standalone' };
      if (options.revalidate === 'standalone-to-card') return { kind: 'card', hubId: otherHub.id, taskId: target.id };
      return { kind: 'card', hubId: otherHub.id, taskId: result?.kind === 'card' ? result.taskId : 'other-task' };
    },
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
  const digest = (args: Record<string, unknown>, caller = 'manager-session') => named(tools, 'get_conversation_digest').execute(args, exec(caller));
  const forget = (sessionId: string): void => { for (const listener of [...forgetListeners]) listener(sessionId); };
  return { f, events, history, read, digest, target, foreignTask, forget };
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
    const value = await read({ session_id: 'target-closed' }) as { conversation: { kind: string; open: boolean }; messages: Array<{ text: string }> };
    expect(value.conversation.kind).toBe('card');
    expect(value.conversation.open).toBe(false);
    expect(value.messages.map(message => message.text)).toEqual(['closed but readable']);
  });

  it('denies an unverified caller before reading any target history', async () => {
    const { history, read } = await setup();
    await expect(read({ session_id: 'target-main' }, 'stranger')).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(history).not.toHaveBeenCalled();
  });

  it('denies an unknown target exactly like an unauthorized one before reading history', async () => {
    const { history, read } = await setup();
    const failure = async (sessionId: string): Promise<{ code: string; message: string }> => {
      try {
        await read({ session_id: sessionId });
      } catch (error) {
        return error as { code: string; message: string };
      }
      throw new Error('Expected a refusal.');
    };
    const unknown = await failure('ghost-session');
    const unauthorized = await failure('standalone-target');
    expect(unknown).toEqual(unauthorized);
    expect(history).not.toHaveBeenCalled();
  });

  it('lets a standalone chat read card conversations of every Hub and a root standalone conversation', async () => {
    const { read, target, foreignTask } = await setup();
    const own = await read({ session_id: 'target-main' }, 'standalone') as { conversation: { kind: string; taskId?: string }; messages: Array<{ text: string }> };
    expect(own.conversation).toMatchObject({ kind: 'card', taskId: target.id });
    expect(own.messages.map(message => message.text)).toEqual(['first', 'second visible', 'third', 'from another card']);
    const foreign = await read({ session_id: 'foreign-session' }, 'standalone') as { conversation: { kind: string; taskId?: string }; messages: Array<{ text: string }> };
    expect(foreign.conversation).toMatchObject({ kind: 'card', taskId: foreignTask.id });
    expect(foreign.messages.map(message => message.text)).toEqual(['foreign visible']);
    const standalone = await read({ session_id: 'standalone-target' }, 'standalone') as { conversation: Record<string, unknown>; messages: Array<{ text: string }> };
    expect(standalone.conversation).toEqual({ kind: 'standalone' });
    expect(standalone.messages.map(message => message.text)).toEqual(['standalone visible']);
  });

  it('denies a card caller reading another Hub card or a standalone target before reading history', async () => {
    const { history, read } = await setup();
    await expect(read({ session_id: 'foreign-session' })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    await expect(read({ session_id: 'standalone-target' })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(history).not.toHaveBeenCalled();
  });

  it('denies a standalone caller reading targets that are not user-facing conversations before reading history', async () => {
    const { history, read } = await setup();
    for (const sessionId of ['target-card-delegate', 'target-standalone-delegate', 'unreadable-target']) {
      await expect(read({ session_id: sessionId }, 'standalone')).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    }
    expect(history).not.toHaveBeenCalled();
  });

  it('attributes a native agent message to the card that owns its sending session', async () => {
    const { read } = await setup();
    const value = await read({ session_id: 'target-agent' }) as { messages: Array<{ text: string; sender: Record<string, unknown> }> };
    expect(value.messages.map(message => message.text)).toEqual(['native agent message']);
    expect(value.messages[0]!.sender).toMatchObject({ kind: 'card', sessionId: 'manager-session' });
  });

  it('refuses the result when authorization is lost before the response', async () => {
    const { history, read } = await setup({ revokeOnRead: true });
    await expect(read({ session_id: 'target-main' })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(history).toHaveBeenCalledTimes(1);
  });

  it('refuses the result when the post-read authorization changes kind or Hub', async () => {
    for (const revalidate of ['kind', 'hub'] as const) {
      const { history, read } = await setup({ revalidate });
      await expect(read({ session_id: 'target-main' })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
      expect(history).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses a standalone-to-card kind flip after the history read', async () => {
    const { history, read } = await setup({ revalidate: 'standalone-to-card' });
    await expect(read({ session_id: 'standalone-target' }, 'standalone')).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(history).toHaveBeenCalledTimes(1);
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

  it('recovers a many-option form whole under the default cap and keeps paging past older short records', async () => {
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
      const { record, responses } = await recoverWhole(read, first, first.continuations.findIndex(value => value.key === first.messages.at(-1)!.key));
      if (count === 64) expect(responses).toBeGreaterThanOrEqual(111);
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
  it('reuses one projection for pages of one read and projects again after the log grows', async () => {
    const { f, events, read } = await setup();
    events.set('target-main', [1, 2, 3, 4, 5].map(seq => user(seq, 'm' + seq, { kind: 'user' }, 'message ' + seq)));
    const count = () => f.app.hostMetrics().work.work['transcript-project'].count;
    const first = await read({ session_id: 'target-main', limit: 2 }) as { messages: Array<{ seq: number }>; next?: string };
    expect(first.messages.map(message => message.seq)).toEqual([4, 5]);
    expect(count()).toBe(1);
    // The continuation shares the same cut and unchanged log, so it reuses the projection.
    const older = await read({ session_id: 'target-main', limit: 2, before: first.next }) as { messages: Array<{ seq: number }> };
    expect(older.messages.map(message => message.seq)).toEqual([2, 3]);
    expect(count()).toBe(1);
    // A grown log is projected again, including for a continuation at its own cut.
    events.get('target-main')!.push(user(6, 'm6', { kind: 'user' }, 'message 6'));
    const continued = await read({ session_id: 'target-main', limit: 1, before: first.next }) as { messages: Array<{ seq: number }> };
    expect(continued.messages.map(message => message.seq)).toEqual([3]);
    expect(count()).toBe(2);
    const fresh = await read({ session_id: 'target-main', limit: 1 }) as { messages: Array<{ seq: number }> };
    expect(fresh.messages.map(message => message.seq)).toEqual([6]);
    expect(count()).toBe(3);
    // A rewritten log with the same sequences and event count is not served from the old cache.
    events.set('target-main', [1, 2, 3, 4, 5].map(seq => user(seq, 'm' + seq, { kind: 'user' }, 'rewritten ' + seq)));
    const rewritten = await read({ session_id: 'target-main', limit: 1 }) as { messages: Array<{ text: string }> };
    expect(rewritten.messages.map(message => message.text)).toEqual(['rewritten 5']);
    expect(count()).toBe(4);
  });

  it('drops a cached projection when its conversation is forgotten', async () => {
    const { f, events, read, forget } = await setup();
    events.set('target-main', [user(1, 'a', { kind: 'user' }, 'one')]);
    const count = () => f.app.hostMetrics().work.work['transcript-project'].count;
    await read({ session_id: 'target-main' });
    expect(count()).toBe(1);
    forget('target-main');
    await read({ session_id: 'target-main' });
    expect(count()).toBe(2);
  });

  it('caps repeated reads by one caller and exposes per-caller and per-target counters', async () => {
    const { f, events, history, read } = await setup();
    events.set('target-main', [user(1, 'a', { kind: 'user' }, 'one')]);
    for (let index = 0; index < 60; index += 1) {
      await read({ session_id: 'target-main', limit: 1 });
    }
    expect(history).toHaveBeenCalledTimes(60);
    let refusal: { code?: string; message?: string } | undefined;
    try { await read({ session_id: 'target-main', limit: 1 }); }
    catch (error) { refusal = error as { code?: string; message?: string }; }
    expect(refusal).toMatchObject({ code: 'READ_RATE_LIMITED' });
    expect(refusal?.message).toMatch(/newest page/i);
    expect(history).toHaveBeenCalledTimes(60);
    // Other callers still read the same target normally.
    await read({ session_id: 'target-main', limit: 1 }, 'standalone');
    expect(history).toHaveBeenCalledTimes(61);
    const counters = f.app.hostMetrics().readConversation;
    expect(counters.callers['manager-session']).toBe(60);
    expect(counters.callers['standalone']).toBe(1);
    expect(counters.targets['target-main']).toBe(61);
  });

  it('enforces the page-read cap while host metrics are disabled', async () => {
    const { f, events, history, read } = await setup({ hostMetrics: false });
    events.set('target-main', [user(1, 'a', { kind: 'user' }, 'one')]);
    for (let index = 0; index < 60; index += 1) {
      await read({ session_id: 'target-main', limit: 1 });
    }
    expect(history).toHaveBeenCalledTimes(60);
    await expect(read({ session_id: 'target-main', limit: 1 })).rejects.toMatchObject({ code: 'READ_RATE_LIMITED' });
    expect(history).toHaveBeenCalledTimes(60);
    expect(f.app.hostMetrics().readConversation).toEqual({ windowMs: 60_000, limit: 60, callers: {}, targets: {} });
  });

  it('leaves no projection cache for a refused call', async () => {
    const denied = await setup();
    const deniedCount = () => denied.f.app.hostMetrics().work.work['transcript-project'].count;
    await expect(denied.read({ session_id: 'target-main' }, 'stranger')).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(denied.history).not.toHaveBeenCalled();
    expect(deniedCount()).toBe(0);
    const revalidated = await setup({ revalidate: 'kind' });
    const revalidatedCount = () => revalidated.f.app.hostMetrics().work.work['transcript-project'].count;
    await expect(revalidated.read({ session_id: 'target-main' })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(revalidated.history).toHaveBeenCalledTimes(1);
    expect(revalidatedCount()).toBe(0);
  });

  it('bounds runaway record recovery with a separate cap before any history read', async () => {
    const { f, events, history, read } = await setup();
    events.set('target-main', [user(1, 'a', { kind: 'user' }, 'z'.repeat(9_000))]);
    const page = await read({ session_id: 'target-main', limit: 5 }) as { continuations: Array<{ seq: number; key: string; characters: number; cut: number }> };
    const continuation = page.continuations[0]!;
    expect(history).toHaveBeenCalledTimes(1);
    const fragment = { session_id: 'target-main', record_seq: continuation.seq, record_key: continuation.key, record_offset: 0, record_cut: continuation.cut };
    for (let index = 0; index < 2_000; index += 1) {
      await read(fragment);
    }
    expect(history).toHaveBeenCalledTimes(2_001);
    let refusal: { code?: string; message?: string } | undefined;
    try { await read(fragment); }
    catch (error) { refusal = error as { code?: string; message?: string }; }
    expect(refusal).toMatchObject({ code: 'READ_RATE_LIMITED' });
    expect(refusal?.message).toMatch(/record recovery/i);
    expect(history).toHaveBeenCalledTimes(2_001);
    const counters = f.app.hostMetrics().readConversation;
    expect(counters.callers['manager-session']).toBe(2_001);
    expect(counters.targets['target-main']).toBe(2_001);
  }, 20_000);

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

describe('get_conversation_digest', () => {
  it('summarizes an authorized card conversation without leaking results or command text', async () => {
    const { f, events, digest } = await setup();
    events.set('target-main', [
      { type: 'turn/start', seq: 1, time: 1000, data: { turn: 1 } },
      { ...user(2, 'h1', { kind: 'user' }, 'visible human'), time: 1050 },
      { type: 'tool/call', seq: 3, time: 1100, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: JSON.stringify({ command: 'echo COMMAND_SECRET' }) } },
      { type: 'tool/result', seq: 4, time: 1200, data: { turn: 1, step: 1, message: { role: 'tool', content: [{ type: 'text', text: 'RESULT_SECRET' }] } } },
      { type: 'turn/end', seq: 5, time: 2000, data: { turn: 1, reason: { kind: 'completed' } } },
    ]);
    const value = await digest({ session_id: 'target-main', matches: ['echo'] }) as Record<string, any>;
    expect(value.sessionId).toBe('target-main');
    expect(value.conversation).toMatchObject({ kind: 'card' });
    expect(value.turns).toEqual([{ turn: 1, start: 1000, end: 2000, durationMs: 1000, outcome: 'completed' }]);
    expect(value.humanMessages.map((message: any) => message.excerpt)).toEqual(['visible human']);
    expect(value.calls).toEqual({ bash: 1 });
    expect(value.matches).toEqual([{ match: 'echo', count: 1 }]);
    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain('RESULT_SECRET');
    expect(serialized).not.toContain('COMMAND_SECRET');
    expect(f.app.hostMetrics().work.work['digest-project'].count).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(value, null, 2).length).toBeLessThanOrEqual(7600);
  });

  it('refuses an unauthorized, cross-Hub, standalone, delegated, or unknown target before reading history', async () => {
    const { history, digest } = await setup();
    for (const [target, caller] of [
      ['foreign-session', 'manager-session'],
      ['standalone-target', 'manager-session'],
      ['target-card-delegate', 'standalone'],
      ['target-standalone-delegate', 'standalone'],
      ['unreadable-target', 'standalone'],
      ['ghost-session', 'manager-session'],
      ['target-main', 'stranger'],
    ] as const) {
      await expect(digest({ session_id: target }, caller)).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    }
    expect(history).not.toHaveBeenCalled();
  });

  it('lets a standalone chat digest card conversations of every Hub and a root standalone conversation', async () => {
    const { digest, target, foreignTask } = await setup();
    const own = await digest({ session_id: 'target-main' }, 'standalone') as { conversation: Record<string, unknown> };
    expect(own.conversation).toMatchObject({ kind: 'card', taskId: target.id });
    const foreign = await digest({ session_id: 'foreign-session' }, 'standalone') as { conversation: Record<string, unknown> };
    expect(foreign.conversation).toMatchObject({ kind: 'card', taskId: foreignTask.id });
    const standalone = await digest({ session_id: 'standalone-target' }, 'standalone') as { conversation: Record<string, unknown> };
    expect(standalone.conversation).toEqual({ kind: 'standalone' });
  });

  it('rechecks authorization after the awaited history read and drops the result when it changed', async () => {
    for (const options of [{ revokeOnRead: true }, { revalidate: 'kind' as const }, { revalidate: 'hub' as const }, { revalidate: 'standalone-to-card' as const }]) {
      const { history, digest } = await setup(options);
      const caller = options.revalidate === 'standalone-to-card' ? 'standalone' : 'manager-session';
      const target = options.revalidate === 'standalone-to-card' ? 'standalone-target' : 'target-main';
      await expect(digest({ session_id: target }, caller)).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
      expect(history).toHaveBeenCalledTimes(1);
    }
  });

  it('shares the read allowance with read_conversation and reads no history when capped', async () => {
    const { events, history, read, digest } = await setup();
    events.set('target-main', [user(1, 'h1', { kind: 'user' }, 'one')]);
    for (let index = 0; index < 60; index += 1) await read({ session_id: 'target-main', limit: 1 });
    expect(history).toHaveBeenCalledTimes(60);
    await expect(digest({ session_id: 'target-main' })).rejects.toMatchObject({ code: 'READ_RATE_LIMITED' });
    expect(history).toHaveBeenCalledTimes(60);
    await expect(digest({ session_id: 'target-main' }, 'standalone')).resolves.toBeDefined();
    expect(history).toHaveBeenCalledTimes(61);
  });

  it('keeps the newest turns under max_turns and reports the omission', async () => {
    const { events, digest } = await setup();
    events.set('target-main', [
      { type: 'turn/start', seq: 1, time: 1000, data: { turn: 1 } },
      { type: 'turn/end', seq: 2, time: 1500, data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'turn/start', seq: 3, time: 2000, data: { turn: 2 } },
      { type: 'turn/end', seq: 4, time: 2500, data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } } },
      { type: 'turn/start', seq: 5, time: 3000, data: { turn: 3 } },
      { type: 'turn/end', seq: 6, time: 3500, data: { turn: 3, reason: { kind: 'error', error: { message: 'boom' } } } },
    ]);
    const value = await digest({ session_id: 'target-main', max_turns: 2 }) as { turns: Array<{ turn: number; outcome: string }>; turnsTotal: number; turnsOmitted: number };
    expect(value.turns.map(turn => [turn.turn, turn.outcome])).toEqual([[2, 'aborted'], [3, 'error']]);
    expect(value.turnsTotal).toBe(3);
    expect(value.turnsOmitted).toBe(1);
  });
});