import { describe, expect, it } from 'vitest';
import type { Board, HubState, HubTask, Workflow } from '../../src/shared/types.js';
import * as operations from '../../src/domain/hub-operations.js';
import { establishStageEntry } from '../../src/domain/scripted-state.js';
import {
  carriesInstructionUpdate,
  createInstructionUpdateContext,
  instructionUpdateText,
  parseInstructionUpdateSection,
  recordedInstructionUpdates,
} from '../../src/host/stage-instruction-update.js';
import { sampleHub, operationDeps } from './hub-helpers.js';

const NOW = '2026-01-01T00:00:00.000Z';
const deps = operationDeps();

function workflow(prompt: string | undefined): string {
  return [
    'name: Flow',
    'initial_column: backlog',
    'columns:',
    '  - id: backlog',
    '    label: Backlog',
    ...(prompt === undefined ? [] : ['    on_enter_prompt: ' + prompt]),
    '  - id: done',
    '    label: Done',
  ].join('\n');
}

function task(overrides: Partial<HubTask> = {}): HubTask {
  return {
    id: 'task', boardId: 'board', projectId: 'project', title: 'Card', description: '', columnId: 'backlog', position: 0,
    sessionIds: ['session'], closedSessionIds: [], effectiveCwd: '/repo/app', worktree: null, operation: null,
    stageEntry: { id: 'entry-1', columnId: 'backlog', stageIdentity: 'backlog', enteredAt: NOW },
    createdAt: NOW, updatedAt: NOW, ...overrides,
  } as HubTask;
}

function hubWith(card: HubTask, yaml = workflow('First instruction.')): HubState {
  const hub = sampleHub();
  operations.saveBoardWorkflow(hub, 'board', yaml, deps);
  hub.tasks = [card];
  return hub;
}

describe('instruction update committed with a workflow save', () => {
  it('records one pending version for a card still in a changed stage', () => {
    const hub = hubWith(task());
    hub.tasks[0]!.instructionUpdate = undefined;
    delete hub.tasks[0]!.instructionUpdate;
    hub.revision = 4;
    operations.saveBoardWorkflow(hub, 'board', workflow('Second instruction.'), deps);
    expect(hub.tasks[0]!.instructionUpdate).toEqual({
      entryId: 'entry-1', columnId: 'backlog', boardId: 'board', version: 5, instruction: 'Second instruction.',
    });
  });

  it('records a removal as null and leaves an unchanged text alone', () => {
    const hub = hubWith(task());
    delete hub.tasks[0]!.instructionUpdate;
    // Saving the same effective text produces no notice.
    operations.saveBoardWorkflow(hub, 'board', workflow('First instruction.'), deps);
    expect(hub.tasks[0]!.instructionUpdate).toBeUndefined();
    // Removing it is a change and is recorded explicitly.
    operations.saveBoardWorkflow(hub, 'board', workflow(undefined), deps);
    expect(hub.tasks[0]!.instructionUpdate).toMatchObject({ instruction: null });
  });

  it('replaces an older pending version and skips cards in unaffected stages', () => {
    const hub = hubWith(task());
    hub.revision = 1;
    operations.saveBoardWorkflow(hub, 'board', workflow('Second instruction.'), deps);
    expect(hub.tasks[0]!.instructionUpdate).toMatchObject({ version: 2, instruction: 'Second instruction.' });
    hub.revision = 2;
    operations.saveBoardWorkflow(hub, 'board', workflow('Third instruction.'), deps);
    expect(hub.tasks[0]!.instructionUpdate).toMatchObject({ version: 3, instruction: 'Third instruction.' });
    // A card in another stage is not eligible for this stage's notice.
    const elsewhere = task({ id: 'other', columnId: 'done', stageEntry: { id: 'entry-2', columnId: 'done', stageIdentity: 'done', enteredAt: NOW } });
    const otherHub = sampleHub();
    otherHub.tasks = [elsewhere];
    const before = workflow('First instruction.');
    operations.saveBoardWorkflow(otherHub, 'board', before, deps);
    delete otherHub.tasks[0]!.instructionUpdate;
    operations.saveBoardWorkflow(otherHub, 'board', workflow('Changed.'), deps);
    expect(otherHub.tasks[0]!.instructionUpdate).toBeUndefined();
  });

  it('drops a pending update when the card enters a new stage entry', () => {
    const hub = hubWith(task());
    operations.saveBoardWorkflow(hub, 'board', workflow('Changed.'), deps);
    expect(hub.tasks[0]!.instructionUpdate).toBeDefined();
    const board = hub.boards[0] as Board;
    const column = board.workflow.columns.find((value: { id: string }) => value.id === 'done')!;
    establishStageEntry(hub.tasks[0]!, column, 'done', NOW, () => 'entry-2');
    expect(hub.tasks[0]!.instructionUpdate).toBeUndefined();
  });
});

