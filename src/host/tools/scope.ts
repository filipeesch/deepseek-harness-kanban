import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { Board, HubState } from '../../shared/types.js';
import { KanbanError, invariant } from '../../shared/errors.js';
import { ownedSessionIds } from '../../domain/session-lineage.js';
import type { KanbanApp } from '../app.js';
import type { LocatedTask, LocatedTaskView } from '../hub-repository.js';

export interface ToolArgs { board_id?: string; hub_id?: string; task_id?: string }

/**
 * The task lookup a scope-resolving tool needs. Naming it lets a tool module
 * depend on the lookup and the one operation it uses instead of the whole app.
 */
export interface TaskScopeSource {
  readonly locator: {
    /** Detached copy for write tools that keep the resolved value across an admission await. */
    bySession(sessionId: string): LocatedTask | undefined;
    /** Copy-free read-only lookup for hot read paths. */
    viewBySession(sessionId: string): LocatedTaskView | undefined;
  };
  readonly hubs: {
    /** Detached copy for write tools that keep the resolved value across an admission await. */
    findTask(taskId: string): LocatedTask | undefined;
    /** Copy-free read-only lookup for hot read paths. */
    findTaskView(taskId: string): LocatedTaskView | undefined;
  };
}

/** Read-only task lookup for tool paths that only read the card, without cloning its Hub. */
export function taskContextView(source:TaskScopeSource,exec:ToolRunContext):LocatedTaskView|undefined{return exec.agent?source.locator.viewBySession(exec.agent.id):undefined;}

/**
 * Copy-based scope helpers stay for the write tools (deletion, transition, pause):
 * they report the card resolved before admission after awaiting it, so they keep
 * the detached-copy contract. Tool calls are not on the measured per-step hot path;
 * read-only hot paths use taskContextView and the repository views.
 */
export function taskContext(source:TaskScopeSource,exec:ToolRunContext):LocatedTask|undefined{return exec.agent?source.locator.bySession(exec.agent.id):undefined;}

export function requireTask(source:TaskScopeSource,args:ToolArgs,exec:ToolRunContext):LocatedTask{
 if(args.task_id){const located=source.hubs.findTask(args.task_id);invariant(located,'TASK_NOT_FOUND','Task does not exist.');return located;}
 const located=exec.agent?source.locator.bySession(exec.agent.id):undefined;invariant(located,'MISSING_TASK_CONTEXT','Specify task_id or use a conversation belonging to a task.');return located;
}

/**
 * The card a read-only tool resolves, without copying its Hub. The result is the stored
 * state and MUST NOT be written or kept across an await that precedes a decision on it.
 */
export function requireTaskView(source:TaskScopeSource,args:ToolArgs,exec:ToolRunContext):LocatedTaskView{
 if(args.task_id){const located=source.hubs.findTaskView(args.task_id);invariant(located,'TASK_NOT_FOUND','Task does not exist.');return located;}
 const located=exec.agent?source.locator.viewBySession(exec.agent.id):undefined;invariant(located,'MISSING_TASK_CONTEXT','Specify task_id or use a conversation belonging to a task.');return located;
}

/**
 * The card a write acts on: the one named, or the card of the calling
 * conversation when the identifier is omitted inside a task conversation. That
 * omission is the only documented fallback, so an explicitly empty or
 * whitespace-only identifier is a mistake rather than a second spelling of it:
 * reading it as an omission would redirect the write to the caller's own card.
 */
export function requireTaskTarget(source:TaskScopeSource,args:ToolArgs,exec:ToolRunContext):LocatedTask{
 const named=args.task_id;
 if(named===undefined)return requireTask(source,{},exec);
 invariant(named.trim().length>0,'INVALID_INPUT','A task ID cannot be blank. Pass a card identifier, or omit task_id to act on the card of the calling conversation.');
 const located=source.hubs.findTask(named);
 invariant(located,'TASK_NOT_FOUND','Task does not exist.');
 return located;
}

/**
 * The card a mutation reaches only by name, so an edit or a deletion can never
 * resolve to an implicit target, not even the card that owns the calling
 * conversation. The identifier is required by the declaration; this refuses a
 * call that bypassed the argument validator, and one that passes it blank.
 */
