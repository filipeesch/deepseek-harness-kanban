import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { Session, SessionId, SessionLogOffset, SessionSeq, SESSION_FORMAT_VERSION, type SessionEvent } from '@deepseek-ai/dsh-session';
import type { SandboxExecutionPolicy, ConfinedArgv } from '@deepseek-ai/dsh-sandbox';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { devNull } from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { createNativePorts } from '../../src/host/native.js';
import type { SessionHistory } from '../../src/host/session-history.js';
import type { GitProject, Project, BoardState } from '../../src/shared/types.js';
import { registerTaskExecutionGuards } from '../../src/index.js';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));
// Count the filesystem path reads the ownership scan starts, so its bound is a
// measured fact rather than an assumption about the loop shape.
const { pathProbe } = vi.hoisted(() => ({ pathProbe: { delayMs: 0, inFlight: 0, peak: 0 } }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const realpath = actual.realpath as (...args: unknown[]) => Promise<string>;
  return {
    ...actual,
    async realpath(...args: unknown[]): Promise<string> {
      pathProbe.inFlight += 1;
      pathProbe.peak = Math.max(pathProbe.peak, pathProbe.inFlight);
      try {
        if (pathProbe.delayMs > 0) await new Promise<void>(resolve => setTimeout(resolve, pathProbe.delayMs));
        return await realpath(...args);
      } finally {
        pathProbe.inFlight -= 1;
      }
    },
  };
});
type Inspection = SessionHistory;
type Projection = Awaited<ReturnType<Context['sessionController']['projections']>>;
const fixturesRoot = resolve('tests/native');
let root: string;
let project: GitProject;

class Child extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = undefined;
  kill = vi.fn(() => { queueMicrotask(() => this.emit('close', null, 'SIGTERM')); return true; });
}
function output(options: { code?: number | null; stdout?: string; stderr?: string; signal?: string } = {}) {
  spawnMock.mockImplementation(() => {
    const child = new Child();
    queueMicrotask(() => {
      if (options.stdout) child.stdout.emit('data', Buffer.from(options.stdout));
      if (options.stderr) child.stderr.emit('data', Buffer.from(options.stderr));
      child.emit('close', options.code ?? 0, options.signal ?? null);
    });
    return child as unknown as ReturnType<typeof spawn>;
  });
}
function envelope(type: string, data: unknown, seq = 0): SessionEvent {
  return { type, data, seq: SessionSeq(seq), time: 1 } as SessionEvent;
}
function fixture() {
  const id = SessionId('a');
  const meta: Inspection['header'] = { id, version: SESSION_FORMAT_VERSION, createdAt: 1, isSeeded: false, cwd: root };
  const session = Session.create(id, [], meta);
  let cwd = root;
  const agent = { id, session, status: 'idle', inbox: { nextTurn: [], nextStep: [] } } as unknown as Agent;
  const live = new Map([[id as string, session]]);
  const inspections = new Map<string, Inspection>([['a', { header: meta, events: [], inheritedEventCount: SessionLogOffset(0) }]]);
  const projection = vi.fn<Context['sessionController']['projections']>().mockResolvedValue({ kind: 'sequenced', asOfSeq: -1, values: {} });
  const create = vi.fn<Context['sessionController']['create']>().mockResolvedValue({ sessionId: SessionId('new') });
  const history = {
    read: vi.fn(async (key: string) => {
      const value = inspections.get(key);
      if (!value) throw new Error('session missing');
      return value;
    }),
    locate: vi.fn(async (key: string) => key === 'a' ? { kind: 'jsonl', path: '/sessions/session-a/session.v4.jsonl.zstd', revision: 'r1' } : undefined),
  };
  const resolveAgent = vi.fn<Context['sessionController']['resolveAgent']>().mockResolvedValue({ agent });
  const prompt = vi.fn<Context['sessionController']['prompt']>().mockResolvedValue({ accepted: true });
  const list = vi.fn<Context['sessionController']['list']>().mockResolvedValue({ items: [] });
  const waterfall = vi.fn().mockResolvedValue([]);
  const set = vi.fn<Context['workingDirectory']['set']>().mockImplementation(async (_agent, path) => { cwd = path; return path; });
  const getDirectory = vi.fn<Context['workingDirectory']['get']>().mockImplementation(() => cwd);
  const ensure = vi.fn<Context['workingDirectory']['ensure']>().mockImplementation(async () => cwd);
  const archiveSession = vi.fn<Context['workspaceRegistry']['archiveSession']>().mockResolvedValue(undefined);
  type TestWorkspaceRecord = {
    id: string; path: string; title: string; sessionIds: string[]; hidden: boolean;
    attachSession: (id: string) => Promise<void>;
    setTitle: (title: string) => Promise<void>;
    setHidden: (hidden: boolean) => Promise<void>;
  };
  const workspaceByPath = new Map<string, TestWorkspaceRecord>();
  let workspaceCount = 0;
  const makeWorkspace = (path: string, title: string, hidden = false): TestWorkspaceRecord => {
    const value: TestWorkspaceRecord = {
      id: 'workspace-' + (++workspaceCount), path, title, sessionIds: [], hidden,
      attachSession: vi.fn(async id => { value.sessionIds.push(id); }),
      setTitle: async next => { value.title = next; },
      setHidden: async next => { value.hidden = next; },
    };
    return value;
  };
  const resolveWorkspace = vi.fn(async (path: string) => workspaceByPath.get(path));
  const createWorkspace = vi.fn(async (path: string, options?: { title?: string; hidden?: boolean } | string) => {
    const existing = workspaceByPath.get(path);
    if (existing) return existing;
    // The visibility-capable registry reads a positional argument as its options object.
    const title = typeof options === 'string' ? path.split('/').filter(Boolean).pop() ?? path : options?.title ?? path;
    const hidden = typeof options === 'object' && options?.hidden === true;
    const value = makeWorkspace(path, title, hidden);
    workspaceByPath.set(path, value);
    return value;
  });
  const getWorkspace = vi.fn((id: string) => [...workspaceByPath.values()].find(value => value.id === id));
  const listWorkspaces = vi.fn(() => [...workspaceByPath.values()]);
  const workspaceRegistry = { archiveSession, resolveByPath: resolveWorkspace, create: createWorkspace, get: getWorkspace, list: listWorkspaces };
  const policies = new Map<string, SandboxExecutionPolicy>([['a', { mode: 'workspace-write', workspaceRoot: root, sessionId: id }]]);
  const fallback: SandboxExecutionPolicy = { mode: 'read-only', workspaceRoot: root };
  const resolvePolicy = vi.fn<Context['sandboxPolicy']['resolve']>().mockImplementation((request) =>
    request?.session ? policies.get(request.session.id) ?? fallback : fallback);
  const wrapped: ConfinedArgv = { argv: ['native-runner', '--', 'git', 'status'], enforcement: 'full', denialSignatures: ['operation not permitted'], runnerFailureRules: [{ fatalSignatures: ['runner setup failed'] }] };
  const confine = vi.fn<Context['sandbox']['confine']>().mockResolvedValue(wrapped);
  const services: Record<string, unknown> = { sandboxPolicy: { resolve: resolvePolicy }, sandbox: { confine } };
  const ctx = {
    sessionController: { create, projections: projection, resolveAgent, prompt, list },
    sessions: { get: (key: string) => live.get(key), list: () => [...live.values()] },
    agents: { get: (key: string) => key === 'a' ? agent : undefined },
    workingDirectory: { get: getDirectory, set, ensure }, workspaceRegistry,
    waterfall, get: (key: string) => services[key],
  } as unknown as Context;
  return { ...createNativePorts(ctx, { history }), ctx, agent, session, live, inspections, projection, create, history,
    resolveAgent, prompt, list, waterfall, set, getDirectory, ensure, archiveSession, workspaceByPath, makeWorkspace, createWorkspace, getWorkspace, listWorkspaces, resolveWorkspace, workspaceRegistry, resolvePolicy, policies, fallback, wrapped, confine, services };
}

