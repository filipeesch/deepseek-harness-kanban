import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { productToolDefinitions } from '../../src/host/tools/index.js';
import { createStageDelivery } from '../../src/host/stage-delivery.js';
import { KanbanError } from '../../src/shared/errors.js';
import { fixture, taskWithConversation } from './helpers.js';

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const value of active.splice(0)) await value.close(); });
async function setup() { const value = await fixture(); active.push(value); return value; }

const INSTRUCTED_WORKFLOW = ['name: Flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '    on_enter_prompt: |', '      Start the task.', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10));
const DONE_ONLY_WORKFLOW = ['name: Flow', 'initial_column: done', 'columns:', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10));
const RENAMED_WORKFLOW = ['name: Flow', 'initial_column: intake', 'columns:', '  - id: intake', '    label: Intake', '    on_enter_prompt: |', '      Start the task.', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10));

async function instructed(f: Awaited<ReturnType<typeof setup>>): Promise<void> {
  await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW);
}
function tool(f: Awaited<ReturnType<typeof setup>>, name: string): ToolDefinition {
  const definition = productToolDefinitions(f.app).find(candidate => candidate.name === name);
  if (!definition) throw new Error('Missing product tool ' + name);
  return definition;
}
const exec = () => ({ signal: new AbortController().signal, agent: { id: 'ordinary-session' }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);

describe('CCS-01 replaced instruction is never admitted', () => {
  it('rejects the reviewed instruction replaced during the production adapter history read', async () => {
    const f = await setup(); await instructed(f);
    let entered!: () => void; const atHistory = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    const admitted: string[] = [];
    // The production adapter: resolve, gated durable history read, final guard, send.
    f.sessions.deliverStageInstruction = createStageDelivery({
      resolve: async () => ({ pending: () => false }),
      events: async () => { entered(); await gate; return []; },
      deliver: (_target, delivery) => { admitted.push(delivery.text); },
    });
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Gated history', description: '' }, true);
    await atHistory;
    // Replace only the original prompt while the adapter still holds its last read.
    await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW.replace('Start the task.', 'Start it differently.'));
    release();
    await f.app.whenFirstStartsSettled();
    expect(admitted).toEqual([]);
    const current = f.store.requireTask(receipt.task.id);
    expect(current.firstStart).toMatchObject({ status: 'failed', error: { code: 'INSTRUCTION_CHANGED' } });
    expect(current.instructionPending).toBeDefined();
  });

  it('admits an unchanged instruction exactly once through the same adapter', async () => {
    const f = await setup(); await instructed(f);
    let entered!: () => void; const atHistory = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    const admitted: string[] = [];
    f.sessions.deliverStageInstruction = createStageDelivery({
      resolve: async () => ({ pending: () => false }),
      events: async () => { entered(); await gate; return []; },
      deliver: (_target, delivery) => { admitted.push(delivery.text); },
    });
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Unchanged history', description: '' }, true);
    await atHistory;
    release();
    await f.app.whenFirstStartsSettled();
    expect(admitted).toHaveLength(1);
    const current = f.store.requireTask(receipt.task.id);
    expect(current.firstStart?.status).toBe('dispatched');
    expect(current.instructionPending).toBeUndefined();
  });
});

describe('CCS-03 native acceptance survives local finalization failure', () => {
  it('converges the recorded outcome after post-admission storage failures with one admission', async () => {
    const f = await setup(); await instructed(f);
    const admitted: string[] = [];
    f.sessions.deliverStageInstruction = async (_id, delivery) => { admitted.push(delivery.text); };
    const transact = f.hubs.transact.bind(f.hubs);
    let failures = 2;
    f.hubs.transact = async (hubId, change, expectedRevision, validate, beforeCommit) => {
      const before = f.hubs.requireHub(hubId);
      const probe = structuredClone(before);
      await change(probe);
      const clears = before.tasks.some(task => task.instructionPending !== undefined
        && probe.tasks.find(value => value.id === task.id)?.instructionPending === undefined);
      if (clears && failures > 0) { failures -= 1; throw new KanbanError('STORAGE_FAILED', 'Injected post-admission write failure.'); }
      return transact(hubId, change, expectedRevision, validate, beforeCommit);
    };
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Post-admission failure', description: '' }, true);
    await f.app.whenFirstStartsSettled();
    expect(failures).toBe(0);
    expect(admitted).toHaveLength(1);
    const current = f.store.requireTask(receipt.task.id);
    expect(current.firstStart).toMatchObject({ status: 'dispatched' });
    expect(current.instructionPending).toBeUndefined();
    expect(f.store.snapshot().tasks.some(task => task.id === receipt.task.id)).toBe(true);
  });
});

