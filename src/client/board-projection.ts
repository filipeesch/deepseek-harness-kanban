import type { Board, BoardSettings, BoardState, HubState, KanbanSnapshot } from '../shared/types.js';
import { effectiveBoardPreset } from '../domain/board-preset.js';
import { boardCoordinationView } from '../domain/coordination-view.js';

export function boardView(hub: HubState, board: Board, settings: KanbanSnapshot['state']['settings']): BoardState {
  const tasks = hub.tasks.filter(task => task.boardId === board.id);
  const taskIds = new Set(tasks.map(task => task.id));
  const viewSettings: BoardSettings = settings.worktreeBasePath ? { worktreeBasePath: settings.worktreeBasePath } : {};
  const preset = effectiveBoardPreset(board).preset;
  // The coordination projection is read here, once, so every drawer section and card
  // marker of this board reads the same bounded facts.
  return { boardId: board.id, ...(preset === undefined ? {} : { effectiveDefaultPreset: preset }), ...(board.localStageIdentities === undefined ? {} : { localStageIdentities: board.localStageIdentities }), schemaVersion: 2, revision: hub.revision, workflowYaml: board.workflowYaml, workflow: board.workflow, projects: hub.projects, tasks, notes: hub.notes.filter(note => taskIds.has(note.taskId)), coordination: boardCoordinationView(hub, board), settings: viewSettings };
}

/** One Hub without a single active board: every card, with no board-scoped coordination read. */
export function hubProjectView(hub: HubState): BoardState {
  return { schemaVersion: 2, revision: hub.revision, workflowYaml: '', workflow: { name: 'Workflow', initialColumnId: '', columns: [], groups: [] }, projects: hub.projects, tasks: hub.tasks, notes: hub.notes, settings: {} };
}
