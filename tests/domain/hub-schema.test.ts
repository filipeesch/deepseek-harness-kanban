import { describe, expect, it } from 'vitest';
import { HubStateSchema, StoredHubStateSchema } from '../../src/domain/hub-schema.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { sampleHub } from './hub-helpers.js';

const now = '2026-01-01T00:00:00.000Z';
function task(overrides: Partial<HubTask> = {}): HubTask {
  return { id: 'task', boardId: 'board', projectId: 'project', title: 'Task', description: '', columnId: 'backlog', position: 0, sessionIds: ['session'], closedSessionIds: [], effectiveCwd: '/repo/app', worktree: null, operation: null, createdAt: now, updatedAt: now, ...overrides };
}
function hubWith(...tasks: HubTask[]): HubState { const hub = sampleHub(); hub.tasks = tasks; return hub; }

describe('HubState schema', () => {
  it('opens old stored and migrated Hub projections with authored stage descriptions', () => {
    const hub = hubWith();
    const board = hub.boards[0]!;
    const yaml = '# preserved\nname: Flow\ninitial_column: backlog\ncolumns:\n  - id: backlog\n    label: Backlog\n    description: Legacy details\n';
    board.workflowYaml = yaml;
    board.workflow.name = 'Flow';
    const stored = StoredHubStateSchema.parse(hub);
    expect(stored.boards[0]!.workflow.columns[0]!.description).toBe('Legacy details');
    const opened = HubStateSchema.parse(stored);
    expect(opened.boards[0]!.workflowYaml).toBe(yaml);
    expect(opened.boards[0]!.workflow.columns[0]!.description).toBe('Legacy details');
    expect(HubStateSchema.parse(hub).boards[0]!.workflow.columns[0]!.description).toBe('Legacy details');
    expect(board.workflow.columns[0]!.description).toBeUndefined();
    opened.boards[0]!.workflow.columns[0]!.description = 'Tampered';
    expect(HubStateSchema.safeParse(opened).success).toBe(false);
  });

  it('loads a held entry written before the milestone marker existed and accepts the marker', () => {
    const entry = { entryId: 'entry', columnId: 'backlog', hold: { planId: 'plan', planRevision: 1, planState: 'active' as const, missing: [], reason: 'waiting-for-slot' as const, at: now }, mode: 'resume' as const, since: now };
    const old = HubStateSchema.parse(hubWith(task({ heldEntry: entry })));
    expect(old.tasks[0]!.heldEntry?.cause).toBeUndefined();
    const marked = HubStateSchema.parse(hubWith(task({ heldEntry: { ...entry, cause: 'milestone' } })));
    expect(marked.tasks[0]!.heldEntry?.cause).toBe('milestone');
    // Only the one cause the plan writes is accepted: the stored shape stays closed.
    expect(HubStateSchema.safeParse(hubWith(task({ heldEntry: { ...entry, cause: 'anything' as never } }))).success).toBe(false);
  });

  it('accepts a valid Hub with a board, project, and task', () => {
    expect(HubStateSchema.safeParse(hubWith(task())).success).toBe(true);
  });

  it('accepts a task flow record and rejects a pause entry without its reason', () => {
    const accepted = task({ history: [{ kind: 'created', at: now, columnId: 'backlog' }] });
    expect(HubStateSchema.safeParse(hubWith(accepted)).success).toBe(true);
    const rejected = task({ history: [{ kind: 'auto-mode', at: now, action: 'paused' }] });
    expect(HubStateSchema.safeParse(hubWith(rejected)).success).toBe(false);
  });

  it('rejects a duplicate board name within the Hub', () => {
    const hub = hubWith(); hub.boards.push({ ...hub.boards[0]!, id: 'board-2', name: ' board ' });
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
  });

  it('accepts a stored board whose YAML and workflow agree on the default model and rejects one where they disagree', () => {
    const hub = hubWith();
    const board = hub.boards[0]!;
    board.workflowYaml = 'name: Flow\ninitial_column: backlog\ncolumns:\n  - id: backlog\n    label: Backlog\nmodel:\n  provider: anthropic\n  model: claude\n';
    board.workflow = { ...board.workflow, model: { provider: 'anthropic', model: 'claude' } };
    expect(HubStateSchema.safeParse(hub).success).toBe(true);
    board.workflow = { ...board.workflow, model: { provider: 'openai', model: 'gpt' } };
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
    delete board.workflow.model;
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
  });

  it('accepts a board project scope of known keys and rejects an unknown or repeated one', () => {
    const hub = hubWith();
    hub.projects.push({ id: 'other', name: 'Other', projectKey: 'other', projectPath: '/repo/other' });
    hub.boards[0]!.allowedProjectKeys = ['project', 'other'];
    expect(HubStateSchema.safeParse(hub).success).toBe(true);
    hub.boards[0]!.allowedProjectKeys = ['project', 'project'];
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
    hub.boards[0]!.allowedProjectKeys = ['missing'];
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
    hub.boards[0]!.allowedProjectKeys = [];
    expect(HubStateSchema.safeParse(hub).success).toBe(true);
  });

  it('accepts a published placeholder without a path and rejects an inconsistent one', () => {
    const placeholder = hubWith();
    placeholder.projects.push({ id: 'ops', name: 'ops', projectKey: 'ops', origin: 'published' });
    placeholder.boards[0]!.allowedProjectKeys = ['ops'];
    expect(HubStateSchema.safeParse(placeholder).success).toBe(true);
    const withPath = hubWith();
    withPath.projects.push({ id: 'ops', name: 'ops', projectKey: 'ops', origin: 'published', projectPath: '/repo/ops' } as unknown as HubState['projects'][number]);
    expect(HubStateSchema.safeParse(withPath).success).toBe(false);
    const withoutPath = hubWith();
    withoutPath.projects[0] = { ...withoutPath.projects[0]!, projectPath: undefined } as unknown as HubState['projects'][number];
    expect(HubStateSchema.safeParse(withoutPath).success).toBe(false);
  });

  it('rejects a project without a key or with a key another project uses', () => {
    const keyless = hubWith();
    keyless.projects[0] = { id: 'project', name: 'Project', projectPath: '/repo/app' } as unknown as HubState['projects'][number];
    expect(HubStateSchema.safeParse(keyless).success).toBe(false);
    const duplicate = hubWith();
    duplicate.projects.push({ id: 'other', name: 'Other', projectKey: 'project', projectPath: '/repo/other' });
    expect(HubStateSchema.safeParse(duplicate).success).toBe(false);
  });

  it('accepts a scope naming a linked project by its published key and rejects its local key', () => {
    const hub = hubWith();
    hub.projects[0] = { ...hub.projects[0]!, publishedKey: 'team-app' } as HubState['projects'][number];
    hub.boards[0]!.allowedProjectKeys = ['team-app'];
    expect(HubStateSchema.safeParse(hub).success).toBe(true);
    // The local key is not an identity a board names, because the project answers the team's.
    hub.boards[0]!.allowedProjectKeys = ['project'];
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
  });

  it('rejects two projects that answer the same published identity', () => {
    const hub = hubWith();
    hub.projects[0] = { ...hub.projects[0]!, publishedKey: 'team-app' } as HubState['projects'][number];
    hub.projects.push({ id: 'other', name: 'Other', projectKey: 'other', publishedKey: 'team-app', projectPath: '/repo/other' });
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
    // A placeholder owns the identity it was received under, so a second project cannot claim it.
    const claimed = hubWith();
    claimed.projects.push({ id: 'ops', name: 'ops', projectKey: 'ops', origin: 'published' });
    claimed.projects[0] = { ...claimed.projects[0]!, publishedKey: 'ops' } as HubState['projects'][number];
    expect(HubStateSchema.safeParse(claimed).success).toBe(false);
  });

  it('accepts a placeholder whose mechanical local key carries the received identity', () => {
    const hub = hubWith();
    hub.projects.push({ id: 'received', name: 'Api', projectKey: 'api-2', publishedKey: 'api', origin: 'published' });
    hub.boards[0]!.allowedProjectKeys = ['api'];
    expect(HubStateSchema.safeParse(hub).success).toBe(true);
    // Two projects cannot answer the same received identity.
    hub.projects[0] = { ...hub.projects[0]!, publishedKey: 'api' } as HubState['projects'][number];
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
  });

  it('rejects an ignore on a registered project', () => {
    const registered = hubWith();
    registered.projects[0] = { ...registered.projects[0]!, dismissed: true } as unknown as HubState['projects'][number];
    expect(HubStateSchema.safeParse(registered).success).toBe(false);
  });

  it('reads a stored record whose project predates project keys, but not as an opened Hub', () => {
    const stored = hubWith();
    stored.projects[0] = { id: 'project', name: 'Project', projectPath: '/repo/app', gitRootPath: '/repo' } as unknown as HubState['projects'][number];
    // The storage domain validates every record before the repository can backfill it.
    expect(StoredHubStateSchema.safeParse(stored).success).toBe(true);
    expect(HubStateSchema.safeParse(stored).success).toBe(false);
  });

  it('refuses workspace or relocation metadata on a placeholder, and a task that names one', () => {
    const withWorkspace = hubWith();
    withWorkspace.projects.push({ id: 'ops', name: 'ops', projectKey: 'ops', origin: 'published', workspaceId: 'workspace' } as unknown as HubState['projects'][number]);
    expect(StoredHubStateSchema.safeParse(withWorkspace).success).toBe(false);
    const taskOnPlaceholder = hubWith(task({ projectId: 'ops' }));
    taskOnPlaceholder.projects.push({ id: 'ops', name: 'ops', projectKey: 'ops', origin: 'published' });
    expect(HubStateSchema.safeParse(taskOnPlaceholder).success).toBe(false);
  });

  it('rejects a task whose board does not exist', () => {
    const hub = hubWith(task({ boardId: 'missing' }));
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
  });

  it('rejects a task column that belongs to another board', () => {
    const hub = hubWith(task({ columnId: 'done' }));
    hub.boards.push({ ...hub.boards[0]!, id: 'board-2', name: 'Other', workflow: { name: 'Other', initialColumnId: 'done', columns: [{ id: 'done', name: 'Done' }], groups: [] }, workflowYaml: 'name: Other\ninitial_column: done\ncolumns:\n  - id: done\n    label: Done\n' });
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
  });

  it('rejects a note whose task does not exist', () => {
    const hub = hubWith(); hub.notes.push({ id: 'note', taskId: 'missing', content: 'note', createdAt: now, updatedAt: now });
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
  });

  it('rejects the same native session on two tasks', () => {
    expect(HubStateSchema.safeParse(hubWith(task(), task({ id: 'task-2' }))).success).toBe(false);
  });

  it('rejects a pending transition into another board workflow', () => {
    const hub = hubWith(task({ pendingTransition: { id: 'p', fromColumnId: 'backlog', columnId: 'done', mode: 'move', status: 'waiting' } }));
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
  });

  it('rejects workflow YAML that does not match the normalized workflow', () => {
    const hub = hubWith(); hub.boards[0]!.workflow.name = 'Tampered';
    expect(HubStateSchema.safeParse(hub).success).toBe(false);
  });

  it('accepts a stage identity and rejects one two stages share', () => {
    const keyed = (first: string | undefined, second: string | undefined): HubState => {
      const hub = hubWith();
      const board = hub.boards[0]!;
      board.workflow = {
        name: 'Keyed',
        initialColumnId: 'one',
        columns: [
          { id: 'one', name: 'One', ...(first === undefined ? {} : { key: first }) },
          { id: 'two', name: 'Two', ...(second === undefined ? {} : { key: second }) },
        ],
        groups: [],
      };
      board.workflowYaml = 'name: Keyed' + String.fromCharCode(10) + 'columns:' + String.fromCharCode(10)
        + '  - id: one' + String.fromCharCode(10)
        + (first === undefined ? '' : '    key: ' + first + String.fromCharCode(10))
        + '    label: One' + String.fromCharCode(10)
        + '  - id: two' + String.fromCharCode(10)
        + (second === undefined ? '' : '    key: ' + second + String.fromCharCode(10))
        + '    label: Two' + String.fromCharCode(10);
      return hub;
    };
    expect(HubStateSchema.safeParse(keyed('stage-1', 'stage-2')).success).toBe(true);
    expect(HubStateSchema.safeParse(keyed(undefined, undefined)).success).toBe(true);
    expect(HubStateSchema.safeParse(keyed('stage-1', 'stage-1')).success).toBe(false);
  });

  it('rejects unknown top-level fields', () => {
    expect(HubStateSchema.safeParse({ ...hubWith(task()), extra: true }).success).toBe(false);
  });

  it('accepts auto mode with and without a pause', () => {
    expect(HubStateSchema.safeParse(hubWith(task({ autoMode: { enabled: true } }))).success).toBe(true);
    expect(HubStateSchema.safeParse(hubWith(task({ autoMode: { enabled: true, pause: { reason: 'turn-error', at: now } } }))).success).toBe(true);
    expect(HubStateSchema.safeParse(hubWith(task({ autoMode: { enabled: false } }))).success).toBe(true);
  });

  it('rejects an unknown auto-mode pause reason and extra auto-mode fields', () => {
    const unknownReason = task({ autoMode: { enabled: true, pause: { reason: 'turn-unknown' as never, at: now } } });
    expect(HubStateSchema.safeParse(hubWith(unknownReason)).success).toBe(false);
    const extra = task({ autoMode: { enabled: true, extra: true } as never });
    expect(HubStateSchema.safeParse(hubWith(extra)).success).toBe(false);
    const extraPause = task({ autoMode: { enabled: true, pause: { reason: 'advance-failed', at: now, code: 'X' } } as never });
    expect(HubStateSchema.safeParse(hubWith(extraPause)).success).toBe(false);
  });

  it('treats a pending transition without an origin as user-confirmed', () => {
    const user = task({ pendingTransition: { id: 'p', fromColumnId: 'backlog', columnId: 'backlog', mode: 'move', status: 'waiting' } });
    const parsed = HubStateSchema.safeParse(hubWith(user));
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.tasks[0]!.pendingTransition?.origin).toBeUndefined();
  });

  it('accepts an automatic pending transition and rejects a user origin', () => {
    const auto = task({ pendingTransition: { id: 'p', fromColumnId: 'backlog', columnId: 'backlog', mode: 'move', status: 'waiting', origin: 'auto' } });
    const parsed = HubStateSchema.safeParse(hubWith(auto));
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.tasks[0]!.pendingTransition?.origin).toBe('auto');
    expect(HubStateSchema.safeParse(hubWith(task({ pendingTransition: { id: 'p', fromColumnId: 'backlog', columnId: 'backlog', mode: 'move', status: 'waiting', origin: 'user' as never } }))).success).toBe(false);
  });

  it('requires a reason on an agent-declared pending transition', () => {
    const declared = task({ pendingTransition: { id: 'p', fromColumnId: 'backlog', columnId: 'backlog', mode: 'run', status: 'waiting', origin: 'agent', reason: 'Ready for review.' } });
    const parsed = HubStateSchema.safeParse(hubWith(declared));
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.tasks[0]!.pendingTransition).toMatchObject({ origin: 'agent', reason: 'Ready for review.' });
    const missing = task({ pendingTransition: { id: 'p', fromColumnId: 'backlog', columnId: 'backlog', mode: 'run', status: 'waiting', origin: 'agent' } });
    expect(HubStateSchema.safeParse(hubWith(missing)).success).toBe(false);
  });
});
describe('HubState schedule schema', () => {
  const schedule = {
    id: 'schedule', title: 'Morning', prompt: 'Summarize', cron: '0 9 * * *', timeZone: 'Europe/Lisbon', projectId: 'project',
    newConversation: true, archiveWhenIdle: true, enabled: true,
    createdAt: now, updatedAt: now,
  };
  it('accepts a Hub with schedules and one stored before schedules existed', () => {
    expect(HubStateSchema.safeParse({ ...hubWith(), schedules: [schedule] }).success).toBe(true);
    const legacy = hubWith();
    expect(HubStateSchema.safeParse(legacy).success).toBe(true);
    expect('schedules' in legacy).toBe(false);
  });
  it('rejects a schedule project outside the Hub', () => {
    expect(HubStateSchema.safeParse({ ...hubWith(), schedules: [{ ...schedule, projectId: 'other' }] }).success).toBe(false);
  });
  it('rejects an invalid cron expression', () => {
    expect(HubStateSchema.safeParse({ ...hubWith(), schedules: [{ ...schedule, cron: '61 * * * *' }] }).success).toBe(false);
  });
  it('rejects an unknown time zone', () => {
    expect(HubStateSchema.safeParse({ ...hubWith(), schedules: [{ ...schedule, timeZone: 'Mars/Olympus' }] }).success).toBe(false);
  });
  it('rejects archiving a continuous conversation', () => {
    expect(HubStateSchema.safeParse({ ...hubWith(), schedules: [{ ...schedule, newConversation: false, archiveWhenIdle: true }] }).success).toBe(false);
    expect(HubStateSchema.safeParse({ ...hubWith(), schedules: [{ ...schedule, newConversation: false, archiveWhenIdle: false }] }).success).toBe(true);
  });
  it('rejects duplicate schedule identities', () => {
    expect(HubStateSchema.safeParse({ ...hubWith(), schedules: [schedule, { ...schedule }] }).success).toBe(false);
  });
});