export function requireNamedTask(source:TaskScopeSource,args:ToolArgs,action:'change'|'delete'='change'):LocatedTask{
 const named=args.task_id;
 invariant(named!==undefined,'TASK_TARGET_REQUIRED','Pass task_id with the card to '+action+', including when it is the card of the calling conversation; discover it with get_card or list_cards.');
 invariant(named.trim().length>0,'INVALID_INPUT','A task ID cannot be blank. Pass the identifier of the card you intend to '+action+'.');
 const located=source.hubs.findTask(named);
 invariant(located,'TASK_NOT_FOUND','Task does not exist.');
 return located;
}

/**
 * The task that owns the calling conversation. A tool that changes where a task
 * goes uses this instead of `requireTask`: the model can only route the task it
 * is working on, never another card of the Hub.
 */
export function requireOwnTask(source:TaskScopeSource,exec:ToolRunContext):LocatedTask{
 const located=taskContext(source,exec);
 invariant(located,'MISSING_TASK_CONTEXT','This tool acts on the task that owns the calling conversation. Use it from that task conversation.');
 return located;
}

export function resolveHub(app:KanbanApp,args:ToolArgs,exec:ToolRunContext):{hubId:string;hub:HubState}{
 if(args.hub_id){const hub=app.hubs.requireHub(args.hub_id);return {hubId:hub.id,hub};}
 const located=taskContext(app,exec);if(located)return {hubId:located.hubId,hub:located.hub};
 const hubId=app.hubs.resolveHubId();return {hubId,hub:app.hubs.requireHub(hubId)};
}

export function resolveBoard(app:KanbanApp,args:ToolArgs,exec:ToolRunContext):{hubId:string;hub:HubState;board:Board}{
 const located=taskContext(app,exec);
 const boardId=args.board_id??located?.board.id;
 invariant(boardId,'BOARD_CONTEXT_REQUIRED','Discover a board with list_hubs and list_boards, then pass board_id.');
 if(args.hub_id){const hub=app.hubs.requireHub(args.hub_id);const board=hub.boards.find(value=>value.id===boardId);invariant(board,'BOARD_NOT_FOUND','Board does not exist in the selected Hub.');return {hubId:hub.id,hub,board};}
 const found=app.hubs.findBoard(boardId);
 invariant(found,'BOARD_NOT_FOUND','Board does not exist.',);
 return found;
}

export function boardSummary(board:Board,hub:HubState){
 const keys=board.allowedProjectKeys;
 return {
  id:board.id,hubId:hub.id,name:board.name,
  acceptsNewTasks:keys===undefined||keys.length>0,
  projectScope:keys===undefined?{mode:'all' as const}:{mode:'restricted' as const,projectKeys:[...keys]},
  columns:board.workflow.columns.map(column=>({id:column.id,name:column.name,count:hub.tasks.filter(task=>task.boardId===board.id&&task.columnId===column.id).length})),
 };
}

/**
 * Board administration writes are an ordinary-chat capability. A session owned by
 * a task, including a subagent descendant, is rejected before any board state is
 * read or changed; a lineage read failure fails closed.
 */
export async function assertBoardWriteAllowed(app:KanbanApp,exec:ToolRunContext):Promise<void>{
 const sessionId=exec.agent?.id;
 invariant(sessionId,'MISSING_SESSION','Board administration requires an owning native conversation.');
 if(app.locator.hasSession(sessionId))throw new KanbanError('BOARD_ADMIN_REQUIRES_ORDINARY_CHAT','Board changes are available only in an ordinary DSH chat, not in a task conversation.');
 const roots=app.locator.summaries().flatMap(summary=>summary.sessionIds);
 if(roots.length===0)return;
 let lineage;
 try{lineage=(await app.sessions.topology()).lineage;}
 catch(error){throw new KanbanError('BOARD_ADMIN_REQUIRES_ORDINARY_CHAT','Board changes require an ordinary DSH chat, and this conversation could not be verified as one.',{cause:error instanceof Error?error.message:String(error)});}
 if(ownedSessionIds(roots,lineage).has(sessionId))throw new KanbanError('BOARD_ADMIN_REQUIRES_ORDINARY_CHAT','Board changes are available only in an ordinary DSH chat, not in a task-owned conversation.');
}
/** One Hub a scoped tool acts in, already resolved and validated. */
export interface HubScope { hubId: string; hub: HubState }

/** One explicitly named Hub, required to exist. */
export function hubScope(app:KanbanApp,hubId:string):HubScope{
 const hub=app.hubs.requireHub(hubId);
 return {hubId:hub.id,hub};
}