describe('admission-only notice rendering', () => {
  const board: Board = {
    id: 'board', name: 'Board', workflowYaml: '',
    workflow: { name: 'Flow', initialColumnId: 'backlog', columns: [{ id: 'backlog', name: 'Backlog' }, { id: 'done', name: 'Done' }], groups: [] } as Workflow,
    createdAt: NOW, updatedAt: NOW,
  };
  const pendingTask = (overrides: Partial<HubTask> = {}): HubTask => task({
    instructionUpdate: { entryId: 'entry-1', columnId: 'backlog', boardId: 'board', version: 7, instruction: 'Deliver the thing.' },
    ...overrides,
  });
  function providerWith(card: HubTask) {
    return createInstructionUpdateContext({
      locator: { bySession: (id: string) => id === 'session' ? { hubId: 'hub', hub: { name: 'Hub' }, board, project: {} as never, task: card } as never : undefined },
    });
  }

  it('renders the labeled notice only during request admission', () => {
    const render = providerWith(pendingTask());
    const text = render({ agent: { id: 'session' } });
    expect(text).toContain('Kanban notice: the stage instruction changed.');
    expect(text).toContain('Stage: Backlog (backlog).');
    expect(text).toContain('supersedes the earlier instruction');
    expect(text).toContain('Deliver the thing.');
    // Assembly and any catalog read contribute nothing, so nothing is appended by them.
    expect(render({ agent: { id: 'session' }, toolSet: {} })).toBe('');
  });

  it('renders nothing for a side conversation, a stale entry, or no pending update', () => {
    const side = providerWith(pendingTask({ sessionIds: ['main', 'session'] }));
    expect(side({ agent: { id: 'session' } })).toBe('');
    const stale = providerWith(pendingTask({ stageEntry: { id: 'entry-2', columnId: 'backlog', stageIdentity: 'backlog', enteredAt: NOW } }));
    expect(stale({ agent: { id: 'session' } })).toBe('');
    const clear = providerWith(pendingTask({ instructionUpdate: undefined }));
    expect(clear({ agent: { id: 'session' } })).toBe('');
  });

  it('publishes once per admitted request, retries with the same signal, and replaces on a newer version', () => {
    const card = pendingTask();
    const render = providerWith(card);
    const first = new AbortController();
    const shown = render({ agent: { id: 'session' }, signal: first.signal });
    expect(shown).toContain('version 7');
    // A retry of the same admission sees the same text, so the model still gets it.
    expect(render({ agent: { id: 'session' }, signal: first.signal })).toBe(shown);
    // A later request in the same process contributes nothing; unrelated context refresh
    // cannot republish the notice.
    expect(render({ agent: { id: 'session' }, signal: new AbortController().signal })).toBe('');
    // Once the pending version is durably acknowledged the section is gone entirely.
    card.instructionUpdate = undefined;
    expect(render({ agent: { id: 'session' }, signal: new AbortController().signal })).toBe('');
    // A newer commit renders the newer text in the request that admits it.
    card.instructionUpdate = { entryId: 'entry-1', columnId: 'backlog', boardId: 'board', version: 8, instruction: 'Deliver the other thing.' };
    const next = render({ agent: { id: 'session' }, signal: new AbortController().signal });
    expect(next).toContain('version 8');
    expect(next).toContain('Deliver the other thing.');
  });

  it('renders for an already-admitted request in a paused or moved card without lifting anything', () => {
    const paused = pendingTask({ autoMode: { enabled: true, pause: { reason: 'turn-blocked', at: NOW } } });
    const before = structuredClone(paused);
    const render = providerWith(paused);
    expect(render({ agent: { id: 'session' }, signal: new AbortController().signal })).toContain('Deliver the thing.');
    // The provider is read-only: an eligible notice never clears the pause or moves a card.
    expect(paused).toEqual(before);
    const moved = pendingTask({ columnId: 'done', stageEntry: { id: 'entry-2', columnId: 'done', stageIdentity: 'done', enteredAt: NOW } });
    expect(providerWith(moved)({ agent: { id: 'session' }, signal: new AbortController().signal })).toBe('');
  });

  it('forgets an aborted attempt so the next request renders the same version again', () => {
    const card = pendingTask();
    const render = providerWith(card);
    const aborted = new AbortController();
    expect(render({ agent: { id: 'session' }, signal: aborted.signal })).toContain('version 7');
    aborted.abort();
    expect(render({ agent: { id: 'session' }, signal: new AbortController().signal })).toContain('version 7');
  });

  it('states a removal explicitly', () => {
    const text = instructionUpdateText({ entryId: 'entry-1', columnId: 'backlog', boardId: 'board', version: 9, instruction: null }, 'Backlog');
    expect(text).toContain('was removed and no longer applies');
    expect(parseInstructionUpdateSection(text)).toEqual({ entryId: 'entry-1', version: 9 });
  });
});

describe('durable proof of one delivered version', () => {
  const section = (text: string) => ({
    type: 'user/message',
    data: { role: 'user', content: [{ type: 'text', text }], source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'kanban:stage-instruction-update', text }] } },
  });

  it('recognizes and parses the section a committed notice records', () => {
    const text = instructionUpdateText({ entryId: 'entry-1', columnId: 'backlog', boardId: 'board', version: 3, instruction: 'Do it.' }, 'Backlog');
    const event = section(text);
    expect(carriesInstructionUpdate(event)).toBe(true);
    expect(recordedInstructionUpdates([event])).toEqual([{ entryId: 'entry-1', version: 3 }]);
    expect(carriesInstructionUpdate({ type: 'user/message', data: { source: { kind: 'runtime-context', form: 'snapshot', sections: [] } } })).toBe(false);
    expect(recordedInstructionUpdates([{ type: 'user/message', data: { source: { kind: 'user' } } }])).toEqual([]);
  });
});
