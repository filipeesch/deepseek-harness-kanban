import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { InterCardMessaging } from '../../src/host/inter-card-messaging.js';
import { productToolDefinitions } from '../../src/host/tools.js';
import { TaskAttachmentStore } from '../../src/host/task-attachments/store.js';
import { KanbanError } from '../../src/shared/errors.js';
import { fixture, taskWithConversation } from './helpers.js';

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
let attachmentsRoot = '';
beforeEach(async () => { attachmentsRoot = await mkdtemp(path.join(tmpdir(), 'kanban-tool-contracts-')); });
afterEach(async () => { for (const value of active.splice(0)) await value.close(); await rm(attachmentsRoot, { recursive: true, force: true }); });

/** An initial stage with an entry instruction, so a creation queues a first start. */
const INSTRUCTED_WORKFLOW = ['name: Flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '    on_enter_prompt: |', '      Start the task.', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10));
/** A destination board that declares one specialist agent. */
const AGENT_WORKFLOW = ['name: Destination Flow', 'initial_column: backlog', 'agents:', '  - id: reviewer', '    name: Review', 'columns:', '  - id: backlog', '    label: Backlog', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10));

const exec = (sessionId = 'ordinary-session') => ({ signal: new AbortController().signal, agent: { id: sessionId }, callId: 'call-1', deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);

/**
 * The deterministic two-board fixture: a calling card with its conversation on
 * the calling board, and a destination card on another board of the same Hub, so
 * every test can tell the two possible targets apart.
 */
async function setup() {
  const attachmentStore = new TaskAttachmentStore(attachmentsRoot);
  const f = await fixture({
    taskAttachments: attachmentStore,
    answerAttachments: new TaskAttachmentStore(path.join(attachmentsRoot, 'answers')),
  });
  active.push(f);
  const destinationBoardId = (await f.app.command({ type: 'board.create', hubId: f.hub.id, name: 'Destination board' })).commandReceipt!.id as string;
  const calling = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Calling card', description: 'Calling body' });
  const destination = await f.app.createTask({ boardId: destinationBoardId, projectId: f.project.id, title: 'Destination card', description: 'Destination body' });
  // The message service reads the real host and records delivery and holds here,
  // so a refusal can be told apart from a delivery that actually happened.
  const delivered: Array<{ sessionId: string; text: string }> = [];
  const held: Array<{ taskId: string; columnId: string; agent?: string }> = [];
  const messaging = new InterCardMessaging({
    locateBySession: id => f.app.locator.bySession(id),
    locate: id => f.app.hubs.findTask(id),
    prepare: async () => { throw new Error('Preparation is not part of this fixture.'); },
    hold: async (taskId, message) => { held.push({ taskId, columnId: message.columnId, ...(message.agent === undefined ? {} : { agent: message.agent }) }); },
    agentConversation: async () => 'specialist-session',
    delivery: { deliver: async (sessionId, delivery) => { delivered.push({ sessionId, text: delivery.text }); } },
  });
  const tools = productToolDefinitions(f.app, f.app.boards, messaging);
  const named = (name: string): ToolDefinition => {
    const found = tools.find(value => value.name === name);
    if (!found) throw new Error('Missing tool ' + name);
    return found;
  };
  const run = (name: string, args: Record<string, unknown>, sessionId = 'ordinary-session'): Promise<unknown> => named(name).execute(args, exec(sessionId));
  const schema = (name: string) => named(name).parameters as { properties: Record<string, any>; required?: string[] };
  const file = async (name: string, body: string): Promise<string> => { const target = path.join(attachmentsRoot, name); await writeFile(target, body); return target; };
  return { ...f, destinationBoardId, calling, destination, callingSessionId: calling.sessionIds[0]!, tools, named, run, schema, delivered, held, file, attachmentStore };
}

function sorted(value: readonly string[] | undefined): string[] {
  return [...(value ?? [])].sort();
}

describe('emitted write declarations', () => {
  it('marks every unconditionally required write input as required', async () => {
    const f = await setup();
    const required: Record<string, string[]> = {
      create_card: ['board_id', 'description', 'project_id', 'title'],
      edit_card: ['task_id'],
      delete_card: ['confirmed', 'task_id'],
      create_note: ['content'],
      update_note: ['id'],
      create_relation: ['relations'],
      delete_relation: ['relation_ids'],
      pause_task: ['reason'],
      resume_task: [],
      set_next_transition: [],
      send_task_message: ['message'],
    };
    for (const [name, expected] of Object.entries(required)) {
      expect(sorted(f.schema(name).required), name).toEqual(sorted(expected));
    }
  });

  it('requires the nested relation fields and refuses an incomplete or unknown item', async () => {
    const f = await setup();
    const relations = f.schema('create_relation').properties.relations as { type: string; items: { required?: string[]; properties: Record<string, unknown>; additionalProperties: boolean } };
    expect(relations.type).toBe('array');
    expect(sorted(relations.items.required)).toEqual(['from', 'to', 'type']);
    expect(relations.items.additionalProperties).toBe(false);
    await expect(f.run('create_relation', { relations: [{ type: 'epic', from: f.calling.id }] })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(f.run('create_relation', { relations: [{ type: 'epic', from: f.calling.id, to: f.destination.id, direction: 'outgoing' }] })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    expect(f.store.snapshot().relations).toBeUndefined();
  });

  it('rejects wrong-typed arguments through the registered dispatch before any effect', async () => {
    const f = await setup();
    const before = structuredClone(f.store.snapshot());
    await expect(f.run('delete_card', { task_id: f.destination.id, hub_id: f.hub.id, confirmed: 'true' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(f.run('edit_card', { task_id: 7, title: 'Typed' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(f.run('pause_task', { task_id: f.calling.id, reason: 12 })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(f.run('send_task_message', { message: 12 }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    expect(f.store.snapshot()).toEqual(before);
    expect(f.delivered).toEqual([]);
    expect(f.held).toEqual([]);
  });

  it('describes the conditional rules the handlers enforce', async () => {
    const f = await setup();
    const note = f.named('create_note');
    expect(note.description).toContain('nonblank');
    expect(note.parameters).toMatchObject({ type: 'object', properties: { content: { description: expect.stringContaining('nonblank') } } });
    const update = f.named('update_note');
    expect(update.description).toContain('content, tags, or both');
    expect(update.description).toContain('empty list clears them');
    expect(JSON.stringify(update.parameters)).toContain('omitting the field keeps the stored tags');
    for (const name of ['create_relation', 'delete_relation']) {
      expect(f.named(name).description).toContain('all or nothing');
      expect(f.named(name).description).toContain('at most 100 per call');
    }
    for (const name of ['pause_task', 'resume_task']) {
      expect(JSON.stringify(f.named(name).parameters)).toContain('An explicitly blank ID is refused');
    }
    expect(f.named('pause_task').description).toContain('Omit task_id in a task conversation');
    expect(JSON.stringify(f.named('pause_task').parameters)).toContain('Required, nonblank, and shown on the card');
    const transition = f.named('set_next_transition');
    expect(transition.description).toContain('Only the task owning this conversation can be affected');
    expect(transition.description).toContain('omit column_id, reason, parameters, and exception to clear the declaration');
    expect(JSON.stringify(transition.parameters)).toContain('Supplying it, even as false, requires column_id');
    expect(JSON.stringify(transition.parameters)).toContain('Supply exactly the declared names with nonempty string values');
    const message = f.named('send_task_message');
    expect(message.description).toContain('Name another task of the same Hub with task_id');
    expect(message.description).toContain('deliver_at is refused');
    expect(JSON.stringify(message.parameters)).toContain("resolved from the target task's workflow");
    expect(JSON.stringify(message.parameters)).toContain('with another task it is refused');
  });
});

describe('card creation contract', () => {
  it('describes the intended card target instead of an own-card-only rule', async () => {
    const f = await setup();
    for (const name of ['edit_card', 'delete_card']) {
      const description = String(f.schema(name).properties.task_id.description);
      expect(description, name).toContain('Name the card you intend');
      expect(description, name).toContain('A blank ID is refused');
      expect(description, name).not.toContain('must name its own card');
    }
    // The handlers accept both explicit targets: the calling card and a same-Hub
    // card on another board (covered by the editing and deletion tests below).
    await expect(f.run('edit_card', { task_id: f.calling.id, title: 'Calling updated' })).resolves.toMatchObject({ id: f.calling.id });
    await expect(f.run('edit_card', { task_id: f.destination.id, title: 'Destination updated' })).resolves.toMatchObject({ id: f.destination.id });
  });

  it('refuses a missing, blank, unknown, or ineligible destination before any side effect', async () => {
    const f = await setup();
    await f.store.saveBoardWorkflow(f.destinationBoardId, INSTRUCTED_WORKFLOW);
    const other = await f.store.saveProject({ name: 'Other', projectPath: f.projectPath, gitRootPath: f.gitRoot });
    const before = f.store.snapshot().tasks.length;
    const sessionsBefore = f.sessions.dirs.size;
    // A missing field never reaches the handler, in a task conversation or outside one.
    await expect(f.run('create_card', { project_id: f.project.id, title: 'No board', description: 'Body' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(f.run('create_card', { board_id: f.destinationBoardId, project_id: f.project.id, title: 'No body' }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(f.run('create_card', { board_id: '   ', project_id: f.project.id, title: 'Blank board', description: 'Body' }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('create_card', { board_id: f.destinationBoardId, project_id: f.project.id, title: '   ', description: 'Body' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('create_card', { board_id: f.destinationBoardId, project_id: f.project.id, title: 'Blank body', description: '  \n ' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('create_card', { board_id: 'ghost-board', project_id: f.project.id, title: 'Ghost board', description: 'Body' })).rejects.toMatchObject({ code: 'BOARD_NOT_FOUND' });
    await expect(f.run('create_card', { board_id: f.destinationBoardId, project_id: 'ghost-project', title: 'Ghost project', description: 'Body' })).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    // The destination board's scope decides eligibility, not the calling board.
    await f.app.command({ type: 'board.projects.save', hubId: f.hub.id, boardId: f.destinationBoardId, projectKeys: [f.project.projectKey] });
    await expect(f.run('create_card', { board_id: f.destinationBoardId, project_id: other.id, title: 'Ineligible', description: 'Body' })).rejects.toMatchObject({ code: 'PROJECT_NOT_ALLOWED_ON_BOARD' });
    expect(f.store.snapshot().tasks).toHaveLength(before);
    expect(f.git.created).toBe(0);
    expect(f.sessions.dirs.size).toBe(sessionsBefore);
    expect(f.sessions.sent).toEqual([]);
  });

  it('refuses an invalid required creation input before staging any attachment byte', async () => {
    const f = await setup();
    const stored = vi.spyOn(f.attachmentStore, 'store');
    const source = await f.file('evidence.txt', 'synthetic review fixture');
    const common = { board_id: f.destinationBoardId, project_id: f.project.id, title: 'Valid title', description: 'Body', attachments: [source] };
    const before = f.store.snapshot().tasks.length;
    await expect(f.run('create_card', { ...common, title: '   ' }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(stored).not.toHaveBeenCalled();
    // A readable attachment does not save a project the destination board refuses.
    const other = await f.store.saveProject({ name: 'Other', projectPath: f.projectPath, gitRootPath: f.gitRoot });
    await f.app.command({ type: 'board.projects.save', hubId: f.hub.id, boardId: f.destinationBoardId, projectKeys: [f.project.projectKey] });
    await expect(f.run('create_card', { ...common, project_id: other.id }, f.callingSessionId)).rejects.toMatchObject({ code: 'PROJECT_NOT_ALLOWED_ON_BOARD' });
    expect(stored).not.toHaveBeenCalled();
    expect(f.store.snapshot().tasks).toHaveLength(before);
    expect(f.git.created).toBe(0);
    expect(f.sessions.sent).toEqual([]);
    // The valid call still stages and records exactly one file on the named board.
    const created = await f.run('create_card', common, f.callingSessionId) as { id: string; boardId: string };
    expect(stored).toHaveBeenCalledTimes(1);
    expect(f.store.requireTask(created.id).attachments).toHaveLength(1);
    expect(f.store.requireTask(created.id).boardId).toBe(f.destinationBoardId);
  });

  it('creates exactly one card on the named board and returns its receipt while the first start is pending', async () => {
    const f = await setup();
    await f.store.saveBoardWorkflow(f.destinationBoardId, INSTRUCTED_WORKFLOW);
    let entered!: () => void;
    const atStart = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const create = f.git.create.bind(f.git);
    f.git.create = async (...args) => { entered(); await gate; return create(...args); };
    try {
      const receipt = await f.run('create_card', { board_id: f.destinationBoardId, project_id: f.project.id, title: 'Cross board', description: 'Body' }, f.callingSessionId) as { id: string; boardId: string; firstExecution: unknown };
      expect(receipt.boardId).toBe(f.destinationBoardId);
      expect(receipt.firstExecution).toEqual({ status: 'queued' });
      await atStart;
      const stored = f.store.requireTask(receipt.id);
      expect(stored.boardId).toBe(f.destinationBoardId);
      expect(stored.firstStart?.status).toBe('pending');
      expect(f.store.snapshot().tasks.filter(task => task.boardId === f.destinationBoardId)).toHaveLength(2);
      expect(f.store.snapshot().tasks.filter(task => task.boardId === f.board.id)).toHaveLength(1);
      expect(f.sessions.sent).toEqual([]);
    } finally { release(); }
    await f.app.whenFirstStartsSettled();
    expect(f.sessions.sent).toHaveLength(1);
  });
});

describe('card editing contract', () => {
  it('refuses an omitted, empty, whitespace-only, or unknown target without changing any card', async () => {
    const f = await setup();
    const before = structuredClone(f.store.snapshot());
    await expect(f.run('edit_card', { title: 'No target' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(f.run('edit_card', { task_id: '', title: 'Blank' }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('edit_card', { task_id: '   ', title: 'Whitespace' }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('edit_card', { task_id: 'ghost', title: 'Unknown' })).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
    expect(f.store.snapshot()).toEqual(before);
  });

  it('refuses a patch with no change, a blank title, or an unconfirmed removal', async () => {
    const f = await setup();
    const source = await f.file('evidence.txt', 'bytes');
    await f.run('edit_card', { task_id: f.calling.id, attachments: [source] });
    const attachment = f.store.requireTask(f.calling.id).attachments![0]!;
    await expect(f.run('edit_card', { task_id: f.calling.id })).rejects.toMatchObject({ code: 'INVALID_EDIT' });
    await expect(f.run('edit_card', { task_id: f.calling.id, confirmed: true })).rejects.toMatchObject({ code: 'INVALID_EDIT' });
    await expect(f.run('edit_card', { task_id: f.calling.id, title: '   ' })).rejects.toMatchObject({ code: 'INVALID_EDIT' });
    await expect(f.run('edit_card', { task_id: f.calling.id, remove_attachments: [attachment.id] })).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    expect(f.store.requireTask(f.calling.id).attachments?.map(value => value.id)).toEqual([attachment.id]);
    expect(Buffer.from((await f.app.readTaskAttachment(f.hub.id, f.calling.id, attachment.id)).data).toString()).toBe('bytes');
  });

  it('edits exactly the named card on either board and keeps an omitted description', async () => {
    const f = await setup();
    await f.run('edit_card', { task_id: f.calling.id, title: 'Calling renamed' }, f.callingSessionId);
    const calling = f.store.requireTask(f.calling.id);
    expect(calling.title).toBe('Calling renamed');
    expect(calling.description).toBe('Calling body');
    await f.run('edit_card', { task_id: f.destination.id, description: 'Replaced body' }, f.callingSessionId);
    const destination = f.store.requireTask(f.destination.id);
    expect(destination.description).toBe('Replaced body');
    expect(destination.title).toBe('Destination card');
    expect(f.store.requireTask(f.calling.id).description).toBe('Calling body');
    await f.run('edit_card', { task_id: f.destination.id, description: '' }, f.callingSessionId);
    expect(f.store.requireTask(f.destination.id).description).toBe('');
    expect(f.store.requireTask(f.destination.id).title).toBe('Destination card');
    expect(f.sessions.sent).toEqual([]);
  });

  it('adds and removes attachments on the named card only', async () => {
    const f = await setup();
    const added = await f.file('note.txt', 'notes');
    await f.run('edit_card', { task_id: f.destination.id, attachments: [added] }, f.callingSessionId);
    const attachment = f.store.requireTask(f.destination.id).attachments![0]!;
    expect(f.store.requireTask(f.calling.id).attachments).toBeUndefined();
    await f.run('edit_card', { task_id: f.destination.id, remove_attachments: [attachment.id], confirmed: true }, f.callingSessionId);
    expect(f.store.requireTask(f.destination.id).attachments).toBeUndefined();
    expect(f.store.requireTask(f.destination.id).title).toBe('Destination card');
  });
});

describe('card deletion contract', () => {
  it('refuses a target problem or an unauthorized call before reading consequences', async () => {
    const f = await setup();
    // Any consequence read would throw this sentinel instead of the contract error.
    f.app.preview = async () => { throw new KanbanError('PREVIEW_REACHED', 'The consequence read must not run.'); };
    await expect(f.run('delete_card', { confirmed: true }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(f.run('delete_card', { task_id: '   ', confirmed: true }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('delete_card', { task_id: 'ghost', confirmed: true }, f.callingSessionId)).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
    await expect(f.run('delete_card', { task_id: f.destination.id, confirmed: false }, f.callingSessionId)).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    // A card of another Hub is refused as a scope mismatch, never as a missing task.
    const secondHub = await f.hubs.createHub('Second Hub');
    const otherStore = f.hubs.hub(secondHub.id);
    await otherStore.addBoard('Other board');
    const otherProject = await otherStore.saveProject({ name: 'Other', projectPath: f.projectPath, gitRootPath: f.gitRoot });
    const foreign = await otherStore.createTask({ projectId: otherProject.id, title: 'Foreign', description: '' });
    await expect(f.run('delete_card', { task_id: foreign.id, confirmed: true }, f.callingSessionId)).rejects.toMatchObject({ code: 'TASK_OUTSIDE_HUB' });
    for (const taskId of [f.calling.id, f.destination.id, foreign.id]) expect(f.hubs.requireTask(taskId).task.operation ?? null).toBeNull();
  });

  it('deletes only the card named on the other board of the same Hub', async () => {
    const f = await setup();
    const value = await f.run('delete_card', { task_id: f.destination.id, confirmed: true }, f.callingSessionId) as { card: { id: string }; operation: { phase: string } };
    expect(value.card.id).toBe(f.destination.id);
    expect(value.operation.phase).toBe('queued');
    await f.app.worktrees.settle();
    expect(f.store.snapshot().tasks.some(task => task.id === f.destination.id)).toBe(false);
    expect(f.store.snapshot().tasks.some(task => task.id === f.calling.id)).toBe(true);
  });
});

describe('blank identifiers do not inherit mutation scope', () => {
  it('rejects a blank note, pause, or resume target without touching the calling card', async () => {
    const f = await setup();
    const before = structuredClone(f.store.snapshot().tasks);
    // Blank is a mistake in both conversation types: it never resolves to the caller.
    for (const session of [f.callingSessionId, 'ordinary-session']) {
      await expect(f.run('create_note', { task_id: '   ', content: 'Blank target' }, session)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(f.run('update_note', { task_id: '', id: 'note-1', content: 'Blank target' }, session)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(f.run('pause_task', { task_id: '', reason: 'Wait.' }, session)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(f.run('resume_task', { task_id: '  ' }, session)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    expect(f.store.snapshot().tasks).toEqual(before);
    expect(f.store.snapshot().notes).toEqual([]);
  });

  it('keeps deliberate omission for a note, a pause, and a resume in a task conversation', async () => {
    const f = await setup();
    await f.app.command({ type: 'task.autoMode', taskId: f.calling.id, enabled: true });
    const note = await f.run('create_note', { content: 'Calling note' }, f.callingSessionId) as { taskId: string };
    expect(note.taskId).toBe(f.calling.id);
    await f.run('pause_task', { reason: 'Wait for the review.' }, f.callingSessionId);
    expect(f.store.requireTask(f.calling.id).autoMode).toMatchObject({ enabled: true, hold: { reason: 'Wait for the review.' } });
    const resumed = await f.run('resume_task', {}, f.callingSessionId) as { taskId: string; paused: boolean };
    expect(resumed).toMatchObject({ taskId: f.calling.id, paused: false });
    await expect(f.run('create_note', { content: 'No context' })).rejects.toMatchObject({ code: 'MISSING_TASK_CONTEXT' });
  });
});

describe('transition declaration contract', () => {
  it('refuses an exception flag without a destination and keeps the recorded transition', async () => {
    const f = await setup();
    await f.store.saveBoardWorkflow(f.board.id, ['name: Flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '    allowed_transitions: [done]', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10)));
    await f.run('set_next_transition', { column_id: 'done', reason: 'The work is complete.' }, f.callingSessionId);
    await expect(f.run('set_next_transition', { exception: true }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(f.store.requireTask(f.calling.id).recordedTransition).toMatchObject({ columnId: 'done' });
    const cleared = await f.run('set_next_transition', {}, f.callingSessionId) as { recorded: unknown };
    expect(cleared.recorded).toBeNull();
    expect(f.store.requireTask(f.calling.id).recordedTransition).toBeUndefined();
    const declared = await f.run('set_next_transition', { column_id: 'done', reason: 'Ship it.' }, f.callingSessionId) as { recorded: { columnId: string } };
    expect(declared.recorded.columnId).toBe('done');
  });
});

describe('task message addressing contract', () => {
  it('rejects a blank target and a stage named on another task without holding or delivering', async () => {
    const f = await setup();
    await f.store.saveBoardWorkflow(f.destinationBoardId, AGENT_WORKFLOW);
    await expect(f.run('send_task_message', { task_id: '', message: 'Hello.' }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('send_task_message', { task_id: '   ', message: 'Hello.' }, f.callingSessionId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(f.run('send_task_message', { task_id: f.destination.id, deliver_at: 'done', message: 'Hello.' }, f.callingSessionId)).rejects.toMatchObject({ code: 'CROSS_TASK_ADDRESS' });
    await expect(f.run('send_task_message', { task_id: f.destination.id, message: '   ' }, f.callingSessionId)).rejects.toMatchObject({ code: 'EMPTY_MESSAGE' });
    expect(f.delivered).toEqual([]);
    expect(f.held).toEqual([]);
  });

  it('delivers to a specialist of another card in the same Hub and holds a same-task stage message', async () => {
    const f = await setup();
    await f.store.saveBoardWorkflow(f.destinationBoardId, AGENT_WORKFLOW);
    const specialist = await f.run('send_task_message', { task_id: f.destination.id, agent: 'reviewer', message: 'Review the plan.' }, f.callingSessionId) as { delivered: boolean; target: { taskId: string; sessionId: string } };
    expect(specialist).toMatchObject({ delivered: true, target: { taskId: f.destination.id, sessionId: 'specialist-session' } });
    expect(f.delivered).toHaveLength(1);
    const handoff = await f.run('send_task_message', { deliver_at: 'done', message: 'Report for the next stage.' }, f.callingSessionId) as { delivered: boolean; held: { columnId: string } };
    expect(handoff).toMatchObject({ delivered: false, held: { columnId: 'done' } });
    expect(f.held).toEqual([{ taskId: f.calling.id, columnId: 'done' }]);
    expect(f.delivered).toHaveLength(1);
    await expect(f.run('send_task_message', { task_id: f.destination.id, agent: 'missing', message: 'Hello.' }, f.callingSessionId)).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' });
  });
});