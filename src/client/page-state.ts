import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import type { WorkflowView } from '../shared/types.js';
import { EMPTY_DRAWER_VIEW, type DrawerView, type ForkClaim } from './drawer-view.js';

export type DrawerSection = 'Conversations' | 'Info' | 'Git' | 'Notes' | 'Coordination plan' | 'Entry gates' | 'History';
/** The planning overview's compact index; absent reads as the default Held triage. */
export type CoordinationView = 'held' | 'issues' | 'all';
export interface InfoDraft { title: string; description: string }
/** The view state of one open task drawer; plugin-lifetime bookmarks, never task facts. */
export interface TaskPageState {
  section: DrawerSection;
  /** The conversation surface the Conversations section presents. */
  view: DrawerView;
  /** The fork this drawer claimed and is waiting for the host to attach. */
  claim: ForkClaim | null;
  /**
   * How many times the person's conversation choice changed: every explicit tab
   * selection, every navigation the drawer applied, and every drawer open advances
   * it. A delayed completion records the value it started under and applies only
   * while that value is still current, so it can neither override a newer choice
   * nor retarget a drawer opened after it began.
   */
  viewIntent: number;
  infoDraft?: InfoDraft;
  noteTagFilter?: string;
  /** The overview filter this drawer keeps across task switches and close/reopen. */
  coordinationView?: CoordinationView;
  /** The drawer panel's scroll offset on the plan overview, restored when the person returns. */
  coordinationScrollTop?: number;
  /** The overview row a navigation started from, restored once focus returns to the overview. */
  coordinationRowKey?: string;
}
/** Plugin-lifetime UI bookmarks only: never store native views, transports, or session references here. */
export interface BoardPageState {
  search: string;
  projectFilter: string;
  selectedTaskId: string | null;
  drawers: Record<string, TaskPageState>;
  /** The presentation in use; the board resets it to the active board's default. */
  view: WorkflowView;
  /** The team-state signature the user dismissed, per Hub; this page session only. */
  dismissedTeamBanner: Record<string, string>;
}

export function createBoardPageState(): BoardPageState {
  return { search: '', projectFilter: '', selectedTaskId: null, drawers: Object.create(null) as Record<string, TaskPageState>, view: 'board', dismissedTeamBanner: Object.create(null) as Record<string, string> };
}

export function createTaskPageState(): TaskPageState { return { section: 'Conversations', view: EMPTY_DRAWER_VIEW, claim: null, viewIntent: 0 }; }

/** Record that the drawer opened, so work started by a previous drawer no longer applies. */
export function noteDrawerOpen(page: TaskPageState): void { page.viewIntent += 1; }

/** Record one explicit conversation selection, or one navigation outcome the drawer applied. */
export function noteSelectionIntent(page: TaskPageState): void { page.viewIntent += 1; }

/** The selection intent a delayed completion must still observe when it finishes. */
export function selectionIntentOf(page: TaskPageState): number { return page.viewIntent; }

export function taskPageState(state: BoardPageState, taskId: string): TaskPageState {
  if (!Object.prototype.hasOwnProperty.call(state.drawers, taskId)) state.drawers[taskId] = createTaskPageState();
  return state.drawers[taskId]!;
}

/** Write through synchronously so a navigation unmount cannot race a deferred persistence effect. */
export function usePageField<T extends object, K extends keyof T>(source: T, key: K): [T[K], Dispatch<SetStateAction<T[K]>>] {
  const [, redraw] = useState(0);
  const setValue = useCallback((update: SetStateAction<T[K]>) => {
    const next = typeof update === 'function' ? (update as (previous: T[K]) => T[K])(source[key]) : update;
    if (Object.is(next, source[key])) return;
    source[key] = next;
    redraw(value => value + 1);
  }, [source, key]);
  return [source[key], setValue];
}