describe('CCS-04 native startup does not hold independent operations', () => {
  it('returns an unrelated tool receipt and the truthful pending card before release', async () => {
    const f = await setup(); await instructed(f);
    const otherBoardId = (await f.app.command({ type: 'board.create', hubId: f.hub.id, name: 'Other board' })).commandReceipt!.id as string;
    const create = tool(f, 'create_card'); const getCard = tool(f, 'get_card');
    let enteredCreate!: () => void; const atCreate = new Promise<void>(resolve => { enteredCreate = resolve; });
    let releaseCreate!: () => void; const createGate = new Promise<void>(resolve => { releaseCreate = resolve; });
    const createSession = f.sessions.create.bind(f.sessions);
    f.sessions.create = async (...args) => { enteredCreate(); await createGate; return createSession(...args); };
    let enteredDeliver!: () => void; const atDeliver = new Promise<void>(resolve => { enteredDeliver = resolve; });
    let releaseDeliver!: () => void; const deliverGate = new Promise<void>(resolve => { releaseDeliver = resolve; });
    const deliver = f.sessions.deliverStageInstruction.bind(f.sessions);
    f.sessions.deliverStageInstruction = async (id, delivery) => { enteredDeliver(); await deliverGate; return deliver(id, delivery); };
    let releaseFacts!: () => void; const factsGate = new Promise<void>(resolve => { releaseFacts = resolve; });
    let factsCalls = 0;
    const facts = f.sessions.facts.bind(f.sessions);
    // A card read must not wait on this native read while its start is pending.
    f.sessions.facts = async id => { factsCalls += 1; await factsGate; return facts(id); };
    try {
      const first = await create.execute({ board_id: f.board.id, project_id: f.project.id, title: 'Native startup', description: 'Body' }, exec()) as { id: string; firstExecution: { status: string } };
      expect(first.firstExecution).toEqual({ status: 'queued' });
      await atCreate;
      // A valid unrelated creation returns its persisted receipt during the native wait.
      const second = await create.execute({ board_id: otherBoardId, project_id: f.project.id, title: 'Unrelated', description: 'Body' }, exec()) as { id: string; boardId: string; firstExecution: { status: string } };
      expect(second).toMatchObject({ boardId: otherBoardId, firstExecution: { status: 'not-applicable' } });
      expect(f.store.requireTask(second.id).boardId).toBe(otherBoardId);
      // The saved card's durable read does not wait on native startup facts.
      const beforeFacts = factsCalls;
      const pending = await getCard.execute({ task_id: first.id }, exec()) as { firstExecution: { status: string } };
      expect(pending.firstExecution.status).toBe('pending');
      expect(factsCalls).toBe(beforeFacts);
      releaseCreate();
      await atDeliver;
      const duringDispatch = await getCard.execute({ task_id: first.id }, exec()) as { firstExecution: { status: string } };
      expect(duringDispatch.firstExecution.status).toBe('pending');
      releaseDeliver();
      await f.app.whenFirstStartsSettled();
      expect(f.sessions.sent).toHaveLength(1);
      releaseFacts();
      const settled = await getCard.execute({ task_id: first.id }, exec()) as { firstExecution: { status: string } };
      expect(settled.firstExecution.status).toBe('dispatched');
    } finally {
      releaseCreate(); releaseDeliver(); releaseFacts();
    }
  });
});

describe('CCS-05 historical initial stage stays editable', () => {
  it('removes the unused instructed initial stage after a dispatched and a failed outcome', async () => {
    for (const outcome of ['dispatched', 'failed'] as const) {
      const f = await setup(); await instructed(f);
      if (outcome === 'failed') f.git.create = async () => { throw new KanbanError('GIT_FAILED', 'No checkout.'); };
      const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Historical ' + outcome, description: '' }, true);
      await f.app.whenFirstStartsSettled();
      expect(f.store.requireTask(receipt.task.id).firstStart?.status).toBe(outcome);
      // A failed creation keeps its failed context operation; return it to base
      // first, exactly as the card's recovery action does.
      if (outcome === 'failed') await f.app.command({ type: 'operation.return', taskId: receipt.task.id });
      await f.app.command({ type: 'task.move', taskId: receipt.task.id, columnId: 'done' });
      await expect(f.store.saveBoardWorkflow(f.board.id, DONE_ONLY_WORKFLOW)).resolves.toMatchObject({ initialColumnId: 'done' });
      const current = f.store.requireTask(receipt.task.id);
      expect(current.firstStart).toMatchObject({ status: outcome, columnId: 'backlog' });
      expect(f.sessions.sent).toHaveLength(outcome === 'dispatched' ? 1 : 0);
    }
  });

  it('renames the unused instructed initial stage without rejecting the save', async () => {
    const f = await setup(); await instructed(f);
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Renamed stage', description: '' }, true);
    await f.app.whenFirstStartsSettled();
    expect(f.store.requireTask(receipt.task.id).firstStart?.status).toBe('dispatched');
    await f.app.command({ type: 'task.move', taskId: receipt.task.id, columnId: 'done' });
    await expect(f.store.saveBoardWorkflow(f.board.id, RENAMED_WORKFLOW)).resolves.toMatchObject({ initialColumnId: 'intake' });
    const current = f.store.requireTask(receipt.task.id);
    expect(current.firstStart).toMatchObject({ status: 'dispatched', columnId: 'backlog' });
    expect(f.sessions.sent).toHaveLength(1);
  });
});

