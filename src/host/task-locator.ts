import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { HubState, Project, Task } from '../shared/types.js';

import type { HubRepository, LocatedTask, LocatedTaskView, TaskSummary, WorktreeBinding } from './hub-repository.js';
import type { WorktreeStore } from './worktrees.js';

export interface LocatedProject { hubId: string; hub: HubState; project: Project }

/** Read-only task/project lookup across Hubs; no execution or mutation. */
export class TaskLocator {
  constructor(private readonly hubs: HubRepository) {}

  /** Detached copy for callers that retain or mutate the task; read-only lookups use viewByTask(). */
  byTask(taskId: string): LocatedTask | undefined { return this.hubs.findTask(taskId); }
  /** Detached copy for callers that retain or mutate the task; read-only lookups use viewBySession(). */
  bySession(sessionId: string): LocatedTask | undefined { return this.hubs.findTaskBySession(sessionId); }
  /** Read-only view of one task without cloning its Hub. */
  viewByTask(taskId: string): LocatedTaskView | undefined { return this.hubs.findTaskView(taskId); }
  /** Read-only view of one conversation's task without cloning its Hub. */
  viewBySession(sessionId: string): LocatedTaskView | undefined { return this.hubs.findTaskViewBySession(sessionId); }
  hasSession(sessionId: string): boolean { return this.hubs.hasTaskSession(sessionId); }
  /** Detached copies for callers that retain or mutate them; read-only callers use allViews(). */
  all(): LocatedTask[] { return this.hubs.allTasks(); }
  /** Read-only views of every task without cloning any Hub. */
  allViews(): LocatedTaskView[] { return this.hubs.allTaskViews(); }
  /** Read-only view of one Hub without cloning it. */
  viewHub(hubId: string): Readonly<HubState> | undefined { return this.hubs.viewHub(hubId); }
  /** Every Hub in list() order, without cloning. */
  viewHubs(): readonly Readonly<HubState>[] { return this.hubs.hubViews(); }
  /** Lightweight identity and conversation ids for the hot read paths. */
  summaries(): readonly TaskSummary[] { return this.hubs.taskSummaries(); }

  /** One project's stored Hub and project references; callers only read them. */
  project(projectId: string): LocatedProject | undefined {
    for (const hub of this.hubs.hubViews()) {
      const project = hub.projects.find(value => value.id === projectId);
      if (project) return { hubId: hub.id, hub, project };
    }
    return undefined;
  }
}

/** Adapts the repository to the worktree coordinator's task-scoped port. */
export class RepositoryWorktreeStore implements WorktreeStore {
  constructor(private readonly hubs: HubRepository) {}

  locate(taskId: string): { hubId: string; hub: Readonly<HubState>; task: Readonly<Task>; project: Readonly<Project> } {
    // Every consumer reads the task, project, and Hub; a write goes through transactTask.
    const located = this.hubs.requireTaskView(taskId);
    return { hubId: located.hubId, hub: located.hub, task: located.task, project: located.project };
  }

  transactTask<T>(taskId: string, change: (draft: HubState) => T | Promise<T>, beforeCommit?: () => void): Promise<T> {
    // Only the Hub identifier is needed: the transaction works on its own copy of the Hub.
    const located = this.hubs.requireTaskView(taskId);
    return this.hubs.transact(located.hubId, change, undefined, beforeCommit);
  }

  worktreeBindings(): readonly WorktreeBinding[] { return this.hubs.worktreeBindings(); }
  hasOperations(): boolean { return this.hubs.taskSummaries().some(summary => summary.hasOperation); }
  worktreeBasePath(): string | undefined {
    const value = this.hubs.settingsView().worktreeBasePath;
    if (value === undefined) return undefined;
    // The stored setting is a real path today; resolving it here keeps the
    // discard's parent walk correct for any other writer of the setting.
    try { return realpathSync.native(value); } catch { return path.resolve(value); }
  }
}