beforeEach(async () => {
  root = await mkdtemp(join(fixturesRoot, '.fixture-'));
  project = { id: 'p', projectKey: 'p', name: 'Project', projectPath: root, gitRootPath: root };
  spawnMock.mockReset();
  output();
});
afterEach(async () => {
  // Verify the resolved deletion target is our own test fixture, never a project/Git root.
  if (!root.startsWith(join(fixturesRoot, '.fixture-'))) throw new Error('Unsafe test cleanup target');
  await rm(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('native conversations', () => {
  it('creates fresh sessions in the exact project directory without prompting or reusing an id', async () => {
    const f = fixture();
    const sub = join(root, 'packages', 'api'); await mkdir(sub, { recursive: true });
    expect(await f.sessions.create(sub)).toBe('new');
    expect(f.create).toHaveBeenCalledWith({ cwd: sub });
    expect(f.prompt).not.toHaveBeenCalled();
    await expect(f.sessions.create(join(root, 'missing'))).rejects.toThrow();
  });
  it.each([true, false])('checks access between allocation and native workspace attachment (authorized: %s)', async retained => {
    const f = fixture();
    const workspace = f.makeWorkspace(root, 'Project');
    f.workspaceByPath.set(root, workspace);
    let permitted = true;
    f.create.mockImplementationOnce(async () => {
      permitted = retained;
      return { sessionId: SessionId('a') };
    });
    const create = f.sessions.create(root, workspace.id, async () => {
      if (!permitted) throw new Error('Permission revoked');
    });
    if (retained) {
      await expect(create).resolves.toBe('a');
      expect(workspace.attachSession).toHaveBeenCalledExactlyOnceWith('a');
      expect(f.archiveSession).not.toHaveBeenCalled();
    } else {
      await expect(create).rejects.toThrow('Permission revoked');
      expect(workspace.attachSession).not.toHaveBeenCalled();
      expect(f.archiveSession).toHaveBeenCalledWith('a');
    }
    expect(f.create).toHaveBeenCalledExactlyOnceWith({ cwd: root });
  });

  it('reports ownership from the exact directory when the cached list hint says outside', async () => {
    const f = fixture();
    const cold = SessionId('cold');
    // The cached list projection (header cwd) disagrees with the persisted log.
    f.list.mockResolvedValue({ items: [{ sessionId: cold, cwd: '/elsewhere', agentAvailable: false, updatedAt: 1, running: false, blank: false, projections: { kind: 'sequenced', asOfSeq: 1, values: { workingDirectory: '/elsewhere' } } }] } as never);
    f.projection.mockResolvedValue({ kind: 'migration-required', values: {} } as unknown as Projection);
    f.inspections.set('cold', {
      header: { id: cold, version: SESSION_FORMAT_VERSION, createdAt: 1, isSeeded: false, cwd: '/elsewhere' },
      events: [envelope('working-directory/change', { cwd: root })],
      inheritedEventCount: SessionLogOffset(1),
    });
    const topology = await f.sessions.topology(root);
    expect(topology.related.find(value => value.sessionId === 'cold')).toEqual({ sessionId: 'cold', directory: root });
  });

  it.each([true, false])('checks access after resolving the live session for its title (authorized: %s)', async retained => {
    const f = fixture();
    const rename = vi.fn();
    f.services.sessionTitle = { rename };
    let permitted = true;
    f.resolveAgent.mockImplementationOnce(async () => {
      permitted = retained;
      return { agent: f.agent };
    });
    const revoked = new Error('Permission revoked');
    const title = f.sessions.title!('a', ' Reviewer ', async () => {
      if (!permitted) throw revoked;
    });
    if (retained) {
      await expect(title).resolves.toBeUndefined();
      expect(rename).toHaveBeenCalledExactlyOnceWith(f.session, 'Reviewer');
    } else {
      await expect(title).rejects.toBe(revoked);
      expect(rename).not.toHaveBeenCalled();
    }
    expect(f.resolveAgent).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('refuses a directory write when access is revoked during resolution', async () => {
    const f = fixture();
    const destination = join(root, 'tree');
    await mkdir(destination);
    let allowed = true;
    f.resolveAgent.mockImplementationOnce(async () => {
      allowed = false;
      return { agent: f.agent };
    });
    const revoked = new Error('Permission revoked');
    await expect(f.sessions.setDirectory('a', destination, undefined, async () => {
      if (!allowed) throw revoked;
    })).rejects.toBe(revoked);
    expect(f.resolveAgent).toHaveBeenCalledOnce();
    expect(f.set).not.toHaveBeenCalled();
  });

  it('keeps identity when changing the native effective directory', async () => {
    const f = fixture(); const destination = join(root, 'tree'); await mkdir(destination);
    await f.sessions.setDirectory('a', destination);
    expect(f.resolveAgent).toHaveBeenCalledWith('a');
    expect(f.set).toHaveBeenCalledWith(f.agent, destination, undefined);
    expect(await f.sessions.directory('a')).toBe(destination);
    expect(f.create).not.toHaveBeenCalled();
    expect(f.session.header.cwd).toBe(root);
  });
  it('admits an existing canonical base directory without recovering, activating, prompting, or granting access', async () => {
    const f = fixture(); await f.sessions.validateDirectory('a', root);
    expect(f.ensure).not.toHaveBeenCalled(); expect(f.resolveAgent).not.toHaveBeenCalled();
    expect(f.prompt).not.toHaveBeenCalled(); expect(f.set).not.toHaveBeenCalled(); expect(f.resolvePolicy).not.toHaveBeenCalled();
  });
  it('admits the exact ready worktree project subdirectory instead of its immutable original header cwd', async () => {
    const f = fixture(); const expected = join(root, 'ready-tree', 'packages', 'api'); await mkdir(expected, { recursive: true });
    await f.sessions.setDirectory('a', expected); await f.sessions.validateDirectory('a', expected);
    expect(f.session.header.cwd).toBe(root); expect(f.ensure).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled();
  });
  it('leaves a raw missing worktree visible for recovery but refuses execution rather than falling back to the original base', async () => {
    const f = fixture(); const missing = join(root, 'missing-tree'); f.getDirectory.mockReturnValue(missing);
    expect(await f.sessions.directory('a')).toBe(missing);
    await expect(f.sessions.validateDirectory('a', missing)).rejects.toMatchObject({ code: 'SESSION_CONTEXT_UNAVAILABLE' });
    expect(await f.sessions.directory('a')).toBe(missing); expect(f.ensure).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled();
  });
  it('rejects a native-origin recovery to the original base even when the task metadata still names an existing ready tree', async () => {
    const f = fixture(); const expected = join(root, 'ready-tree'); await mkdir(expected); await f.sessions.setDirectory('a', expected);
    await f.ctx.workingDirectory.set(f.agent, root);
    await expect(f.sessions.validateDirectory('a', expected)).rejects.toMatchObject({ code: 'CONTEXT_MISMATCH' });
    expect(await f.sessions.directory('a')).toBe(root); expect(f.ensure).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled();
  });
  it('refuses a missing native effective directory even when the expected base and immutable header are valid', async () => {
    const f = fixture(); f.getDirectory.mockReturnValue(join(root, 'missing-current'));
    await expect(f.sessions.validateDirectory('a', root)).rejects.toMatchObject({ code: 'SESSION_CONTEXT_UNAVAILABLE' });
    expect(f.ensure).not.toHaveBeenCalled(); expect(f.set).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled();
  });
  it('refuses a missing base directory rather than treating a recorded matching string as sufficient', async () => {
    const f = fixture(); const missing = join(root, 'missing-base'); f.getDirectory.mockReturnValue(missing);
    await expect(f.sessions.validateDirectory('a', missing)).rejects.toMatchObject({ code: 'SESSION_CONTEXT_UNAVAILABLE' });
    expect(f.ensure).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled();
  });
  it('requires a canonical expected path but compares the actual native directory canonically', async () => {
    const f = fixture(); const alias = join(root, 'alias'); await symlink(root, alias);
    await expect(f.sessions.validateDirectory('a', alias)).rejects.toMatchObject({ code: 'CONTEXT_MISMATCH' });
    f.getDirectory.mockReturnValue(alias); await f.sessions.validateDirectory('a', root);
    expect(f.ensure).not.toHaveBeenCalled(); expect(f.resolvePolicy).not.toHaveBeenCalled();
  });
  it('validates a cold exact projected directory without resuming its Agent or trusting the original header', async () => {
    const f = fixture(); const expected = join(root, 'cold-tree', 'api'); await mkdir(expected, { recursive: true }); f.live.clear();
    f.projection.mockResolvedValue({ kind: 'sequenced', asOfSeq: 1, values: { workingDirectory: expected } });
    await f.sessions.validateDirectory('a', expected); expect(f.resolveAgent).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled(); expect(f.ensure).not.toHaveBeenCalled();
  });
  it('rejects a native directory commit occurring while canonical validation awaited filesystem I/O', async () => {
    const f = fixture(); const expected = join(root, 'ready-tree'); await mkdir(expected);
    f.getDirectory.mockReturnValueOnce(expected).mockReturnValueOnce(root);
    await expect(f.sessions.validateDirectory('a', expected)).rejects.toMatchObject({ code: 'CONTEXT_CHANGED' });
    expect(f.prompt).not.toHaveBeenCalled(); expect(f.ensure).not.toHaveBeenCalled();
  });

  it('blocks the real native adapter at post-assembly admission after native recovery from a missing tree', async () => {
    const f = fixture(); const expected = join(root, 'missing-tree'); f.getDirectory.mockReturnValue(expected);
    f.ensure.mockImplementation(async () => { f.getDirectory.mockReturnValue(root); return root; });
    await f.ctx.workingDirectory.ensure(f.agent); // Simulate the published assembly hook's native recovery before pre-step.
    const events = new Context(); const model = vi.fn();
    const dispose = registerTaskExecutionGuards(events, { viewBySession: (id: string) => id === 'a' ? { task: { sessionIds: ['a'] } } : undefined } as never, { assertExecutionContext: id => f.sessions.validateDirectory(id, expected) });
    try {
      await expect(events.waterfall('agent/pre-step', { agent: f.agent, turn: 1, step: 1, modelSelection: { provider: 'fixture', model: 'fixture' }, signal: new AbortController().signal, messages: [] }, async () => { model(); return { kind: 'enter' as const, messages: [] }; })).rejects.toMatchObject({ code: 'SESSION_CONTEXT_UNAVAILABLE' });
      expect(model).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled(); expect(await f.sessions.directory('a')).toBe(root);
    } finally { dispose(); }
  });
  it('blocks the real native adapter after downstream request middleware commits native directory drift', async () => {
    const f = fixture(); const expected = join(root, 'ready-tree', 'api'); await mkdir(expected, { recursive: true }); await f.sessions.setDirectory('a', expected);
    const events = new Context(); const model = vi.fn();
    const dispose = registerTaskExecutionGuards(events, { viewBySession: (id: string) => id === 'a' ? { task: { sessionIds: ['a'] } } : undefined } as never, { assertExecutionContext: id => f.sessions.validateDirectory(id, expected) });
    // Simulate a request-configuration middleware committing directory drift before the model stream.
    await f.ctx.workingDirectory.set(f.agent, root);
    const signal = new AbortController().signal;
    const stream = await events.waterfall('llm/stream', { provider: 'test', model: 'test', messages: [], sessionId: SessionId('a'), signal }, async function* () {
      model(); yield { type: 'text', text: 'ok' } as never;
    });
    try {
      await expect((async () => { for await (const _chunk of stream) { /* consume */ } })()).rejects.toMatchObject({ code: 'CONTEXT_MISMATCH' });
      expect(model).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled(); expect(f.ensure).not.toHaveBeenCalled();
    } finally { dispose(); }
  });

  it.each(['turn', 'job', 'subagent', 'schedule'])('waits for native %s activity, never cancelling it', async (kind) => {
    const f = fixture(); f.waterfall.mockResolvedValue([{ kind, items: [{ id: 'busy' }] }]);
    expect(await f.sessions.isIdle('a')).toBe(false);
    await expect(f.sessions.setDirectory('a', root)).rejects.toMatchObject({ code: 'SESSION_ACTIVE' });
    await expect(f.sessions.archive('a')).rejects.toMatchObject({ code: 'SESSION_ACTIVE' });
    expect(f.set).not.toHaveBeenCalled(); expect(f.archiveSession).not.toHaveBeenCalled();
    expect(f.waterfall).toHaveBeenCalledWith('workspace/session-activity', { sessionId: 'a' }, expect.any(Function));
  });
  it('rechecks native activity after resolving a cold Agent', async () => {
    const f = fixture(); f.waterfall.mockResolvedValueOnce([]).mockResolvedValueOnce([{ kind: 'turn' }]);
    await expect(f.sessions.setDirectory('a', root)).rejects.toMatchObject({ code: 'SESSION_ACTIVE' });
    expect(f.resolveAgent).toHaveBeenCalledOnce(); expect(f.set).not.toHaveBeenCalled();
  });
  it('fails closed on missing exact activity projections', async () => {
    const f = fixture(); f.projection.mockResolvedValue({ kind: 'migration-required', values: {} });
    await expect(f.sessions.isIdle('a')).rejects.toMatchObject({ code: 'SESSION_STATE_UNAVAILABLE' });
  });
  it('recognizes open boundaries, queued inbox input, pending approvals, and continued questions', async () => {
    const f = fixture();
    f.projection.mockResolvedValue({ kind: 'sequenced', asOfSeq: 1, values: { turnBoundary: { openTurnStartSeq: 0 } } } as unknown as Projection);
    expect(await f.sessions.isIdle('a')).toBe(false);
    f.projection.mockResolvedValue({ kind: 'sequenced', asOfSeq: 1, values: { userQuestions: { active: [{ callId: 'q', state: 'continued' }] } } } as unknown as Projection);
    expect(await f.sessions.isIdle('a')).toBe(false);
    f.projection.mockResolvedValue({ kind: 'sequenced', asOfSeq: 1, values: {} });
    const previous = f.inspections.get('a')!;
    f.inspections.set('a', { ...previous, events: [envelope('approval/asked', { id: 'approval' })] });
    expect(await f.sessions.isIdle('a')).toBe(false);
    f.inspections.set('a', { ...previous, events: [envelope('approval/asked', { id: 'approval' }), envelope('approval/decided', { id: 'approval' }, 1)] });
    expect(await f.sessions.isIdle('a')).toBe(true);
    expect(f.history.read).toHaveBeenCalled();
  });
  it('does not mistake a non-waking cwd notice for activity, but blocks queued turns', async () => {
    const f = fixture();
    Object.assign(f.agent.inbox, { nextStep: [{ source: { kind: 'working-directory' } }] });
    expect(await f.sessions.isIdle('a')).toBe(true);
    Object.assign(f.agent.inbox, { nextTurn: [{ source: { kind: 'user' } }] });
    expect(await f.sessions.isIdle('a')).toBe(false);
  });
  it('does not declare a cold open turn or queued turn idle when boundary hints are absent', async () => {
    const f = fixture(); f.live.clear();
    const original = f.inspections.get('a')!;
    f.inspections.set('a', { ...original, events: [envelope('turn/start', { turn: 1 })] });
    expect(await f.sessions.isIdle('a')).toBe(false);
    f.inspections.set('a', original);
    f.projection.mockResolvedValue({ kind: 'sequenced', asOfSeq: 1, values: { inbox: { 'next-turn': [{}], 'next-step': [] } } } as unknown as Projection);
    expect(await f.sessions.isIdle('a')).toBe(false);
  });
  it.each(['turn', 'job', 'subagent', 'schedule'])('reports %s activity with the facts behind it', async (kind) => {
    const f = fixture(); f.waterfall.mockResolvedValue([{ kind, items: [{ id: 'busy', label: 'busy label' }] }]);
    const report = await f.sessions.idleReport!('a');
    expect(report.idle).toBe(false);
    expect(report.blockers[0]).toMatchObject({ family: kind });
    if (kind === 'job' || kind === 'schedule') expect(report.blockers[0]).toMatchObject({ id: 'busy', label: 'busy label' });
    expect(await f.sessions.isIdle('a')).toBe(false);
  });
  it('keeps the report and the boolean verdict in agreement for every blocker family', async () => {
    const f = fixture();
    f.waterfall.mockResolvedValue([{ kind: 'job', items: [] }]);
    expect((await f.sessions.idleReport!('a')).blockers).toEqual([{ family: 'job', label: 'job' }]);
    expect(await f.sessions.isIdle('a')).toBe((await f.sessions.idleReport!('a')).idle);
    f.waterfall.mockResolvedValue([]);
    const agent = f.agent as unknown as { status: string; inbox: { nextTurn: unknown[] } };
    agent.status = 'active';
    expect((await f.sessions.idleReport!('a')).blockers).toEqual([{ family: 'turn' }]);
    expect(await f.sessions.isIdle('a')).toBe(false);
    agent.status = 'idle'; agent.inbox.nextTurn = [{ source: { kind: 'user' } }];
    expect((await f.sessions.idleReport!('a')).blockers).toEqual([{ family: 'inbox' }]);
    expect(await f.sessions.isIdle('a')).toBe(false);
    agent.inbox.nextTurn = [];
    f.projection.mockResolvedValue({ kind: 'sequenced', asOfSeq: 1, values: { turnBoundary: { openTurnStartSeq: 0 } } } as unknown as Projection);
    expect((await f.sessions.idleReport!('a')).blockers).toEqual([{ family: 'turn' }]);
    f.projection.mockResolvedValue({ kind: 'sequenced', asOfSeq: 1, values: { userQuestions: { active: [{ callId: 'q' }] } } } as unknown as Projection);
    expect((await f.sessions.idleReport!('a')).blockers).toEqual([{ family: 'question' }]);
    expect(await f.sessions.isIdle('a')).toBe(false);
    f.projection.mockResolvedValue({ kind: 'sequenced', asOfSeq: 1, values: {} });
    const previous = f.inspections.get('a')!;
    f.inspections.set('a', { ...previous, events: [envelope('approval/asked', { id: 'approval' })] });
    expect((await f.sessions.idleReport!('a')).blockers).toEqual([{ family: 'approval' }]);
    f.inspections.set('a', previous);
    expect((await f.sessions.idleReport!('a')).idle).toBe(true);
    expect(await f.sessions.isIdle('a')).toBe(true);
  });
  it('fails closed with the same code when exact projections are unavailable', async () => {
    const f = fixture(); f.projection.mockResolvedValue({ kind: 'migration-required', values: {} });
    await expect(f.sessions.idleReport!('a')).rejects.toMatchObject({ code: 'SESSION_STATE_UNAVAILABLE' });
    await expect(f.sessions.isIdle('a')).rejects.toMatchObject({ code: 'SESSION_STATE_UNAVAILABLE' });
  });
  it('cancels a task job through the public registry with an explicit reason', async () => {
    const f = fixture(); const kill = vi.fn(() => 'requested' as const);
    Object.assign(f.ctx as object, { jobs: { kill } });
    expect(await f.sessions.cancelJob!('a', 'bash-1')).toBe('requested');
    expect(kill).toHaveBeenCalledWith('bash-1', 'a', expect.stringContaining('saved scripted result'));
  });
  it('reports a settled job without treating it as an error', async () => {
    const f = fixture(); Object.assign(f.ctx as object, { jobs: { kill: () => 'already-finished' } });
    expect(await f.sessions.cancelJob!('a', 'bash-1')).toBe('already-finished');
  });
  it('refuses a job another conversation owns', async () => {
    const f = fixture(); Object.assign(f.ctx as object, { jobs: { kill: () => { throw new Error('job bash-1 belongs to another session'); } } });
    await expect(f.sessions.cancelJob!('a', 'bash-1')).rejects.toMatchObject({ code: 'JOB_NOT_OWNED' });
  });
  it('fails closed when no job registry is mounted', async () => {
    const f = fixture();
    await expect(f.sessions.cancelJob!('a', 'bash-1')).rejects.toMatchObject({ code: 'JOBS_UNAVAILABLE' });
  });
  it('submits one ordinary native prompt to the selected session', async () => {
    const f = fixture(); await f.sessions.send('a', 'Implement the approved plan.');
    expect(f.prompt).toHaveBeenCalledWith({ sessionId: 'a', requestId: expect.any(String), mode: 'queue', content: [{ type: 'text', text: 'Implement the approved plan.' }] }, expect.any(AbortSignal));
    await expect(f.sessions.send('a', ' ')).rejects.toMatchObject({ code: 'EMPTY_PROMPT' });
    expect(f.prompt).toHaveBeenCalledOnce();
  });
  it('passes a stable workflow request identity through retries instead of minting another prompt', async () => {
    const f = fixture();
    f.prompt.mockRejectedValueOnce(new Error('uncertain admission')).mockResolvedValue({ accepted: true });
    await expect(f.sessions.send('a', 'Approved instruction', 'workflow-operation-42')).rejects.toThrow('uncertain admission');
    await f.sessions.send('a', 'Approved instruction', 'workflow-operation-42');
    expect(f.prompt.mock.calls.map(([request]) => request.requestId)).toEqual(['workflow-operation-42', 'workflow-operation-42']);
    await expect(f.sessions.send('a', 'Approved instruction', '')).rejects.toMatchObject({ code: 'INVALID_REQUEST_ID' });
  });
  it('joins concurrent same-ID admission and rejects conflicting text for an in-flight identity', async () => {
    const f = fixture(); let admit!: (value: { accepted: true }) => void;
    f.prompt.mockImplementation(() => new Promise((resolveAdmission) => { admit = resolveAdmission; }));
    const first = f.sessions.send('a', 'Approved instruction', 'stable');
    const retry = f.sessions.send('a', 'Approved instruction', 'stable');
    expect(f.prompt).toHaveBeenCalledOnce();
    await expect(f.sessions.send('a', 'Different instruction', 'stable')).rejects.toMatchObject({ code: 'PROMPT_ID_CONFLICT' });
    admit({ accepted: true });
    await Promise.all([first, retry]);
  });
  it('archives without force-stopping activity or erasing native histories', async () => {
    const f = fixture(); await f.sessions.archive('a');
    expect(f.archiveSession).toHaveBeenCalledWith('a');
    expect(f.create).not.toHaveBeenCalled(); expect(f.set).not.toHaveBeenCalled();
  });
  it('keeps agent execution, background activity, awaiting reply, and the latest settled turn independent; unread stays client-owned', async () => {
    const f = fixture();
    f.waterfall.mockResolvedValue([{ kind: 'turn' }, { kind: 'job', items: [{ id: 'job-1', label: 'Run tests' }] }]);
    f.projection.mockResolvedValue({ kind: 'sequenced', asOfSeq: 3, values: { userQuestions: { active: [{ callId: 'q' }] } } } as unknown as Projection);
    const snapshot = f.inspections.get('a')!;
    f.inspections.set('a', { ...snapshot, events: [envelope('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'Failed', code: 'UNKNOWN' } } }, 4)] });
    expect(await f.sessions.facts('a')).toEqual({
      running: true,
      background: [{ kind: 'job', label: 'Run tests' }],
      pending: { kinds: ['native-question'], queuedPrompts: 0 },
      settledTurn: { seq: 4, outcome: 'error' },
    });
    f.inspections.set('a', { ...snapshot, events: [envelope('turn/end', { turn: 1, reason: { kind: 'error' } }, 4), envelope('turn/end', { turn: 2, reason: { kind: 'completed' } }, 5)] });
    expect((await f.sessions.facts('a')).settledTurn).toEqual({ seq: 5, outcome: 'ok' });
  });
  it('does not count the queued instruction the host admitted itself as pending user work', async () => {
    const f = fixture();
    const inbox = f.agent.inbox as unknown as { nextTurn: unknown[] };
    inbox.nextTurn.push({ role: 'user', content: [], source: { kind: 'user', rpcId: 'auto-1' } });
    await f.sessions.send('a', 'Plan it.', 'auto-1');
    expect((await f.sessions.facts('a')).pending).toEqual({ kinds: [], queuedPrompts: 0 });
    // A prompt the user submitted stays user work, even next to the host's own instruction.
    inbox.nextTurn.push({ role: 'user', content: [], source: { kind: 'user', rpcId: 'user-1' } });
    expect((await f.sessions.facts('a')).pending).toEqual({ kinds: ['queued-prompt'], queuedPrompts: 1 });
  });
  it('protects cold shared worktrees using exact directories rather than immutable list cwd', async () => {
    const f = fixture(); const coldId = SessionId('cold'); const changed = join(root, 'external-tree', 'api');
    f.list.mockResolvedValue({ items: [{ sessionId: coldId, agentAvailable: false, running: false, updatedAt: 1, blank: false, cwd: root }] });
    f.projection.mockImplementation(async ({ sessionId }): Promise<Projection> => sessionId === coldId
      ? { kind: 'sequenced', asOfSeq: 0, values: { workingDirectory: changed } }
      : { kind: 'sequenced', asOfSeq: 0, values: {} });
    expect((await f.sessions.topology(root)).related).toEqual([{ sessionId: coldId, directory: changed }, { sessionId: 'a', directory: root }]);
    expect(f.resolveAgent).not.toHaveBeenCalled(); expect(f.history.read).not.toHaveBeenCalled();
  });
  it('narrows a shared-tree scan to the target path without reading unrelated cold sessions', async () => {
    const f = fixture(); const within = join(root, 'tree'); await mkdir(within); await mkdir(join(root, 'other'));
    const cold = SessionId('cold'); const unrelated = SessionId('unrelated');
    f.list.mockResolvedValue({ items: [
      { sessionId: cold, agentAvailable: false, running: false, updatedAt: 1, blank: false, cwd: root, formatStatus: 'current', projections: { kind: 'sequenced', asOfSeq: 1, values: { workingDirectory: join(within, 'api') } } },
      { sessionId: unrelated, agentAvailable: false, running: false, updatedAt: 1, blank: false, cwd: join(root, 'other'), formatStatus: 'current', projections: { kind: 'sequenced', asOfSeq: 1, values: { workingDirectory: join(root, 'other') } } },
    ] } as never);
    f.projection.mockImplementation(async ({ sessionId }): Promise<Projection> => sessionId === cold
      ? { kind: 'sequenced', asOfSeq: 1, values: { workingDirectory: join(within, 'api') } }
      : { kind: 'sequenced', asOfSeq: 1, values: { workingDirectory: join(root, 'other') } });
    expect((await f.sessions.topology(within)).related).toEqual([{ sessionId: cold, directory: join(within, 'api') }]);
    expect(f.history.read).not.toHaveBeenCalled();
  });
  it('returns global lineage even when related directories are filtered', async () => {
    const f = fixture(); const child = SessionId('cold-child');
    f.list.mockResolvedValue({ items: [{ sessionId: child, agentAvailable: false, running: false, updatedAt: 1, blank: false, cwd: root, parentSessionId: SessionId('a'), origin: 'subagent' }] } as never);
    f.inspections.set(String(child), { header: { ...f.inspections.get('a')!.header, id: child, cwd: root }, events: [], inheritedEventCount: SessionLogOffset(0) });
    const scoped = await f.sessions.topology(root);
    expect(scoped.related.map(item => item.sessionId).sort()).toEqual(['a', String(child)].sort());
    expect(scoped.lineage).toEqual(expect.arrayContaining([
      { sessionId: 'a' },
      { sessionId: String(child), parentSessionId: 'a', origin: 'subagent' },
    ]));
    const global = await f.sessions.topology();
    expect(global.related).toEqual([]);
    expect(global.lineage).toEqual(expect.arrayContaining([{ sessionId: String(child), parentSessionId: 'a', origin: 'subagent' }]));
  });

  it('uses the live header for lineage when list metadata omits parent and origin', async () => {
    const f = fixture(); const child = SessionId('live-child');
    const meta = { ...f.session.header, id: child, parentSession: SessionId('a'), origin: 'subagent' as const, delegationDepth: 1 };
    f.live.set(String(child), Session.create(child, [], meta));
    f.inspections.set(String(child), { header: meta, events: [], inheritedEventCount: SessionLogOffset(0) });
    f.list.mockResolvedValue({ items: [{ sessionId: child, agentAvailable: true, running: false, updatedAt: 1, blank: false, cwd: root }] } as never);
    const topology = await f.sessions.topology(root);
    expect(topology.lineage).toContainEqual({ sessionId: String(child), parentSessionId: 'a', origin: 'subagent' });
  });

  it('reads canonical cold cwd when an unrelated aggregate projection fails without activating the peer', async () => {
    const f = fixture(); f.live.clear(); const expected = join(root, 'actual-tree', 'api');
    const snapshot = f.inspections.get('a')!; f.inspections.set('a', { ...snapshot, events: [envelope('working-directory/change', { cwd: expected })] });
    f.projection.mockRejectedValue(Object.assign(new Error('Session projection read failed'), { code: 'gateway/internal' }));
    expect(await f.sessions.directory('a')).toBe(expected); expect(f.history.read).toHaveBeenCalled();
    expect(f.resolveAgent).not.toHaveBeenCalled(); expect(f.ensure).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled();
  });
  it('keeps a cold shared peer in the protection catalog when only aggregate projections fail', async () => {
    const f = fixture(); const id = SessionId('cold'); const expected = join(root, 'shared-tree');
    f.list.mockResolvedValue({ items: [{ sessionId: id, agentAvailable: false, running: false, updatedAt: 1, blank: false, cwd: root }] });
    f.inspections.set(id, { ...f.inspections.get('a')!, header: { ...f.inspections.get('a')!.header, id }, events: [envelope('working-directory/change', { cwd: expected })] });
    f.projection.mockRejectedValue(new Error('Session projections are unavailable'));
    expect((await f.sessions.topology(root)).related).toEqual([{ sessionId: id, directory: expected }, { sessionId: 'a', directory: root }]);
    expect(f.resolveAgent).not.toHaveBeenCalled(); expect(f.ensure).not.toHaveBeenCalled();
  });
  it('still fails closed if canonical peer history is unreadable after a projection error', async () => {
    const f = fixture(); f.live.clear(); f.list.mockResolvedValue({ items: [{ sessionId: SessionId('a'), agentAvailable: false, running: false, updatedAt: 1, blank: false, cwd: root }] });
    f.projection.mockRejectedValue(new Error('Session projection read failed')); f.history.read.mockRejectedValue(new Error('Canonical observation unavailable'));
    await expect(f.sessions.topology(root)).rejects.toThrow('Canonical observation unavailable'); expect(f.resolveAgent).not.toHaveBeenCalled();
  });
  it('propagates projection cancellation rather than starting another native read', async () => {
    const f = fixture(); f.live.clear(); const cancelled = Object.assign(new Error('Session projection read was cancelled'), { code: 'gateway/cancelled' });
    f.projection.mockRejectedValue(cancelled); await expect(f.sessions.directory('a')).rejects.toBe(cancelled); expect(f.history.read).not.toHaveBeenCalled();
  });
  it('ignores stale migration hints and reads the exact canonical inspection, propagating unreadable peers', async () => {
    const f = fixture(); f.live.clear();
    f.projection.mockResolvedValue({ kind: 'migration-required', values: { workingDirectory: '/stale' } });
    const snapshot = f.inspections.get('a')!;
    f.inspections.set('a', { ...snapshot, events: [envelope('working-directory/change', { cwd: join(root, 'current') })] });
    expect(await f.sessions.directory('a')).toBe(join(root, 'current'));
    f.list.mockResolvedValue({ items: [{ sessionId: SessionId('missing'), agentAvailable: false, running: false, updatedAt: 1, blank: false, cwd: root }] });
    await expect(f.sessions.topology(root)).rejects.toThrow('session missing');
    expect(f.resolveAgent).not.toHaveBeenCalled();
  });

  it('decides a later foreign peer after the earlier exact read, never from a stale snapshot', async () => {
    const f = fixture();
    const tree = join(root, 'tree');
    const outside = join(root, 'outside');
    await mkdir(tree, { recursive: true });
    await mkdir(outside, { recursive: true });
    const foreignId = SessionId('foreign');
    f.live.set(String(foreignId), Session.create(foreignId, [], { ...f.session.header, id: foreignId, cwd: outside }));
    f.inspections.set(String(foreignId), { header: { ...f.session.header, id: foreignId, cwd: outside }, events: [], inheritedEventCount: SessionLogOffset(0) });
    f.list.mockResolvedValue({ items: [
      { sessionId: SessionId('a'), cwd: outside },
      { sessionId: foreignId, cwd: outside },
    ] } as never);
    // The live read decides this peer: its static cwd stays outside the checkout.
    let foreignLive = outside;
    let releaseEarlier!: () => void;
    const earlierHeld = new Promise<void>(resolve => { releaseEarlier = resolve; });
    let startedEarlier!: () => void;
    const earlierStarted = new Promise<void>(resolve => { startedEarlier = resolve; });
    let readsOfEarlier = 0;
    (f.getDirectory as unknown as { mockImplementation: (value: (session: Session) => unknown) => void }).mockImplementation((session: Session) => {
      const id = String(session.id);
      if (id === 'a') {
        readsOfEarlier += 1;
        // The first read is the ordered decision; the second is the exact read the
        // scan performs before it moves on to the next peer.
        if (readsOfEarlier === 2) return (async () => { startedEarlier(); await earlierHeld; return tree; })();
        return tree;
      }
      if (id === String(foreignId)) return foreignLive;
      return root;
    });
    const scan = f.sessions.topology(tree);
    await earlierStarted;
    // The foreign peer moves into the checkout while the earlier exact read is still
    // in flight, and only its live directory changes.
    foreignLive = tree;
    releaseEarlier();
    const topology = await scan;
    expect(topology.related).toEqual([
      { sessionId: 'a', directory: tree },
      { sessionId: String(foreignId), directory: tree },
    ]);
    expect(f.resolveAgent).not.toHaveBeenCalled();
  });

  it('re-resolves a shared listed path for a later foreign peer', async () => {
    const f = fixture();
    const tree = join(root, 'tree');
    const outside = join(root, 'outside');
    const shared = join(root, 'shared');
    await mkdir(tree, { recursive: true });
    await mkdir(outside);
    await mkdir(shared);
    const foreignId = SessionId('foreign');
    f.live.set(String(foreignId), Session.create(foreignId, [], { ...f.session.header, id: foreignId, cwd: outside }));
    f.inspections.set(String(foreignId), { header: { ...f.session.header, id: foreignId, cwd: outside }, events: [], inheritedEventCount: SessionLogOffset(0) });
    // Both peers list the same shared directory; the target is the task session's listed cwd.
    f.list.mockResolvedValue({ items: [
      { sessionId: SessionId('a'), cwd: tree, projections: { kind: 'sequenced', asOfSeq: 1, values: { workingDirectory: shared } } },
      { sessionId: foreignId, cwd: outside, projections: { kind: 'sequenced', asOfSeq: 1, values: { workingDirectory: shared } } },
    ] } as never);
    let releaseEarlier!: () => void;
    const earlierHeld = new Promise<void>(resolve => { releaseEarlier = resolve; });
    let startedEarlier!: () => void;
    const earlierStarted = new Promise<void>(resolve => { startedEarlier = resolve; });
    let readsOfEarlier = 0;
    (f.getDirectory as unknown as { mockImplementation: (value: (session: Session) => unknown) => void }).mockImplementation((session: Session) => {
      const id = String(session.id);
      if (id === 'a') {
        readsOfEarlier += 1;
        // Live candidate first, then the held exact read after the target matched.
        if (readsOfEarlier === 2) return (async () => { startedEarlier(); await earlierHeld; return tree; })();
        return outside;
      }
      if (id === String(foreignId)) return outside;
      return root;
    });
    const scan = f.sessions.topology(tree);
    await earlierStarted;
    // The shared path keeps its spelling but stops pointing outside while the
    // earlier peer's exact read is held: it becomes a symlink into the checkout.
    await rm(shared, { recursive: true, force: true });
    await symlink(tree, shared, 'dir');
    releaseEarlier();
    const topology = await scan;
    expect(topology.related.map(entry => entry.sessionId)).toContain(String(foreignId));
  });

  it('reads one path at a time, including workspace lookups', async () => {
    const f = fixture();
    const tree = join(root, 'tree');
    const outside = join(root, 'outside');
    await mkdir(tree, { recursive: true });
    await mkdir(outside, { recursive: true });
    for (let index = 0; index < 12; index += 1) {
      const path = join(root, 'workspaces', String(index));
      await mkdir(path, { recursive: true });
      await f.createWorkspace(path, { title: 'workspace ' + index });
    }
    // A registered workspace whose directory no longer exists must not fail the scan.
    await f.createWorkspace(join(root, 'workspaces', 'unreadable'), { title: 'unreadable workspace' });
    const targetWorkspace = await f.createWorkspace(tree, { title: 'target workspace' });
    targetWorkspace.sessionIds.push('workspace-session');
    f.inspections.set('workspace-session', { header: { ...f.session.header, id: SessionId('workspace-session'), cwd: tree }, events: [], inheritedEventCount: SessionLogOffset(0) });
    f.list.mockResolvedValue({ items: [{ sessionId: SessionId('workspace-session'), cwd: outside }] } as never);
    pathProbe.delayMs = 2;
    pathProbe.inFlight = 0;
    pathProbe.peak = 0;
    try {
      const topology = await f.sessions.topology(tree);
      // Membership still comes from the workspace that names the scanned checkout,
      // and the unreadable workspace never fails the scan.
      expect(topology.related).toContainEqual({ sessionId: 'workspace-session', directory: tree });
      // One path read at a time: no workspace or candidate lookup is queued ahead.
      expect(pathProbe.peak).toBe(1);
    } finally {
      pathProbe.delayMs = 0;
    }
  });
});

describe('all-session policy preflight', () => {
  it('denies writes in read-only mode and never substitutes the project as a writable root', async () => {
    const f = fixture(); f.policies.set('a', { mode: 'read-only', workspaceRoot: root });
    await expect(f.executor.assertPolicy(project, [root], ['a'], 'write')).rejects.toMatchObject({ code: 'SANDBOX_DENIED' });
    await expect(f.executor.assertPolicy(project, [root], ['a'], 'read')).resolves.toBeUndefined();
    expect(f.confine).not.toHaveBeenCalled();
  });
  it('checks every session and the Git metadata outside a monorepo subproject', async () => {
    const f = fixture(); const sub = join(root, 'subproject'); await mkdir(sub);
    f.policies.set('a', { mode: 'workspace-write', workspaceRoot: sub });
    await expect(f.executor.assertPolicy(project, [sub, join(root, '.git')], ['a'], 'write')).rejects.toMatchObject({ code: 'SANDBOX_DENIED' });
    expect(f.resolvePolicy.mock.calls[0]?.[0]).toEqual({ session: f.session });
    expect(f.resolveAgent).not.toHaveBeenCalled();
  });
  it('resolves nonexistent targets through real ancestors, rejecting symlink escapes and prefix siblings', async () => {
    const f = fixture(); const allowed = join(root, 'allowed'); const outside = join(root, 'outside');
    await mkdir(allowed); await mkdir(outside); await symlink(outside, join(allowed, 'escape'));
    f.policies.set('a', { mode: 'workspace-write', workspaceRoot: allowed });
    await expect(f.executor.assertPolicy(project, [join(allowed, 'safe', 'new')], ['a'], 'write')).resolves.toBeUndefined();
    await expect(f.executor.assertPolicy(project, [join(allowed, 'escape', 'new')], ['a'], 'write')).rejects.toMatchObject({ code: 'SANDBOX_DENIED' });
    await expect(f.executor.assertPolicy(project, [allowed + '-sibling'], ['a'], 'write')).rejects.toMatchObject({ code: 'SANDBOX_DENIED' });
    await symlink(join(outside, 'missing'), join(allowed, 'dangling'));
    await expect(f.executor.assertPolicy(project, [join(allowed, 'dangling', 'new')], ['a'], 'write')).rejects.toMatchObject({ code: 'INVALID_PATH' });
  });
  it('requires every participating session to allow every effect path', async () => {
    const f = fixture();
    const b = Session.create(SessionId('b'), [], { ...f.session.header, id: SessionId('b') });
    f.live.set('b', b); f.policies.set('b', { mode: 'read-only', workspaceRoot: root });
    await expect(f.executor.assertPolicy(project, [join(root, 'tree')], ['a', 'b'], 'write')).rejects.toMatchObject({ code: 'SANDBOX_DENIED' });
    expect(f.resolvePolicy).toHaveBeenCalledTimes(2);
    expect(f.resolvePolicy.mock.calls.map(([request]) => request?.session?.id)).toEqual(['a', 'b']);
  });
  it('resolves a cold session policy without resuming an Agent or inventing a grant', async () => {
    const f = fixture(); f.live.clear();
    await f.executor.assertPolicy(project, [root], ['a'], 'write');
    const cold = f.resolvePolicy.mock.calls[0]?.[0]?.session;
    expect(cold).toBeInstanceOf(Session); expect(cold?.header.cwd).toBe(root); expect(cold).not.toBe(f.session);
    expect(f.resolveAgent).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled();
    expect(f.history.read).toHaveBeenCalledWith('a', { signal: undefined });
  });
  it('uses the project root for agentless reads and full access for agentless worktree actions', async () => {
    const f = fixture();
    await expect(f.executor.assertPolicy(project, [root], [], 'read')).resolves.toBeUndefined();
    await expect(f.executor.assertPolicy(project, [join(root, 'outside-tree')], [], 'worktree')).resolves.toBeUndefined();
    expect(f.resolvePolicy).toHaveBeenCalledWith();
    await f.executor.run(project, ['worktree', 'add', '--', join(root, 'outside-tree')], [], undefined, 'worktree');
    expect(f.confine).not.toHaveBeenCalled();
    spawnMock.mockClear();
    delete f.services.sandboxPolicy;
    await expect(f.executor.run(project, ['status'], [])).rejects.toMatchObject({ code: 'SANDBOX_POLICY_UNAVAILABLE' });
    expect(spawnMock).not.toHaveBeenCalled();
  });
  it('confines agentless reads under the project root rather than granting full access', async () => {
    const f = fixture(); f.fallback.mode = 'workspace-write';
    await f.executor.run(project, ['rev-parse', '--show-toplevel'], []);
    expect(f.confine).toHaveBeenCalledWith(['git', 'rev-parse', '--show-toplevel'], expect.objectContaining({ mode: 'workspace-write', workspaceRoot: root }), expect.any(AbortSignal));
  });
  it('runs a worktree mutation unconfined for a confined conversation, keeping path canonicalization', async () => {
    const f = fixture(); const allowed = join(root, 'allowed'); await mkdir(allowed);
    f.policies.set('a', { mode: 'workspace-write', workspaceRoot: allowed, sessionId: 'a' as never });
    const outside = join(root, 'outside-tree');
    await expect(f.executor.assertPolicy(project, [outside], ['a'], 'write')).rejects.toMatchObject({ code: 'SANDBOX_DENIED' });
    await expect(f.executor.assertPolicy(project, [outside], ['a'], 'worktree')).resolves.toBeUndefined();
    await f.executor.run(project, ['worktree', 'add', '--', outside], ['a'], undefined, 'worktree');
    expect(f.confine).not.toHaveBeenCalled();
    // The repository's filter configuration is read first, then hooks and fsmonitor are disabled.
    expect(spawnMock.mock.calls[0]?.slice(0, 2)).toEqual(['git', ['-C', root, 'config', '--show-scope', '-z', '--get-regexp', '^filter\\.']]);
    expect(spawnMock.mock.calls[1]?.slice(0, 2)).toEqual(['git', ['-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false', 'worktree', 'add', '--', outside]]);
  });
  it('still validates worktree mutation paths on every platform', async () => {
    const f = fixture();
    await expect(f.executor.assertPolicy(project, ['relative-tree'], ['a'], 'worktree')).rejects.toMatchObject({ code: 'INVALID_PATH' });
    await expect(f.executor.assertPolicy(project, [join(root, 'bad\0tree')], ['a'], 'worktree')).rejects.toMatchObject({ code: 'INVALID_PATH' });
  });
  it('still canonicalizes worktree mutation paths, refusing a dangling symlink', async (context) => {
    const f = fixture(); const dangling = join(root, 'dangling');
    // Creating a symlink needs a privilege Windows grants only in developer mode.
    if (!await symlink(join(root, 'missing'), dangling).then(() => true, () => false)) return context.skip();
    await expect(f.executor.assertPolicy(project, [join(dangling, 'new')], ['a'], 'worktree')).rejects.toMatchObject({ code: 'INVALID_PATH' });
  });
  it('keeps a plain write from a read-only conversation confined', async () => {
    const f = fixture(); f.policies.set('a', { mode: 'read-only', workspaceRoot: root });
    await f.executor.run(project, ['update-ref', 'refs/heads/x', 'HEAD'], ['a'], undefined, 'write');
    expect(f.confine.mock.calls[0]?.[1].mode).toBe('read-only');
  });
});

describe('confined exact-argv Git execution', () => {
  it('spawns only the native wrapped argv, never a shell command', async () => {
    const f = fixture(); f.wrapped.argv = ['native-runner', '--profile', 'actual-policy', '--', 'git', 'branch', 'literal;$(payload)'];
    await f.executor.run(project, ['branch', 'literal;$(payload)'], ['a']);
    expect(f.confine).toHaveBeenCalledWith(['git', 'branch', 'literal;$(payload)'], { mode: 'workspace-write', workspaceRoot: root, sessionId: 'a' }, expect.any(AbortSignal));
    expect(spawnMock).toHaveBeenCalledWith('native-runner', ['--profile', 'actual-policy', '--', 'git', 'branch', 'literal;$(payload)'], expect.objectContaining({ cwd: root, shell: false, stdio: ['ignore', 'pipe', 'pipe'] }));
  });
  it('only bypasses confinement when every participant already chose full access', async () => {
    const f = fixture(); f.policies.set('a', { mode: 'danger-full-access', workspaceRoot: root });
    await f.executor.run(project, ['status', '--porcelain'], ['a']);
    expect(f.confine).not.toHaveBeenCalled(); expect(spawnMock.mock.calls[0]?.slice(0, 2)).toEqual(['git', ['status', '--porcelain']]);
    f.policies.set('a', { mode: 'read-only', workspaceRoot: root });
    await f.executor.run(project, ['status'], ['a']);
    expect(f.confine.mock.calls[0]?.[1].mode).toBe('read-only');
  });
  it('uses the narrowest existing root and rejects incomparable grants instead of fabricating an intersection', async () => {
    const f = fixture(); const nested = join(root, 'nested'); await mkdir(nested);
    const b = Session.create(SessionId('b'), [], { ...f.session.header, id: SessionId('b'), cwd: nested });
    f.live.set('b', b); f.policies.set('b', { mode: 'workspace-write', workspaceRoot: nested, sessionId: SessionId('b') });
    await f.executor.run(project, ['status'], ['a', 'b']);
    expect(f.confine.mock.calls[0]?.[1].workspaceRoot).toBe(nested);
    const sibling = join(root, 'sibling'); await mkdir(sibling);
    f.policies.set('a', { mode: 'workspace-write', workspaceRoot: sibling });
    await expect(f.executor.run(project, ['status'], ['a', 'b'])).rejects.toMatchObject({ code: 'SANDBOX_POLICY_CONFLICT' });
    expect(spawnMock).toHaveBeenCalledOnce();
  });
  it('runs plugin-built Git under a partially enforcing backend, still through the wrapped argv', async () => {
    const f = fixture(); f.wrapped.enforcement = 'partial';
    await f.executor.run(project, ['status'], ['a']);
    expect(f.confine).toHaveBeenCalledOnce();
    expect(spawnMock.mock.calls[0]?.[0]).toBe('native-runner');
  });
  it.each(['missing', 'unknown', 'throw'])('fails closed on a %s confinement backend', async (kind) => {
    const f = fixture();
    if (kind === 'missing') delete f.services.sandbox;
    if (kind === 'unknown') (f.wrapped as { enforcement: string }).enforcement = 'none';
    if (kind === 'throw') f.confine.mockRejectedValue(new Error('provider unavailable'));
    await expect(f.executor.run(project, ['status'], ['a'])).rejects.toThrow();
    expect(spawnMock).not.toHaveBeenCalled();
  });
  it('reauthorizes a Git write after awaiting confinement without spawning on denial', async () => {
    const f = fixture();
    let permitted = true;
    f.confine.mockImplementationOnce(async () => { permitted = false; return f.wrapped; });
    const admit = vi.fn(async () => { if (!permitted) throw new Error('revoked'); });
    await expect(f.executor.run(project, ['commit', '-m', 'x'], ['a'], undefined, 'write', 'write', admit)).rejects.toThrow('revoked');
    expect(f.confine).toHaveBeenCalledOnce();
    expect(admit).toHaveBeenCalledOnce();
    expect(spawnMock).not.toHaveBeenCalled();
  });
  it('reauthorizes an unconfined worktree action before spawning without spawning on denial', async () => {
    const f = fixture();
    const admit = vi.fn(async () => { throw new Error('revoked'); });
    await expect(f.executor.run(project, ['worktree', 'add', '--', join(root, 'tree')], ['a'], undefined, 'worktree', 'write', admit)).rejects.toThrow('revoked');
    expect(f.confine).not.toHaveBeenCalled();
    expect(admit).toHaveBeenCalledOnce();
    // Only the configuration read ran; the worktree command never spawned.
    expect(spawnMock.mock.calls.map(call => call[1])).toEqual([['-C', root, 'config', '--show-scope', '-z', '--get-regexp', '^filter\\.']]);
  });

  it('classifies runner failure before denial and never retries unrestricted', async () => {
    const f = fixture(); output({ code: 1, stderr: 'runner setup failed: operation not permitted' });
    await expect(f.executor.run(project, ['status'], ['a'])).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' });
    expect(spawnMock).toHaveBeenCalledOnce(); expect(f.confine).toHaveBeenCalledOnce();
  });
  it('recognizes only the selected backend denial dialect; an ordinary Git exit remains an exit', async () => {
    const f = fixture(); output({ code: 128, stderr: 'fatal: operation not permitted' });
    await expect(f.executor.run(project, ['status'], ['a'])).rejects.toMatchObject({ code: 'SANDBOX_DENIED' });
    output({ code: 128, stderr: 'fatal: not a git repository' });
    await expect(f.executor.run(project, ['status'], ['a'])).resolves.toEqual({ exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' });
    output({ code: 0, stdout: 'ok', stderr: 'operation not permitted' });
    await expect(f.executor.run(project, ['status'], ['a'])).resolves.toMatchObject({ exitCode: 0, stdout: 'ok' });
  });
  it('stops on cancellation and rejects before spawning for an already-cancelled request', async () => {
    const f = fixture(); const abort = new AbortController(); const child = new Child();
    let started!: () => void; const ready = new Promise<void>((resolveReady) => { started = resolveReady; });
    spawnMock.mockImplementation(() => { started(); return child; });
    const run = f.executor.run(project, ['worktree', 'add', 'tree'], ['a'], abort.signal);
    await ready; abort.abort();
    await expect(run).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    await expect(f.executor.run(project, ['status'], ['a'], abort.signal)).rejects.toThrow();
    expect(spawnMock).toHaveBeenCalledOnce();
  });
  it('bounds execution time and distinguishes its deadline from caller cancellation', async () => {
    const f = fixture(); const deadline = new AbortController(); const original = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => milliseconds === 60_000 ? deadline.signal : original(milliseconds));
    const child = new Child(); let started!: () => void;
    const ready = new Promise<void>((resolveReady) => { started = resolveReady; });
    spawnMock.mockImplementation(() => { started(); return child; });
    const run = f.executor.run(project, ['status'], ['a']);
    await ready; deadline.abort();
    await expect(run).rejects.toMatchObject({ code: 'GIT_TIMEOUT' });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
  it('kills and rejects overflowing output instead of returning a truncated successful result', async () => {
    const f = fixture(); const child = new Child();
    spawnMock.mockImplementation(() => { queueMicrotask(() => child.stdout.emit('data', Buffer.alloc(1024 * 1024 + 1))); return child; });
    await expect(f.executor.run(project, ['status'], ['a'])).rejects.toMatchObject({ code: 'GIT_OUTPUT_LIMIT' });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
  it('reports executable-specific sandbox spawn failure without claiming an ordinary Git failure', async () => {
    const f = fixture();
    spawnMock.mockImplementation(() => { const child = new Child(); queueMicrotask(() => { child.emit('error', Object.assign(new Error('runner missing'), { code: 'ENOENT', path: 'native-runner', syscall: 'spawn native-runner' })); child.emit('close', -2, null); }); return child; });
    await expect(f.executor.run(project, ['status'], ['a'])).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' });
    expect(spawnMock).toHaveBeenCalledOnce();
  });
});

describe('native workspace visibility adapter', () => {
  it('reauthorizes first creation after an awaited workspace lookup', async () => {
    const f = fixture();
    let permitted = true;
    f.resolveWorkspace.mockImplementationOnce(async () => { permitted = false; return undefined; });
    const admit = vi.fn(async () => { if (!permitted) throw new Error('revoked'); });
    await expect(f.workspaces.ensure('/repo/new', { admit })).rejects.toThrow('revoked');
    expect(f.resolveWorkspace).toHaveBeenCalledOnce();
    expect(admit).toHaveBeenCalledOnce();
    expect(f.createWorkspace).not.toHaveBeenCalled();
    expect(f.workspaceByPath.size).toBe(0);
  });

  it('creates a hidden workspace with the options form when the host supports visibility', async () => {
    const f = fixture();
    f.workspaceByPath.set('/probe', f.makeWorkspace('/probe', 'Probe'));

    const ensured = await f.workspaces.ensure('/repo/apps/web', { title: 'Web', hidden: true });

    expect(ensured.owned).toBe(true);
    expect(ensured.workspace.hidden).toBe(true);
    expect(f.workspaces.supportsHidden).toBe(true);
    expect(f.createWorkspace).toHaveBeenCalledWith('/repo/apps/web', { title: 'Web', hidden: true });
  });

  it('creates positionally on an unknown-capable host and hides the entity once support is detected', async () => {
    const f = fixture();

    const first = await f.workspaces.ensure('/repo/apps/web', { title: 'Web', hidden: true });

    expect(f.createWorkspace).toHaveBeenCalledWith('/repo/apps/web', 'Web');
    expect(first.workspace.title).toBe('Web');
    expect(first.workspace.hidden).toBe(true);
    expect(f.workspaces.supportsHidden).toBe(true);

    f.createWorkspace.mockClear();
    const second = await f.workspaces.ensure('/repo/other', { title: 'Other', hidden: true });
    expect(f.createWorkspace).toHaveBeenCalledWith('/repo/other', { title: 'Other', hidden: true });
    expect(second.workspace.hidden).toBe(true);
  });

  it('reuses an existing workspace without changing its visibility', async () => {
    const f = fixture();
    f.workspaceByPath.set('/repo/apps/web', f.makeWorkspace('/repo/apps/web', 'Web'));

    const ensured = await f.workspaces.ensure('/repo/apps/web', { title: 'Renamed', hidden: true });

    expect(ensured.owned).toBe(false);
    expect(ensured.workspace.hidden).toBe(false);
    expect(f.createWorkspace).not.toHaveBeenCalled();
  });

  it('maps hidden on get and delegates setHidden to the workspace entity', async () => {
    const f = fixture();
    const record = f.makeWorkspace('/repo/apps/web', 'Web', true);
    f.workspaceByPath.set('/repo/apps/web', record);

    expect(f.workspaces.get(record.id)?.hidden).toBe(true);
    await f.workspaces.setHidden(record.id, false);

    expect(f.getWorkspace).toHaveBeenCalledWith(record.id);
    expect(record.hidden).toBe(false);
  });

  it('falls back to the positional create on a host without visibility support', async () => {
    const f = fixture();
    const legacyByPath = new Map<string, { id: string; path: string; title: string; sessionIds: string[]; hidden: boolean }>();
    const legacyCreate = vi.fn(async (path: string, title?: string) => {
      const value = { id: 'legacy-1', path, title: title ?? path, sessionIds: [], hidden: false };
      legacyByPath.set(path, value);
      return value;
    });
    const legacyRegistry = {
      archiveSession: f.archiveSession,
      resolveByPath: async (path: string) => legacyByPath.get(path),
      create: legacyCreate,
      get: (id: string) => [...legacyByPath.values()].find(value => value.id === id),
      list: () => [...legacyByPath.values()],
    };
    const legacy = createNativePorts({ ...f.ctx, workspaceRegistry: legacyRegistry } as unknown as Context).workspaces;

    const ensured = await legacy.ensure('/repo/apps/web', { title: 'Web', hidden: true });

    expect(legacy.supportsHidden).toBe(false);
    expect(ensured.workspace.hidden).toBe(false);
    expect(legacyCreate).toHaveBeenCalledWith('/repo/apps/web', 'Web');
    await legacy.setHidden(ensured.workspace.id, true);
    expect(ensured.workspace.hidden).toBe(false);
  });
});