describe('CCS-03 known acceptance converges after storage recovers', () => {
  it('keeps an accepted start pending but honest, then records it on a supported status read', async () => {
    const f = await setup(); await instructed(f);
    const admitted: string[] = [];
    f.sessions.deliverStageInstruction = async (_id, delivery) => { admitted.push(delivery.text); };
    const transact = f.hubs.transact.bind(f.hubs);
    let failures = 4;
    f.hubs.transact = async (hubId, change, expectedRevision, validate, beforeCommit) => {
      const before = f.hubs.requireHub(hubId);
      const probe = structuredClone(before);
      await change(probe);
      const clears = before.tasks.some(task => task.instructionPending !== undefined
        && probe.tasks.find(value => value.id === task.id)?.instructionPending === undefined);
      if (clears && failures > 0) { failures -= 1; throw new KanbanError('STORAGE_FAILED', 'Injected post-admission write failure.'); }
      return transact(hubId, change, expectedRevision, validate, beforeCommit);
    };
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Exhausted finalization', description: '' }, true);
    await f.app.whenFirstStartsSettled();
    // Exhausted local writes keep the truth pending, never a false failure.
    expect(f.store.requireTask(receipt.task.id).firstStart?.status).toBe('pending');
    expect(admitted).toHaveLength(1);
    // The pending record still keeps a competing manual run out.
    await expect(f.app.startFirstExecution(receipt.task.id, { send: true, columnId: 'backlog' }))
      .rejects.toMatchObject({ code: 'FIRST_START_PENDING' });
    // Storage recovers without a restart; the supported status read converges it.
    f.hubs.transact = transact;
    const card = await tool(f, 'get_card').execute({ task_id: receipt.task.id }, exec()) as { firstExecution: { status: string } };
    expect(card.firstExecution.status).toBe('dispatched');
    const current = f.store.requireTask(receipt.task.id);
    expect(current.firstStart).toMatchObject({ status: 'dispatched' });
    expect(current.instructionPending).toBeUndefined();
    expect(admitted).toHaveLength(1);
    expect(f.sessions.sent).toHaveLength(0);
  });
});

describe('CCS-09 known refusal converges after storage recovers', () => {
  it('records the exact refusal on get_card without repeating admission', async () => {
    const f = await setup(); await instructed(f);
    let admissionAttempts = 0;
    f.sessions.deliverStageInstruction = async () => {
      admissionAttempts += 1;
      throw new KanbanError('NATIVE_REFUSED', 'Start was refused before admission.');
    };
    const transact = f.hubs.transact.bind(f.hubs);
    f.hubs.transact = async (hubId, change, expectedRevision, validate, beforeCommit) => {
      const before = f.hubs.requireHub(hubId);
      const draft = structuredClone(before);
      await change(draft);
      if (draft.tasks.some(task => task.firstStart?.status === 'failed'
        && before.tasks.find(value => value.id === task.id)?.firstStart?.status === 'pending')) {
        throw new KanbanError('STORAGE_FAILED', 'Cannot persist the refusal yet.');
      }
      return transact(hubId, change, expectedRevision, validate, beforeCommit);
    };
    const { task } = await f.app.createTaskAndStart({ boardId: f.board.id, projectId: f.project.id, title: 'Refused start', description: 'Body' }, true);
    await f.app.whenFirstStartsSettled();
    expect(f.store.requireTask(task.id).firstStart?.status).toBe('pending');
    expect(admissionAttempts).toBe(1);
    f.hubs.transact = transact;
    const result = await tool(f, 'get_card').execute({ task_id: task.id }, exec());
    expect(result).toMatchObject({ id: task.id, firstExecution: { status: 'failed', error: { code: 'NATIVE_REFUSED' } } });
    const current = f.store.requireTask(task.id);
    expect(current.firstStart?.status).toBe('failed');
    expect(current.instructionPending).toEqual(task.instructionPending);
    expect(admissionAttempts).toBe(1);
  });
});

