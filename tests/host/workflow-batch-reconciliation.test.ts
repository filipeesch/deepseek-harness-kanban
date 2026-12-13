import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { productToolDefinitions } from '../../src/host/tools.js';
import { ownerConversationId } from '../../src/domain/conversation-role.js';
import { fixture } from './helpers.js';

const fixtures: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of fixtures.splice(0)) await f.close(); });

const exec = () => ({ signal: new AbortController().signal, agent: { id: 'architect-session' }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);

function named(definitions: ToolDefinition[], name: string): ToolDefinition {
  const definition = definitions.find(value => value.name === name);
  if (definition === undefined) throw new Error('Missing tool ' + name);
  return definition;
}

const BOUND_FLOW = [
  'name: Bound flow',
  'initial_column: todo',
  'agents:',
  '  - id: reviewer',
  '    name: Reviewer',
  'columns:',
  '  - id: todo',
  '    label: Todo',
  '    agent: reviewer',
  '    on_enter_prompt: First instruction.',
  '  - id: wait',
  '    label: Wait',
  '  - id: done',
  '    label: Done',
  '',
].join('\n');

function plainFlow(instruction: string): string {
  return [
    'name: Plain flow',
    'initial_column: todo',
    'columns:',
    '  - id: todo',
    '    label: Todo',
    '    on_enter_prompt: ' + instruction,
    '  - id: done',
    '    label: Done',
    '',
  ].join('\n');
}

async function setup() {
  const f = await fixture();
  fixtures.push(f);
  const tools = productToolDefinitions(f.app);
  const run = (name: string, args: Record<string, unknown>) => named(tools, name).execute(args, exec());
  const board = async (name: string, yaml: string): Promise<string> => {
    const created = await run('create_board', { hub_id: f.hub.id, name, workflow_yaml: yaml }) as { saved: boolean; id: string };
    if (!created.saved) throw new Error('board not created');
    return created.id;
  };
  return { f, run, board };
}

describe('coordinated commit reconciles effective Hub state', () => {
  it('removes the stale binding, drops the stranded message, and normalizes preset metadata in one revision', async () => {
    const { f, run, board } = await setup();
    const one = await board('Bound one', BOUND_FLOW);
    const two = await board('Bound two', BOUND_FLOW);
    const three = await board('Bound three', plainFlow('Plain instruction.'));
    const cardOne = await f.app.createTask({ projectId: f.project.id, boardId: one, title: 'Bound card one', description: '' });
    const cardTwo = await f.app.createTask({ projectId: f.project.id, boardId: two, title: 'Bound card two', description: '' });
    const cardThree = await f.app.createTask({ projectId: f.project.id, boardId: three, title: 'Plain card', description: '' });
    await f.store.addSession(cardOne.id, 'main-one');
    await f.store.addSession(cardOne.id, 'specialist-one', undefined, 'reviewer');
    await f.store.addSession(cardTwo.id, 'main-two');
    await f.store.addSession(cardTwo.id, 'specialist-two', undefined, 'reviewer');
    const now = new Date().toISOString();
    await f.hubs.hub(f.hub.id).transact(draft => {
      draft.boards.find(value => value.id === one)!.defaultPresetMode = 'host';
      draft.boards.find(value => value.id === two)!.defaultPresetMode = 'host';
      void now;
    });
    const revision = f.hubs.requireHub(f.hub.id).revision;
    const preview = await run('preview_workflow_batch', {
      hub_id: f.hub.id, expected_revision: revision,
      boards: [
        { board_id: one, operations: [{ op: 'set_stage_agent', stage_id: 'todo', agent_id: '' }, { op: 'remove_agent', agent_id: 'reviewer' }, { op: 'set_stage_prompt', stage_id: 'todo', prompt: 'Second instruction.' }] },
        { board_id: two, operations: [{ op: 'set_stage_agent', stage_id: 'todo', agent_id: '' }, { op: 'remove_agent', agent_id: 'reviewer' }, { op: 'set_agent', agent_id: 'main', name: 'Main' }] },
        { board_id: three, operations: [{ op: 'set_layout', positions: { todo: { x: 20, y: 20 } } }] },
      ],
    }) as { previewed: boolean; previewId: string; manifestSha256: string };
    expect(preview, JSON.stringify(preview)).toMatchObject({ previewed: true });
    const applied = await run('apply_workflow_batch', { preview_id: preview.previewId, expect_sha256: preview.manifestSha256 }) as { saved: boolean; verified: boolean };
    expect(applied).toMatchObject({ saved: true, verified: true });

    const hub = f.hubs.requireHub(f.hub.id);
    expect(hub.revision).toBe(revision + 1);
    const storedOne = hub.tasks.find(value => value.id === cardOne.id)!;
    const storedTwo = hub.tasks.find(value => value.id === cardTwo.id)!;
    // The stale specialist binding is gone in the committed image.
    expect(storedOne.sessionRoles).toBeUndefined();
    // The instruction update names the stage entry, and the current owner is the main conversation.
    expect(storedOne.instructionUpdate).toMatchObject({ instruction: 'Second instruction.', version: revision + 1 });
    const boardOne = hub.boards.find(value => value.id === one)!;
    expect(ownerConversationId(storedOne, boardOne.workflow)).toBe('main-one');
    expect(storedTwo.sessionRoles).toBeUndefined();
    // Authoring the main agent makes the document decide, so the legacy override is gone.
    expect(hub.boards.find(value => value.id === two)!.defaultPresetMode).toBeUndefined();
    // The unaffected board changed only its layout and produced no notice.
    expect(hub.tasks.find(value => value.id === cardThree.id)!.instructionUpdate).toBeUndefined();
  });


  it('drops a stranded held message at the same shared write boundary when a stage is removed', async () => {
    const { f, run, board } = await setup();
    const one = await board('Removal one', BOUND_FLOW);
    const card = await f.app.createTask({ projectId: f.project.id, boardId: one, title: 'Removal card', description: '' });
    await f.store.addSession(card.id, 'removal-main');
    const now = new Date().toISOString();
    await f.hubs.hub(f.hub.id).transact(draft => {
      const stored = draft.tasks.find(value => value.id === card.id)!;
      stored.heldMessages = [{ id: 'held-1', fromSessionId: 'removal-main', columnId: 'wait', body: 'Wait there.', at: now }];
    });
    const revision = f.hubs.requireHub(f.hub.id).revision;
    await run('remove_stage', { board_id: one, stage_id: 'wait', confirmed: true, expected_revision: revision });
    const after = f.hubs.requireHub(f.hub.id);
    const stored = after.tasks.find(value => value.id === card.id)!;
    expect(stored.heldMessages).toBeUndefined();
    expect(stored.history).toContainEqual(expect.objectContaining({ kind: 'held-message', action: 'discarded', columnId: 'wait' }));
    expect(after.revision).toBe(revision + 1);
  });

  it('shows the old complete image behind a storage barrier and the new one only after the single write', async () => {
    const { f, run, board } = await setup();
    const one = await board('Barrier one', plainFlow('First instruction.'));
    const card = await f.app.createTask({ projectId: f.project.id, boardId: one, title: 'Barrier card', description: '' });
    await f.store.addSession(card.id, 'barrier-main');
    const revision = f.hubs.requireHub(f.hub.id).revision;
    const preview = await run('preview_workflow_batch', {
      hub_id: f.hub.id, expected_revision: revision,
      boards: [{ board_id: one, operations: [{ op: 'set_stage_prompt', stage_id: 'todo', prompt: 'Second instruction.' }] }],
    }) as { previewId: string; manifestSha256: string };
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let entered: () => void = () => {};
    const enteredGate = new Promise<void>(resolve => { entered = resolve; });
    const originalSave = f.storage.saveHub.bind(f.storage);
    f.storage.saveHub = async state => { entered(); await gate; return originalSave(state); };
    const applying = run('apply_workflow_batch', { preview_id: preview.previewId, expect_sha256: preview.manifestSha256 });
    await enteredGate;
    // Before the single persistence write completes, the committed image is still old.
    const before = f.hubs.requireHub(f.hub.id);
    expect(before.revision).toBe(revision);
    expect(before.boards.find(value => value.id === one)!.workflowYaml).not.toContain('Second instruction.');
    expect(before.tasks.find(value => value.id === card.id)!.instructionUpdate).toBeUndefined();
    release();
    const applied = await applying as { saved: boolean };
    expect(applied.saved).toBe(true);
    const after = f.hubs.requireHub(f.hub.id);
    expect(after.revision).toBe(revision + 1);
    expect(after.boards.find(value => value.id === one)!.workflowYaml).toContain('Second instruction.');
    expect(after.tasks.find(value => value.id === card.id)!.instructionUpdate).toBeDefined();
  });

  it('saves no board and releases no notice when persistence fails', async () => {
    const { f, run, board } = await setup();
    const one = await board('Failure one', plainFlow('First instruction.'));
    const card = await f.app.createTask({ projectId: f.project.id, boardId: one, title: 'Failure card', description: '' });
    await f.store.addSession(card.id, 'failure-main');
    const revision = f.hubs.requireHub(f.hub.id).revision;
    const preview = await run('preview_workflow_batch', {
      hub_id: f.hub.id, expected_revision: revision,
      boards: [{ board_id: one, operations: [{ op: 'set_stage_prompt', stage_id: 'todo', prompt: 'Second instruction.' }] }],
    }) as { previewId: string; manifestSha256: string };
    f.storage.failSave = true;
    await expect(run('apply_workflow_batch', { preview_id: preview.previewId, expect_sha256: preview.manifestSha256 })).rejects.toBeTruthy();
    f.storage.failSave = false;
    const after = f.hubs.requireHub(f.hub.id);
    expect(after.revision).toBe(revision);
    expect(after.boards.find(value => value.id === one)!.workflowYaml).toContain('First instruction.');
    expect(after.tasks.find(value => value.id === card.id)!.instructionUpdate).toBeUndefined();
  });
});
