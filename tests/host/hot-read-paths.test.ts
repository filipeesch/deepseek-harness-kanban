import { afterEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { HubTask } from '../../src/shared/types.js';
import { registerTaskExecutionGuards } from '../../src/index.js';
import { registerTaskContextInjection } from '../../src/host/task-context.js';
import { registerStageNotice } from '../../src/host/stage-notice.js';
import { registerScriptedHandoffInjection } from '../../src/host/scripted-handoff.js';
import { registerHeldMessageBatch } from '../../src/host/held-message-batch.js';
import { createInstructionUpdateContext } from '../../src/host/stage-instruction-update.js';
import { resolveHubSkillScope } from '../../src/host/hub-skill-scope.js';
import { authorizeTranscript, type ConversationAccessPorts } from '../../src/host/conversation-access.js';
import { fixture } from './helpers.js';
import { countStructuredClones, freezeStoredState, isHubClone } from '../support/repository-view-guards.js';

const at = '2026-01-01T00:00:00.000Z';
const TASKS = 150;
const FLOW = [
  'name: Flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '  - id: apply',
  '    label: Apply',
  '    on_enter_prompt: Do the work.',
  '  - id: done',
  '    label: Done',
  '',
].join('\n');

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function taskAt(index: number, projectId: string, boardId: string, effectiveCwd: string): HubTask {
  const id = 'task-' + index;
  return {
    id, boardId, projectId, title: 'Task ' + index, description: 'Task description ' + index,
    columnId: 'backlog', position: index, sessionIds: [], closedSessionIds: [],
    effectiveCwd, worktree: null, operation: null, createdAt: at, updatedAt: at,
    stageEntry: { id: 'entry-' + index, columnId: 'backlog', stageIdentity: 'backlog', enteredAt: at },
  };
}

async function largeFrozenFixture() {
  const f = await fixture();
  cleanups.push(async () => { await f.close(); });
  await f.store.setWorkflow(FLOW);
  const tasks = Array.from({ length: TASKS }, (_, index) => taskAt(index, f.project.id, f.board.id, f.projectPath));
  await f.store.transact(draft => { draft.tasks.push(...tasks); });
  const stored = f.hubs.requireHub(f.hub.id);
  stored.tasks[0]!.sessionIds = ['session-op'];
  stored.tasks[1]!.sessionIds = ['session-ok'];
  stored.tasks[0]!.operation = { id: 'operation-1', phase: 'switching' } as never;
  freezeStoredState(f.hubs);
  return { f, stored };
}

function cloneCounter() {
  return countStructuredClones();
}

describe('hot read paths over a frozen 150-task Hub', () => {
  it('rejects a task with a directory operation and makes zero Hub copies in both guards', async () => {
    const { f } = await largeFrozenFixture();
    const ctx = new Context();
    const assertExecutionContext = vi.fn(async () => {});
    const dispose = registerTaskExecutionGuards(ctx, f.app.locator, { assertExecutionContext });
    const signal = new AbortController().signal;
    const agent = (id: string) => ({ id: SessionId(id) } as Agent);
    const counter = cloneCounter();
    try {
      const rejected = await ctx.waterfall('agent/pre-step', { agent: agent('session-op'), turn: 1, step: 1, modelSelection: { provider: 'fixture', model: 'fixture' }, signal, messages: [] }, async () => ({ kind: 'enter' as const, messages: [] }));
      expect(rejected.kind).toBe('reject');
      const entered = await ctx.waterfall('agent/pre-step', { agent: agent('session-ok'), turn: 1, step: 1, modelSelection: { provider: 'fixture', model: 'fixture' }, signal, messages: [] }, async () => ({ kind: 'enter' as const, messages: [] }));
      expect(entered.kind).toBe('enter');
      const stream = await ctx.waterfall('llm/stream', { provider: 'fixture', model: 'fixture', messages: [], sessionId: SessionId('session-ok'), signal }, async function* () { yield { type: 'text', text: 'ok' } as never; });
      for await (const _chunk of stream) { /* consume */ }
      expect(assertExecutionContext).toHaveBeenCalled();
    } finally { counter.restore(); dispose(); }
    expect(counter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);
  });

  it('runs the full pre-step chain without a Hub copy and keeps the same messages as the copy-based path', async () => {
    const { f } = await largeFrozenFixture();
    const runChain = async (locator: { viewBySession(id: string): ReturnType<typeof f.app.locator.viewBySession> }) => {
      const ctx = new Context();
      const history = { read: async () => ({ events: [] }) };
      const disposers = [
        registerTaskExecutionGuards(ctx, locator as never, { assertExecutionContext: async () => {} }),
        registerTaskContextInjection(ctx, locator as never, { history, report: vi.fn() }),
        registerStageNotice(ctx, locator as never, { history, report: vi.fn() }),
        registerScriptedHandoffInjection(ctx, { locateBySession: id => locator.viewBySession(id), events: async () => [], reserve: () => () => {}, accept: async () => {}, report: vi.fn() }),
      ];
      const batch = registerHeldMessageBatch(ctx, { locateBySession: id => locator.viewBySession(id), events: async () => [], pending: () => [], release: async () => {}, releaseOthers: async () => {}, retireEntry: async () => {}, checkpoint: async () => true, report: vi.fn() });
      const signal = new AbortController().signal;
      const messages = [createUserMessage({ content: [{ type: 'text', text: 'Hello' }], source: { kind: 'user' } })];
      const decision = await ctx.waterfall('agent/pre-step', { agent: { id: SessionId('session-ok') } as Agent, turn: 1, step: 1, modelSelection: { provider: 'fixture', model: 'fixture' }, signal, messages }, async () => ({ kind: 'enter' as const, messages }));
      batch.dispose();
      for (const dispose of disposers.reverse()) dispose();
      if (decision.kind !== 'enter') throw new Error('expected enter');
      return decision.messages;
    };
    const counter = cloneCounter();
    let messages: unknown[];
    try {
      messages = await runChain({ viewBySession: id => f.app.locator.viewBySession(id) });
    } finally { counter.restore(); }
    expect(counter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);
    const copyLocator = { viewBySession: (id: string) => f.hubs.findTaskBySession(id) as never };
    const copyMessages = await runChain(copyLocator);
    const shape = (value: unknown[]) => value.map(message => {
      const entry = message as { role?: unknown; content?: unknown; source?: unknown };
      return { role: entry.role, content: entry.content, source: entry.source };
    });
    expect(JSON.stringify(shape(messages))).toBe(JSON.stringify(shape(copyMessages)));
    expect(messages).toHaveLength(2);
  });

  it('reads stage-instruction, Hub-skill scope, and conversation-access paths without a Hub copy', async () => {
    const { f } = await largeFrozenFixture();
    const bySession = (sessionId: string) => { const located = f.app.locator.viewBySession(sessionId); return located === undefined ? undefined : { hubId: located.hubId, taskId: located.task.id }; };
    const byTask = (taskId: string) => { const located = f.app.locator.viewByTask(taskId); return located === undefined ? undefined : { hubId: located.hubId }; };
    const ports: ConversationAccessPorts = {
      bySession,
      byTask,
      lineage: async () => undefined,
      workspaces: async () => [],
      hubs: () => f.app.locator.viewHubs().map(hub => ({ id: hub.id, projects: hub.projects.map(project => ({ ...(project.workspaceId === undefined ? {} : { workspaceId: project.workspaceId }) })) })),
    };
    const counter = cloneCounter();
    let rendered: string | undefined;
    let scope: Awaited<ReturnType<typeof resolveHubSkillScope>>;
    let access: Awaited<ReturnType<typeof authorizeTranscript>>;
    try {
      const render = createInstructionUpdateContext({ locator: f.app.locator });
      rendered = render({ agent: { id: 'session-ok' } });
      scope = await resolveHubSkillScope({ locator: { bySession }, lineage: async () => undefined, workspaces: async () => [], hubs: () => [] }, 'session-ok');
      access = await authorizeTranscript(ports, 'session-ok', 'session-ok');
    } finally { counter.restore(); }
    expect(rendered).toBe('');
    expect(scope).toEqual({ hubId: f.hub.id, via: 'card' });
    expect(access).toEqual({ kind: 'card', hubId: f.hub.id, taskId: 'task-1' });
    expect(counter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);
  });
});