describe('CCS-09 overlapping status reads share first-start recovery', () => {
  it.each(['status read', 'repository change'] as const)('joins a gated recovery started by a %s', async (trigger) => {
    const f = await setup(); await instructed(f);
    const refusal = { code: 'NATIVE_REFUSED', message: 'Start was refused before admission.', details: { reason: 'fixture' } };
    let admissionAttempts = 0;
    f.sessions.deliverStageInstruction = async () => {
      admissionAttempts += 1;
      throw new KanbanError(refusal.code, refusal.message, refusal.details);
    };
    let writable = false;
    let recoveryWrites = 0;
    let writing!: () => void;
    const atWrite = new Promise<void>(resolve => { writing = resolve; });
    let release!: () => void;
    const writeGate = new Promise<void>(resolve => { release = resolve; });
    const transact = f.hubs.transact.bind(f.hubs);
    f.hubs.transact = async (hubId, change, expectedRevision, validate, beforeCommit) => {
      const before = f.hubs.requireHub(hubId);
      const draft = structuredClone(before);
      await change(draft);
      if (draft.tasks.some(task => task.firstStart?.status === 'failed'
        && before.tasks.find(value => value.id === task.id)?.firstStart?.status === 'pending')) {
        if (!writable) throw new KanbanError('STORAGE_FAILED', 'Cannot persist the refusal yet.');
        recoveryWrites += 1;
        writing();
        await writeGate;
      }
      return transact(hubId, change, expectedRevision, validate, beforeCommit);
    };
    const { task } = await f.app.createTaskAndStart({ boardId: f.board.id, projectId: f.project.id, title: 'Overlapping reads', description: 'Body' }, true);
    await f.app.whenFirstStartsSettled();
    expect(f.store.requireTask(task.id).firstStart?.status).toBe('pending');
    writable = true;
    const read = () => tool(f, 'get_card').execute({ task_id: task.id }, exec());
    const reads: ReturnType<typeof read>[] = [];
    try {
      if (trigger === 'status read') reads.push(read());
      else await f.app.createTask({ boardId: f.board.id, projectId: f.project.id, title: 'Unrelated write', description: 'Body' });
      await atWrite;
      reads.push(read());
      // Let the overlapping read run while the known outcome is still gated in storage.
      await new Promise<void>(resolve => setImmediate(resolve));
    } finally { release(); }
    const results = await Promise.all(reads);
    for (const result of results) expect(result).toMatchObject({ id: task.id, firstExecution: { status: 'failed', error: refusal } });
    expect(recoveryWrites).toBe(1);
    expect(admissionAttempts).toBe(1);
    expect(f.store.requireTask(task.id).instructionPending).toEqual(task.instructionPending);
  });
});

describe('CCS-07 manual finalization failure is not silently reported', () => {
  it('fails the manual command when its marker write fails and never duplicates the instruction', async () => {
    const f = await setup(); await instructed(f);
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Manual finalization', description: '' });
    const marker = f.store.requireTask(task.id).instructionPending!;
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    const transact = f.hubs.transact.bind(f.hubs);
    let failed = false;
    f.hubs.transact = async (hubId, change, expectedRevision, validate, beforeCommit) => {
      const before = f.hubs.requireHub(hubId);
      const probe = structuredClone(before);
      await change(probe);
      const clears = before.tasks.some(candidate => candidate.instructionPending !== undefined
        && probe.tasks.find(value => value.id === candidate.id)?.instructionPending === undefined);
      if (clears && !failed) { failed = true; throw new KanbanError('STORAGE_FAILED', 'Injected manual finalization failure.'); }
      return transact(hubId, change, expectedRevision, validate, beforeCommit);
    };
    await expect(f.app.command({ type: 'task.runInstruction', taskId: task.id, columnId: 'backlog', expectedInstruction: instruction, expectedEnteredAt: marker.enteredAt }))
      .rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    expect(f.sessions.sent).toHaveLength(1);
    expect(f.store.requireTask(task.id).instructionPending).toEqual(marker);
  });
});

describe('CCS-08 ensure-first arbitration keeps one first conversation', () => {
  it('reuses the conversation another ensure-first won while native creation was gated', async () => {
    const f = await setup(); await instructed(f);
    let entered!: () => void; const atCreate = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    const createSession = f.sessions.create.bind(f.sessions);
    const created: string[] = [];
    f.sessions.create = async (...args) => {
      const id = await createSession(...args);
      created.push(id);
      if (created.length === 1) { entered(); await gate; }
      return id;
    };
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Concurrent open', description: '' }, true);
    await atCreate;
    const winner = await f.app.createConversation(receipt.task.id, { ensureFirst: true });
    release();
    await f.app.whenFirstStartsSettled();
    const current = f.store.requireTask(receipt.task.id);
    expect(winner).toBe(created[1]);
    expect(current.sessionIds).toEqual([winner]);
    expect(f.sessions.sent.map(entry => entry.id)).toEqual([winner]);
    // The speculative session lost the commit race and was archived, never persisted.
    expect(f.sessions.archived).toEqual([created[0]]);
  });
});
