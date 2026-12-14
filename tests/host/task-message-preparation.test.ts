import { afterEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { KanbanError } from '../../src/shared/errors.js';
import { InterCardMessaging } from '../../src/host/inter-card-messaging.js';
import { createTaskMessageDelivery } from '../../src/host/task-message-delivery.js';
import { fixture, taskWithConversation } from './helpers.js';

let active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const value of active.splice(0)) await value.close(); });
async function setup() { const value = await fixture(); active.push(value); return value; }
const TITLE = 'Message target';

describe('message conversation preparation', () => {
  it.each(['ask', 'always'] as const)('refuses an unavailable cold specialist preset without provisioning under %s', async worktreePolicy => {
    const checkAvailability = vi.fn(async () => ({ applied: false, reason: 'unavailable' } as const));
    const apply = vi.fn(async () => ({ applied: false, reason: 'unavailable' } as const));
    const f = await fixture({ presets: { checkAvailability, apply } });
    active.push(f);
    await f.store.saveProject({ ...f.project, worktreePolicy });
    await f.store.saveBoardWorkflow(f.board.id, f.board.workflowYaml + '\nagents:\n  - id: reviewer\n    name: Reviewer\n    preset: missing-preset\n');
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    const before = f.store.requireTask(task.id);
    const deliver = vi.fn(async () => {});
    const service = new InterCardMessaging({
      locateBySession: () => undefined, locate: id => f.app.locator.byTask(id),
      prepare: (id, admit) => f.app.prepareMessageConversation(id, admit),
      agentConversation: (id, agent, admit) => f.app.conversationForAgent(id, agent, admit),
      prepareAgent: (id, agent, admit) => f.app.prepareAgentMessageConversation(id, agent, admit),
      hold: async () => {}, delivery: { deliver },
    });
    await expect(service.send({ senderSessionId: 'standalone', standalone: { hubId: f.hub.id, hubName: 'Hub' }, targetTaskId: task.id, agent: 'reviewer', body: 'Hello', callId: 'missing-preset', reauthorize: async () => true }))
      .rejects.toMatchObject({ code: 'AGENT_PRESET_UNAVAILABLE' });
    expect(checkAvailability).toHaveBeenCalledExactlyOnceWith('missing-preset');
    expect(f.store.requireTask(task.id)).toEqual(before);
    expect(f.git.created).toBe(0);
    expect(f.sessions.dirs.size).toBe(0);
    expect(apply).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('refuses an unaddressed cold send when the stage owner preset is unavailable', async () => {
    const checkAvailability = vi.fn(async () => ({ applied: false, reason: 'unavailable' } as const));
    const apply = vi.fn(async () => ({ applied: false, reason: 'unavailable' } as const));
    const f = await fixture({ presets: { checkAvailability, apply } });
    active.push(f);
    const AGENT_STAGE_FLOW = [
      'name: Agent flow',
      'initial_column: design',
      'agents:',
      '  - id: reviewer',
      '    name: Reviewer',
      '    preset: missing-preset',
      'columns:',
      '  - id: design',
      '    label: Design',
      '    agent: reviewer',
      '    on_enter_prompt: Review it.',
      '  - id: done',
      '    label: Done',
      '',
    ].join(String.fromCharCode(10));
    await f.store.saveBoardWorkflow(f.board.id, AGENT_STAGE_FLOW);
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    const before = f.store.requireTask(task.id);
    const deliver = vi.fn(async () => {});
    const service = new InterCardMessaging({
      locateBySession: () => undefined, locate: id => f.app.locator.byTask(id),
      prepare: (id, admit) => f.app.prepareMessageConversation(id, admit),
      agentConversation: (id, agent, admit) => f.app.conversationForAgent(id, agent, admit),
      prepareAgent: (id, agent, admit) => f.app.prepareAgentMessageConversation(id, agent, admit),
      hold: async () => {}, delivery: { deliver },
    });
    // No agent is named: the stage owner resolves to the reviewer and takes the real
    // specialist preparation, including its preset availability check.
    await expect(service.send({ senderSessionId: 'standalone', standalone: { hubId: f.hub.id, hubName: 'Hub' }, targetTaskId: task.id, body: 'Hello', callId: 'missing-owner-preset', reauthorize: async () => true }))
      .rejects.toMatchObject({ code: 'AGENT_PRESET_UNAVAILABLE' });
    expect(checkAvailability).toHaveBeenCalledExactlyOnceWith('missing-preset');
    expect(f.store.requireTask(task.id)).toEqual(before);
    expect(f.git.created).toBe(0);
    expect(f.sessions.dirs.size).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('uses the first open conversation without preparing anything', async () => {
    const f = await setup();
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: TITLE, description: '' });
    const prepared = await f.app.prepareMessageConversation(task.id);
    expect(prepared).toEqual({ sessionId: task.sessionIds[0], createdConversation: false });
    expect(f.git.created).toBe(0);
    expect(f.store.requireTask(task.id).sessionIds).toEqual(task.sessionIds);
  });

  it.each(['git', 'folder'] as const)('leaves a cold %s target unchanged when authorization expires before admission', async kind => {
    const f = await setup();
    const projectPath = path.join(f.root, 'folder');
    await mkdir(projectPath, { recursive: true });
    const project = kind === 'git' ? f.project : await f.store.saveProject({ name: 'Folder', projectPath });
    const task = await f.app.createTask({ projectId: project.id, title: TITLE, description: '' });
    const before = f.store.requireTask(task.id);
    const deliver = vi.fn(async () => {});
    const service = new InterCardMessaging({
      locateBySession: () => undefined,
      locate: id => f.app.locator.byTask(id),
      prepare: (id, admit) => f.app.prepareMessageConversation(id, admit),
      agentConversation: (id, agent, admit) => f.app.conversationForAgent(id, agent, admit),
      hold: async () => {}, delivery: { deliver },
    });
    const reauthorize = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(service.send({ senderSessionId: 'standalone', standalone: { hubId: f.app.locator.byTask(task.id)!.hubId, hubName: 'Hub' }, targetTaskId: task.id, body: 'Hello', callId: 'revoked', reauthorize }))
      .rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(reauthorize).toHaveBeenCalledTimes(2);
    expect(f.store.requireTask(task.id)).toEqual(before);
    expect(f.sessions.dirs.size).toBe(0);
    expect(f.git.created).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
  });

  it.each(['git', 'folder'] as const)('does not deliver to a prepared %s target when access is revoked during native resolution', async kind => {
    const f = await setup();
    const projectPath = path.join(f.root, 'folder');
    await mkdir(projectPath, { recursive: true });
    const project = kind === 'git' ? f.project : await f.store.saveProject({ name: 'Folder', projectPath });
    const task = await f.app.createTask({ projectId: project.id, title: TITLE, description: '' });
    let hasAccess = true;
    const steer = vi.fn();
    const delivery = createTaskMessageDelivery({
      resolveAgent: async id => {
        expect(f.store.requireTask(task.id).sessionIds).toEqual([id]);
        hasAccess = false;
        return { id } as never;
      },
      pending: () => false, events: async () => [], steer,
    });
    const service = new InterCardMessaging({
      locateBySession: () => undefined, locate: id => f.app.locator.byTask(id),
      prepare: (id, admit) => f.app.prepareMessageConversation(id, admit),
      agentConversation: (id, agent, admit) => f.app.conversationForAgent(id, agent, admit),
      hold: async () => {}, delivery,
    });
    await expect(service.send({ senderSessionId: 'standalone', standalone: { hubId: f.app.locator.byTask(task.id)!.hubId, hubName: 'Hub' }, targetTaskId: task.id, body: 'Hello', callId: 'revoked-at-resolution', reauthorize: async () => hasAccess }))
      .rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(steer).not.toHaveBeenCalled();
  });

  it('does not begin the Git write after revocation during worktree preflight', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    let hasAccess = true;
    const create = f.git.create.bind(f.git);
    f.git.create = async (...args) => {
      hasAccess = false;
      return create(...args);
    };
    await expect(f.app.prepareMessageConversation(task.id, async () => {
      if (!hasAccess) throw new KanbanError('CONVERSATION_ACCESS_DENIED', 'Workspace access was revoked.');
    })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(f.git.created).toBe(0);
    expect(f.store.requireTask(task.id).worktree).toBeNull();
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
    expect(f.sessions.dirs.size).toBe(0);
  });

  it('does not create or bind a session after revocation during workspace provisioning', async () => {
    const f = await setup();
    const projectPath = path.join(f.root, 'folder');
    await mkdir(projectPath, { recursive: true });
    const project = await f.store.saveProject({ name: 'Folder', projectPath });
    const task = await f.app.createTask({ projectId: project.id, title: TITLE, description: '' });
    let hasAccess = true;
    const ensure = f.workspaces.ensure.bind(f.workspaces);
    f.workspaces.ensure = async (...args) => {
      const workspace = await ensure(...args);
      hasAccess = false;
      return workspace;
    };
    const nativeCreate = vi.spyOn(f.sessions, 'create');
    await expect(f.app.prepareMessageConversation(task.id, async () => {
      if (!hasAccess) throw new KanbanError('CONVERSATION_ACCESS_DENIED', 'Workspace access was revoked.');
    })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(nativeCreate).not.toHaveBeenCalled();
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
    expect(f.store.requireProject(project.id).workspaceId).toBeUndefined();
  });

  it('stops specialist setup when authorization is revoked during session allocation', async () => {
    const f = await setup();
    const projectPath = path.join(f.root, 'folder');
    await mkdir(projectPath, { recursive: true });
    const project = await f.store.saveProject({ name: 'Folder', projectPath });
    await f.store.saveBoardWorkflow(f.board.id, f.board.workflowYaml + '\nagents:\n  - id: reviewer\n    name: Reviewer\n');
    const task = await f.app.createTask({ projectId: project.id, title: TITLE, description: '' });
    const create = f.sessions.create.bind(f.sessions);
    let hasAccess = true;
    f.sessions.create = async (...args) => {
      const id = await create(...args);
      hasAccess = false;
      return id;
    };
    const title = vi.spyOn(f.sessions, 'title');
    await expect(f.app.prepareAgentMessageConversation(task.id, 'reviewer', async () => {
      if (!hasAccess) throw new KanbanError('CONVERSATION_ACCESS_DENIED', 'Permission revoked during allocation.');
    })).rejects.toMatchObject({ code: 'CONVERSATION_ACCESS_DENIED' });
    expect(title).not.toHaveBeenCalled();
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
    expect(f.sessions.archived).toEqual(['session-1']);
  });

  it('does not bind a specialist removed while its native session is being created', async () => {
    const f = await setup();
    const boardId = f.board.id;
    const hubId = f.hub.id;
    const base = f.store.requireBoard(boardId).workflowYaml;
    const withSpecialist = base + '\nagents:\n  - id: reviewer\n    name: Reviewer\n';
    await f.app.boards.update({ hubId, boardId, workflowYaml: withSpecialist });
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    const create = f.sessions.create.bind(f.sessions);
    f.sessions.create = async (...args) => {
      const id = await create(...args);
      await f.app.boards.update({ hubId, boardId, workflowYaml: base });
      return id;
    };
    await expect(f.app.conversationForAgent(task.id, 'reviewer', async () => {}))
      .rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' });
    const current = f.store.requireTask(task.id);
    expect(current.sessionIds).toEqual([]);
    expect(current.sessionRoles).toBeUndefined();
    expect(f.sessions.archived).toEqual(['session-1']);
  });

  it.each(['standalone', 'peer', 'same-card'] as const)('reports resources created by a %s specialist send', async origin => {
    const f = await setup();
    const base = f.store.requireBoard(f.board.id).workflowYaml;
    await f.store.saveBoardWorkflow(f.board.id, base + '\nagents:\n  - id: reviewer\n    name: Reviewer\n');
    // On Ask, cold standalone sends use the default checkout; card specialist sends retain the base path.
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    if (origin === 'same-card') await f.store.addSession(task.id, 'sender');
    if (origin === 'peer') {
      const peer = await f.app.createTask({ projectId: f.project.id, title: 'Sending card', description: '' });
      await f.store.addSession(peer.id, 'sender');
    }
    const steer = vi.fn();
    const service = new InterCardMessaging({
      locateBySession: id => f.app.locator.bySession(id), locate: id => f.app.locator.byTask(id),
      prepare: (id, admit) => f.app.prepareMessageConversation(id, admit),
      agentConversation: (id, agent, admit) => f.app.conversationForAgent(id, agent, admit),
      prepareAgent: (id, agent, admit) => f.app.prepareAgentMessageConversation(id, agent, admit),
      hold: async () => {},
      delivery: createTaskMessageDelivery({ resolveAgent: async id => ({ id }) as never, pending: () => false, events: async () => [], steer }),
    });
    const result = await service.send({
      ...(origin === 'standalone'
        ? { senderSessionId: 'standalone', standalone: { hubId: f.hub.id, hubName: 'Hub' }, reauthorize: async () => true }
        : { senderSessionId: 'sender' }),
      ...(origin === 'same-card' ? {} : { targetTaskId: task.id }),
      agent: 'reviewer', body: 'Hello', callId: 'first-specialist',
    });
    const current = f.store.requireTask(task.id);
    const specialist = current.sessionIds.find(id => current.sessionRoles?.[id]?.agent === 'reviewer');
    expect(specialist).toBeDefined();
    expect(result).toMatchObject({ delivered: true, createdConversation: true, target: { sessionId: specialist } });
    if (origin !== 'standalone') {
      expect(result.createdWorktree).toBeUndefined();
      expect(f.git.created).toBe(0);
      expect(f.sessions.dirs.get(specialist!)).toBe(f.projectPath);
    } else {
      expect(result.createdWorktree).toEqual({ path: current.worktree!.path, branch: current.worktree!.branch });
      expect(f.git.created).toBe(1);
    }
    expect(steer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: specialist }), expect.anything());
  });

  it('creates the default worktree and then the first conversation', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    const prepared = await f.app.prepareMessageConversation(task.id);
    const current = f.store.requireTask(task.id);
    expect(prepared.createdConversation).toBe(true);
    expect(prepared.createdWorktree).toEqual({ path: current.worktree!.path, branch: current.worktree!.branch });
    expect(current.worktree).toMatchObject({ status: 'ready', branch: 'message-target' });
    expect(f.git.created).toBe(1);
    expect(current.sessionIds).toEqual([prepared.sessionId]);
    expect(f.sessions.dirs.get(prepared.sessionId)).toBe(path.join(current.worktree!.path, 'apps', 'web'));
  });

  it('uses the base project after the recorded choice', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    await f.app.command({ type: 'worktree.dismiss', taskId: task.id });
    const prepared = await f.app.prepareMessageConversation(task.id);
    expect(prepared).toMatchObject({ createdConversation: true });
    expect(prepared.createdWorktree).toBeUndefined();
    expect(f.git.created).toBe(0);
    expect(f.sessions.dirs.get(prepared.sessionId)).toBe(f.projectPath);
  });

  it('uses the folder project directory', async () => {
    const f = await setup();
    const folderPath = path.join(f.root, 'docs'); await mkdir(folderPath, { recursive: true });
    const folder = await f.store.saveProject({ name: 'Docs', projectPath: folderPath });
    const task = await f.app.createTask({ projectId: folder.id, title: TITLE, description: '' });
    const prepared = await f.app.prepareMessageConversation(task.id);
    expect(prepared.createdConversation).toBe(true);
    expect(f.git.created).toBe(0);
    expect(f.store.requireTask(task.id).worktree).toBeNull();
    expect(f.sessions.dirs.get(prepared.sessionId)).toBe(folderPath);
  });

  it('blocks a preparing or error worktree binding', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    await f.store.transact(draft => {
      draft.tasks.find(value => value.id === task.id)!.worktree = { path: '/gone', branch: 'gone', owned: true, status: 'error', error: { code: 'WORKTREE_REMOVED', message: 'Removed externally.' } };
    });
    await expect(f.app.prepareMessageConversation(task.id)).rejects.toMatchObject({ code: 'WORKTREE_BINDING_UNRESOLVED' });
    expect(f.sessions.dirs.size).toBe(0);
    expect(f.git.created).toBe(0);
  });

  it('reuses one conversation when a first-start request is queued behind the preparation', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    const [prepared, created] = await Promise.all([
      f.app.prepareMessageConversation(task.id),
      f.app.createConversation(task.id, { ensureFirst: true }),
    ]);
    expect(created).toBe(prepared.sessionId);
    expect(f.store.requireTask(task.id).sessionIds).toEqual([prepared.sessionId]);
    expect(f.git.created).toBe(1);
  });

  it('reuses one conversation when the message preparation is queued behind first-start', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    // The user's execution preparation resolves the worktree choice before it creates the conversation.
    await f.app.command({ type: 'worktree.dismiss', taskId: task.id });
    const [created, prepared] = await Promise.all([
      f.app.createConversation(task.id, { ensureFirst: true }),
      f.app.prepareMessageConversation(task.id),
    ]);
    expect(prepared.sessionId).toBe(created);
    expect(f.store.requireTask(task.id).sessionIds).toEqual([created]);
    expect(f.git.created).toBe(0);
  });

  it('lets the plus action add a conversation after the preparation', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    const prepared = await f.app.prepareMessageConversation(task.id);
    const extra = await f.app.createConversation(task.id);
    expect(extra).not.toBe(prepared.sessionId);
    expect(f.store.requireTask(task.id).sessionIds).toHaveLength(2);
  });

  it('reuses the prepared conversation through the queued first-start command', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    const prepared = await f.app.prepareMessageConversation(task.id);
    await f.app.command({ type: 'conversation.create', taskId: task.id, ensureFirst: true });
    expect(f.store.requireTask(task.id).sessionIds).toEqual([prepared.sessionId]);
  });

  it('blocks a preparing worktree binding as well as an error binding', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    await f.store.transact(draft => {
      draft.tasks.find(value => value.id === task.id)!.worktree = { path: '/tree', branch: 'preparing', owned: true, status: 'preparing' };
    });
    await expect(f.app.prepareMessageConversation(task.id)).rejects.toMatchObject({ code: 'WORKTREE_BINDING_UNRESOLVED' });
    expect(f.sessions.dirs.size).toBe(0);
    expect(f.git.created).toBe(0);
  });

  it('keeps the created worktree when the conversation cannot be created', async () => {
    const f = await setup();
    const task = await f.app.createTask({ projectId: f.project.id, title: TITLE, description: '' });
    f.sessions.create = async () => { throw new KanbanError('SESSION_FAILED', 'No conversation.'); };
    await expect(f.app.prepareMessageConversation(task.id)).rejects.toMatchObject({ code: 'SESSION_FAILED' });
    expect(f.git.created).toBe(1);
    expect(f.store.requireTask(task.id).worktree).toMatchObject({ status: 'ready' });
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
  });
});
