import { randomUUID } from 'node:crypto';
import { assertAttachmentRemoval, requireTaskAttachment, taskAttachments } from '../domain/task-attachment.js';
import { QuestionAttachments, TaskAttachments, type ReadTaskAttachment } from './task-attachments/service.js';
import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { canTransition, hasOnwardRoute, transitionAccess } from '../domain/transitions.js';
import { resolveTaskConversationModel } from '../domain/model-preference.js';
import type { SessionModelPort } from './session-model.js';
import type { SessionPresetPort } from './session-preset.js';
import type { ForkClaimPort } from './fork-claim.js';
import { conversationStageActivity, persistedStageActivity } from '../shared/stage-activity.js';
import { openSessionIds } from '../shared/conversations.js';
import { aggregateTaskActivity, UNAVAILABLE_TASK_ACTIVITY, type TaskActivity, type TaskActivityOptions, type TaskActivityScope } from '../domain/task-activity.js';
import { entryInstruction, nextEnteredAt } from '../domain/stage-entry.js';
import { blockedMembersToMark, commitCoordinationRelease, demoteMilestoneReturn, markBlockedMember, resumeHold, withholdEntryFact, currentStageIdentity, dropCoordinationHalt, dropCoordinationWake, effectiveCoordinationRules, evaluateCoordinationEntry, recordCoordinationEntry, recordCoordinationWakes, resolveCoordinationStage, sameCoordinationHold, settleCoordinationHalt, settleCoordinationRelease, settleCoordinationWake, wakeAnalysis } from '../domain/coordination-plan.js';
import type { CoordinationHold, CoordinationPlan, CoordinationRelease } from '../shared/coordination.js';
import type { CoordinationDecision } from '../domain/coordination-types.js';
import { placementFromAnchor } from '../domain/placement.js';
import { TURN_ADVANCE_SETTLE_MS, TURN_ADVANCE_SETTLE_ATTEMPTS, TurnAdvanceCoordinator } from './turn-advance.js';
import { resolveAdvanceDecision, type AutoAdvancePlan } from '../domain/auto-advance.js';
import { resolveExceptionalTransition, type ExceptionalTransitionIdentity } from '../domain/transition-route.js';
import { ExceptionalTurnObserver } from './exceptional-turn.js';
import { admitExceptionalTurnAdvance } from './exceptional-admission.js';
import { openTurnIdentity, type TurnBoundaryPort } from './turn-identity.js';
import { admitTurnAdvance } from './advance-admission.js';
import { readPendingUserWork, withQuestionPending } from './pending-source.js';
import type { ConversationFactsSource } from './native-facts.js';
import type { AdvanceOrigin, AutoModePauseReason, Board, BoardSettings, Command, ConversationFacts, ConversationModelOutcome, ConversationPresetOutcome, DeferredFirstExecution, FirstExecutionOutcome, FirstExecutionReceipt, FirstStartRecord, FullHostSnapshot, HeldMessage, HostSnapshot, HubState, HubTask, LocalDriveRequest, LocalDriveResult, ModelSelection, NewTask, PendingTransition, Problem, Project, ProjectInput, ProjectLocation, QuestionDraftContent, QuestionRevisionAttempt, QuestionRevisionState, QuestionPageVersion, QuestionRound, RetainedCheckout, RetainedCheckoutReason, SessionInspection, SessionRepairResult, SharingCommand, SnapshotRequest, AttachmentCleanupWarning, StoredQuestionDraft, Task, TaskAttachment, WorkflowAgent, WorktreeDefaults } from '../shared/types.js';
import { buildTaskMessageSummary, buildTaskMessageText, type TaskMessageDelivery, type TaskMessagePreparation } from '../shared/task-message.js';
import type { StageEntryOrigin } from '../shared/task-history.js';
import type { GitPort, HumanPromptContent, ProjectProbe, SessionPort, TaskMessageDeliveryPort, WorkspacePort } from '../shared/ports.js';
import type { QuestionDraftStore, QuestionRevisionStore, QuestionStore } from './question-storage.js';
import { questionRevisionNonce, questionRevisionRequestId, revisionRequestText, type RevisionReason } from '../shared/question-revision.js';
import { questionAnswerNonce, questionAnswerRequestId } from '../shared/question-answer-request.js';
import { QuestionDraftContentSchema } from '../remote.js';
import { mergeDraftWrite, sameDraftContent } from '../questions/draft-merge.js';
import { KanbanError, invariant, problem } from '../shared/errors.js';
import { hasPendingUserWork, mergePendingUserWork } from '../domain/pending-user-work.js';
import { entryExists } from './paths.js';
import { WorktreeCoordinator } from './worktrees.js';
import { OperationQueue } from './operation-queue.js';
import { ProjectRelocationCoordinator } from './project-relocation.js';
import { RepositoryProjectRelocationStore } from './project-relocation-store.js';
import { bindingMatches } from './context-operation-admission.js';
import { assertFreshDestructiveJournal, replaceableByDeletion } from '../shared/context-operation.js';
import { AttentionCoordinator, type AttentionTask } from './attention.js';
import { SnapshotAssembler } from './snapshot-assembler.js';
import { SnapshotMetrics, type SnapshotMetricsSummary } from './snapshot-metrics.js';
import { ConversationReadTracker, EventLoopDelayRecorder, HostWorkMetrics, type HostMetricsSummary } from './host-metrics.js';
import { PendingTransitionIndex } from './pending-transition-index.js';
import { StartupReconciler } from './startup-reconciler.js';
import { PendingWorkRunner } from './pending-work.js';
import { PublishScheduler } from './publish-scheduler.js';
import { isGitProject, requireGitProject, requireProjectPath } from '../shared/project.js';
import { containsPath } from './git.js';
import { previewDeletion } from './deletion-preview.js';
import { resolveDeletionTarget } from './deletion-target.js';
import { defaultWorktreeDestination, taskTitleSlug } from '../shared/worktree-name.js';
import { prepareFirstExecution } from './first-execution.js';
import { firstStartIdentity, settleDeferredFirstStart, settleFirstStart, type FirstStartIdentity } from '../domain/first-start.js';
import { deliveryRecorded } from './plugin-message-delivery.js';
import { STAGE_INSTRUCTION_SOURCE_KIND } from './stage-message.js';
import { worktreeDecision } from '../domain/first-execution.js';
import { firstOpenSessionId } from '../shared/conversations.js';
import { admitStageInstruction, type StageInstructionDeps } from './stage-instruction.js';
import { TASK_MESSAGE_SOURCE_KIND } from './task-message.js';
import { createsDefaultWorktree, requiresWorktreeDecision, unresolvedWorktreeBinding } from '../shared/worktree-decision.js';
import { worktreePolicy } from '../shared/worktree-policy.js';
import { HubRepository, HubStore } from './hub-repository.js';
import { BoardAdministration, type BoardRevisionPort, type BoardSharingPort } from './board-administration.js';
import { effectiveBoardModel, effectiveBoardPreset } from '../domain/board-preset.js';
import { agentFor, authoredMainAgent, stageAgent } from '../domain/agents.js';
import { addressedConversationId, agentConversationId, conversationAgent, mainConversationId, ownerConversationId, ownsStage, stageConversationId, stageRecipientAgent } from '../domain/conversation-role.js';
import { addHeldMessage, dropHeldMessages, heldMessagesFor, recordReleased, takeHeldMessage, wasReleased } from '../domain/held-message.js';
import type { LocatedTask, LocatedTaskView, TaskSummary } from './hub-repository.js';
import { RepositoryWorktreeStore, TaskLocator } from './task-locator.js';
import { QuestionIndex, compactQuestionEvents, type QuestionSessionRecord } from '../questions/indexer.js';
import type { HumanReply } from '../questions/answer-reply.js';
import * as operations from '../domain/hub-operations.js';
import type { HubSharingService } from './sharing/service.js';
import type { TeamFiles } from './team-files/service.js';
import type { SharingPollScheduler } from './sharing/scheduler.js';
import type { GoogleDriveLocalDiscovery } from './sharing/google-drive-local/discovery.js';
import { isAuthorizationCommand, type GoogleDriveAuthCoordinator } from './sharing/auth-coordinator.js';
import { WorkspaceCoordinator } from './workspace-coordinator.js';
import { resolveCanonicalPath } from './path-resolution.js';
import type { ScheduleRuntimePort } from './schedule-port.js';
import type { HeldEntry, ModelCatalog } from '../shared/types.js';
import { MAIN_AGENT_ID } from '../shared/types.js';
import type { ScriptedRuntime } from './scripted/ports.js';
import type { ScriptedStageReview, ScriptedSummary } from '../shared/scripted.js';
import { ScriptedSupervisor } from './scripted-supervisor.js';
import { createNativeSupervisorPorts } from './scripted-control.js';
import { ScriptedApprovalService } from './scripted-approval.js';
import { createScriptedRouter } from './scripted-routing.js';
import { composeHeldMessageDelivery } from './held-message-delivery.js';
import { ScriptedSurface } from './scripted-surface.js';
import { createScriptedImpact } from './scripted-impact.js';
import { scriptedEqual } from '../domain/scripted-definition.js';
import type { ScriptedDefinition } from '../shared/scripted.js';
import { declaredParameterNames, validateParameterValues } from '../domain/scripted-parameters.js';
import { composeDecisionReason, normalizeDecisionNote } from '../domain/decision-definition.js';
import { ensureLocalStageIdentity } from '../domain/stage-identity.js';
import { recordHeldMessageDiscard, recordScriptedHandoff } from '../domain/task-history/record.js';
import { testStageScript, type ScriptTestInput, type ScriptTestResult } from './script-test.js';
import { ConversationObservationIndex, createObservedFactsSource } from './conversation-observation.js';
import { classifySessionFailure } from '../domain/session-observation.js';
import type { Readable } from 'node:stream';
import type { TransferService } from './workflow-transfer/service.js';
import type { TransferExportQuery, TransferUploadResult } from '../shared/transfer-routes.js';
import type { TransferPrepareRequest, TransferPrepareResult, TransferProgress, TransferProjectDecision, WorkflowImportDecision, WorkflowImportPlan, WorkflowImportReadRequest, WorkflowImportResult } from '../shared/types.js';

async function pathExists(value:string):Promise<boolean>{try{await lstat(value);return true;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}}
function isEvent(value:unknown):value is {type:string;seq:number;data:unknown}{return Boolean(value&&typeof value==='object'&&'type'in value&&typeof value.type==='string'&&'seq'in value&&typeof value.seq==='number'&&Number.isSafeInteger(value.seq)&&'data'in value);}
/** A failed decision route can be replaced by a new confirmation; any other pending transition blocks. */
function blockingDecision(pending: PendingTransition | undefined): boolean {
  return pending !== undefined && !(pending.status === 'failed' && pending.decision !== undefined);
}

/** The stable identity of one stage, matching the projection the board exposes. */
function stableStageIdentity(board: Pick<Board, 'workflow' | 'localStageIdentities'>, columnId: string): string | undefined {
 return board.localStageIdentities?.[columnId] ?? board.workflow.columns.find(column => column.id === columnId)?.key;
}
function stageIdentityOf(board: Pick<Board, 'workflow' | 'localStageIdentities'>, columnId: string): string {
  return board.localStageIdentities?.[columnId] ?? board.workflow.columns.find(column => column.id === columnId)?.key ?? columnId;
}

/** The person's textual message, when this canonical event is one. */
function humanReply(event:unknown):HumanReply|undefined{
 if(!isEvent(event)||event.type!=='user/message')return undefined;
 const data=event.data as {role?:unknown;source?:{kind?:unknown};content?:unknown}|null;
 if(data?.role!=='user'||data.source?.kind!=='user')return undefined;
 if(!Array.isArray(data.content))return undefined;
 const text=data.content
  .filter((part):part is {type:string;text:string}=>part!==null&&typeof part==='object'&&(part as {type?:unknown}).type==='text'&&typeof (part as {text?:unknown}).text==='string')
  .map(part=>part.text)
  .join('\n');
 return text.trim()===''?undefined:{seq:event.seq,text};
}
/** One first-execution request: preparation, dispatch, and the start record it settles. */
interface FirstExecutionRequest { send:boolean; columnId:string; expectedEnteredAt?:number; expectedInstruction?:string; firstStart?:FirstStartIdentity; /** The planned creation's durable delivery identity, released by its plan. */ deferred?:{deliveryId:string} }
type FirstStartResult = {status:'dispatched';sessionId:string}|{status:'failed';error:Problem};
interface FirstStartFinalization {identity:FirstStartIdentity;outcome:FirstStartResult}

/** A journaled failure is already a Problem; keep the code the caller can act on. */
function recordedProblem(error:unknown):Problem{
 if(!(error instanceof Error)&&typeof error==='object'&&error!==null){
  const value=error as {code?:unknown;message?:unknown;details?:unknown};
  if(typeof value.code==='string'&&typeof value.message==='string')return {code:value.code,message:value.message,...(typeof value.details==='object'&&value.details!==null?{details:value.details as Record<string,unknown>}:{})};
 }
 return problem(error);
}
function userPromptTime(event:unknown):number|undefined{
 if(!isEvent(event)||event.type!=='user/message')return undefined;
 const source=(event.data as {source?:{kind?:unknown}}|null)?.source;
 if(source?.kind!=='user')return undefined;
 const time=(event as {time?:unknown}).time;
 return typeof time==='number'&&Number.isFinite(time)?time:Date.now();
}
/** Whether one canonical event durably records a held-message identity. */
function recordedHeldMessage(events:readonly unknown[],id:string):boolean{
 return events.some(event=>isEvent(event)&&event.type==='user/message'
  &&(event.data as {source?:{kind?:unknown;requestId?:unknown}}|null)?.source?.kind===TASK_MESSAGE_SOURCE_KIND
  &&(event.data as {source?:{requestId?:unknown}}).source?.requestId===id);
}
/**
 * The stage entry whose instruction a canonical event durably records, when it is one.
 * It is the acceptance a batch entry waits for: the same record the model reads.
 */
function instructionAcceptance(event:unknown):string|undefined{
 if(!isEvent(event)||event.type!=='user/message')return undefined;
 const source=(event.data as {source?:{kind?:unknown;entryId?:unknown}}|null)?.source;
 return source?.kind==='stage-instruction'&&typeof source.entryId==='string'?source.entryId:undefined;
}
/** Draft records kept by recency; draft retention never depends on age. */
export const QUESTION_DRAFT_RETENTION=100;
/** Coalescing window for pruning drafts whose round just ended. */
export const QUESTION_DRAFT_PRUNE_MS=500;
function boardSharingPort(sharing:HubSharingService):BoardSharingPort{
 return {
  view:hubId=>sharing.view(hubId),
  isBound:(hubId,boardId)=>sharing.isBound(hubId,boardId),
  noteLocalChange:hubId=>sharing.noteLocalChange(hubId),
  removeBoard:(hubId,boardId,scope,name)=>sharing.removeBoard(hubId,boardId,scope,name),
  publishBoard:(hubId,boardId)=>sharing.publishBoard(hubId,boardId),
  publishAll:hubId=>sharing.publishAll(hubId),
 };
}
/**
 * The filesystem-only native execution lease reader.
 *
 * It is host wiring beside the app, not part of the optional execution runtime: a lease
 * outlives the host that wrote it, and the runtime is mounted (and detached) through
 * optional provider injection. Tying the check to that runtime turns an absent provider
 * into a silent pass, which is exactly what a destructive operation must not do.
 */
export interface ScriptedLeasePort {
 assertNoTaskLease(scope:{hubId:string;boardId:string;projectId:string;stageIdentity:string},taskId:string):Promise<void>;
}
/**
 * Host-only command policy: values a caller passes beside the command, never on the
 * wire. `CommandSchema` is strict and has no policy field, so nothing a model or an
 * interface client sends can set them.
 */
export interface HostCommandPolicy {
 /** Refuse a journal that already carries force or discard consent this call never stated. */
 freshDestructive?: boolean;
 /** Cancellation of the caller that admitted this command, honored until the journal is handed to storage. */
 signal?: AbortSignal;
}
/** One created conversation and, when its board named defaults, how the model and preset fared. */
export interface CreatedConversation { sessionId: string; model?: ConversationModelOutcome; preset?: ConversationPresetOutcome; createdWorktree?: TaskMessagePreparation['createdWorktree'] }
export interface AppOptions { turnBoundary?:TurnBoundaryPort; history?: (sessionId:string)=>Promise<readonly unknown[]>; signal?:AbortSignal; report?:(error:unknown)=>void; /** Records each accepted workflow write; absent keeps no local history. */ revisions?:BoardRevisionPort; questionStore?:QuestionStore; questionDraftStore?:QuestionDraftStore; /** The durable revision attempts that bridge native queue admission; absent keeps only recorded requests. */ questionRevisionStore?:QuestionRevisionStore; probe?:ProjectProbe; /** Applies a board's default model to one conversation; absent means no board model is applied. */ models?:SessionModelPort; /** Applies a board's default agent preset to one conversation; absent means no board preset is applied. */ presets?:SessionPresetPort; /** The MCP servers this host reports for the board allowlist control; absent reports none. */ mcpServers?:()=>readonly string[]; /** Applies a board's MCP tool policy to one conversation agent; absent means no board policy is applied. */ tools?:{apply:(sessionId:string)=>Promise<void>}; /** Delivers one message held for a later stage; absent discards held messages instead. */ taskMessageDelivery?:TaskMessageDeliveryPort; /** The stage-entry batch admission this host composes; absent keeps the separate release path only. */ stageBatch?:{prepare:(taskId:string,columnId:string,sessionId:string,instructionId:string)=>Promise<'deliver'|'accepted'>;abandon:(taskId:string,columnId:string,sessionId:string)=>void}; /** What the running host reports about agent presets and models; absent skips availability warnings. */ agentAvailability?:()=>Promise<import('../domain/workflow-warnings.js').AgentAvailability|undefined>; sharing?:HubSharingService; sharingAuth?:GoogleDriveAuthCoordinator; localDrive?:GoogleDriveLocalDiscovery; scheduler?:SharingPollScheduler; teamFiles?:TeamFiles; /** Whether a retained checkout directory still exists; defaults to a filesystem check. */ retainedCheckoutExists?:(path:string)=>Promise<boolean>; /** How long to wait between retained-checkout existence checks. */ retainedCheckoutPruneIntervalMs?:number; /** The plugin-owned task attachment store; absent disables the task file surface. */ taskAttachments?:import('./task-attachments/store.js').TaskAttachmentStore; /** The answer-file store, in its own directory so a conversation identity cannot address task files. */ answerAttachments?:import('./task-attachments/store.js').TaskAttachmentStore; /** The filesystem-only lease reader every agent deletion must consult; absent only where no scripted execution storage exists. */ scriptedLease?:ScriptedLeasePort; /** Record snapshot assembly durations for diagnosis; defaults to enabled. */ snapshotMetrics?:boolean; /** Record event-loop delay and per-kind plugin work duration; defaults to enabled. */ hostMetrics?:boolean }
/** Coordinates Hub-scoped commands while the host continues to own sessions and execution. */
/** The current identifier of the stable destination a saved request was admitted for. */
function resolvedDestinationId(board:Board,pending:PendingTransition):string{
 const identity=pending.destinationStageIdentity;
 if(identity===undefined)return pending.columnId;
 const resolved=resolveCoordinationStage(board,{columnId:pending.columnId,stageIdentity:identity});
 invariant(resolved!==undefined,'INVALID_TARGET','The requested destination stage no longer exists; the saved request is not retargeted.');
 return resolved.id;
}

export class KanbanApp {
 readonly questions=new QuestionIndex();
 readonly worktrees:WorktreeCoordinator;
 readonly relocations:ProjectRelocationCoordinator;
 private readonly operationQueue=new OperationQueue();
 readonly locator:TaskLocator;
 readonly boards:BoardAdministration;
 /** The team file surface, present only when the host wires a sharing service. */
 readonly teamFiles?:TeamFiles;
 private readonly listeners=new Set<()=>void>();
 private readonly conversationForgetListeners=new Set<(sessionId:string)=>void>();
 private readonly prepared=new Map<string,Promise<void>>();
 /** Conversations whose task was deleted; replay and persistence must never resurrect them. */
 private readonly forgottenSessions=new Set<string>();
 private readonly attention:AttentionCoordinator;
 private readonly assembler:SnapshotAssembler;
  private readonly snapshotCost:SnapshotMetrics;
 /** Diagnostic work-duration rings for this host; also shared with the tools and scripted runtime. */
 readonly workMetrics:HostWorkMetrics;
 /** read_conversation cap and counters shared with the tool. */
 readonly conversationReads:ConversationReadTracker;
 private readonly eventLoopDelay:EventLoopDelayRecorder;
 private readonly pendingTransitions=new PendingTransitionIndex();
 private readonly startup:StartupReconciler;
 private readonly pendingWork:PendingWorkRunner;
 private readonly publisher=new PublishScheduler({publish:()=>this.changed()});
 private readonly disposers:Array<()=>void>=[];
 private sequence=0; private disposed=false; private driving=false; private driveAgain=false; private drivePromise:Promise<void>|undefined; private commandTail:Promise<void>=Promise.resolve();
 /** One lane per task for first-execution preparations, separate from the command lane. */
 private firstExecutionTails=new Map<string,Promise<void>>();
 /** Tool-created cards whose queued first start is still running on this host. */
 private readonly firstStarts=new Map<string,Promise<void>>();
 /** Planned first starts currently being released by their coordination plan. */
 private readonly deferredStarts=new Map<string,Promise<void>>();
 private readonly deferredAgain=new Set<string>();
 /** One wake and halt pass per plan, with a rerun flag when the Hub changes during it. */
 private readonly coordinationRuns=new Map<string,Promise<void>>();
 private readonly coordinationAgain=new Set<string>();
 /** Known first-start results whose guarded local write still has to land on storage. */
 private readonly unresolvedFirstStarts=new Map<string,FirstStartFinalization>();
 /** One guarded recovery per task at a time, so a healthy write cannot duplicate it. */
 private readonly recoveringFirstStarts=new Map<string,Promise<void>>();
 private readonly saveTimers=new Map<string,ReturnType<typeof setTimeout>>();
 /** One durable-write lane per conversation, so no autosave can overwrite a retirement. */
 private readonly persistLanes=new Map<string,Promise<void>>();
 private readonly draftWrites=new Map<string,Promise<void>>();
 /** Lanes a retention pass skipped because they were busy; retried in the same pass. */

 private readonly draftPruneTimers=new Map<string,ReturnType<typeof setTimeout>>();
 /** Durable revision attempts per conversation, one per open round at most. */
 private readonly revisionAttempts=new Map<string,QuestionRevisionAttempt[]>();
 private readonly revisionLoaded=new Set<string>();
 private readonly revisionPersistTimers=new Map<string,ReturnType<typeof setTimeout>>();
 /** Question-surface listeners see a merged attempt that the event projection alone cannot emit. */
 private readonly questionSurfaceListeners=new Set<(sessionId:string)=>void>();
 private readonly questionSurfaceRevisions=new Map<string,number>();
 /** One host-authoritative boundary per round: a revision and an answer can never both win. */
 private readonly roundBoundaries=new Map<string,Promise<void>>();
 /** The task file surface; absent when the host wired no task store. */
 private readonly attachmentsService?:TaskAttachments;
 /** The answer-file surface; absent when the host wired no answer store. */
 private readonly answerAttachmentsService?:QuestionAttachments;
 /** Transient warnings about attachment bytes a deletion could not remove. */
 private readonly attachmentCleanupWarnings:AttachmentCleanupWarning[]=[];
 private retentionPrune:Promise<void>|undefined;
 /** Transient, in-memory retention notices; the checkout itself lives on disk. */
 private readonly retainedCheckouts:RetainedCheckout[]=[];
 private readonly retainedCheckoutExists:(path:string)=>Promise<boolean>;
 private readonly retainedCheckoutPruneIntervalMs:number;
 private retainedPruneAt=0;
 private retainedPrune:Promise<void>|undefined;
 private retainedPruneTimer:ReturnType<typeof setTimeout>|undefined;
 private pruningRetained=false;
 private readonly turnAdvance:TurnAdvanceCoordinator;
 private readonly exceptionalTurn:ExceptionalTurnObserver;
 /** Prevent the subscription drain from racing an exceptional admission commit. */
 private readonly exceptionalAdmissionTasks=new Set<string>();
 /** The one conversation-fact read every host consumer shares; the question projection is folded in here. */
 private readonly factsSource:ConversationFactsSource;
 /** One record per conversation the plugin could not observe; published beside the facts. */
 private readonly observations:ConversationObservationIndex;
 private readonly workspaceCoordinator?:WorkspaceCoordinator;
 private scheduleRuntime:ScheduleRuntimePort|undefined;
 /** Attaches a branch the task drawer claimed; absent means claims are refused. */
 private forkClaim:ForkClaimPort|undefined;
 /** Attaches the repair pipeline; absent means the repair action is refused. */
 private repairer:{repair(sessionId:string):Promise<SessionRepairResult>}|undefined;
 private scriptedRuntime:ScriptedSupervisor|undefined;
 /** Survives runtime detachment, so a lease left by a previous host is still seen. */
 private readonly scriptedLease:ScriptedLeasePort|undefined;
 private scriptedApproval:ScriptedApprovalService|undefined;
 /** The native runtime a write report asks for the fingerprint of a proposed executable. */
 private nativeScripted:ScriptedRuntime|undefined;
 private initialized=false;
 private closing=false;
 private readonly scriptedSurface:ScriptedSurface;
 private readonly contextAdmissions=new Set<string>();
 constructor(readonly hubs:HubRepository,readonly sessions:SessionPort,readonly git:GitPort,private readonly options:AppOptions={},private readonly workspaces?:WorkspacePort){
  this.snapshotCost=new SnapshotMetrics({enabled:options.snapshotMetrics!==false});
  this.workMetrics=new HostWorkMetrics({enabled:options.hostMetrics!==false});
  this.conversationReads=new ConversationReadTracker({enabled:options.hostMetrics!==false});
  this.eventLoopDelay=new EventLoopDelayRecorder({enabled:options.hostMetrics!==false});
  this.locator=new TaskLocator(hubs);
  this.scriptedSurface=new ScriptedSurface({
   all:()=>this.locator.allViews(),
   revision:()=>this.hubs.revision(),
   locate:taskId=>this.locator.byTask(taskId),
   supervisor:()=>this.scriptedRuntime,
   transact:async(taskId,mutate)=>{const located=this.locator.byTask(taskId);if(!located)return;await this.hubs.hub(located.hubId).transact(draft=>mutate(draft.tasks.find(task=>task.id===taskId)));},
   ensureConversation:async(taskId,columnId)=>this.ensureStageConversation(taskId,columnId),
   admit:async input=>{await admitStageInstruction(this.stageInstructionDeps(),{taskId:input.taskId,columnId:input.columnId,instruction:input.instruction,sessionId:input.sessionId,requestId:input.requestId,expectedEntryId:input.entryId,isCurrent:()=>!this.closing});},
   dispatchPending:()=>{void this.dispatchPending().catch(error=>this.options.report?.(error));},
   live:()=>!this.disposed&&this.initialized,
   closing:()=>this.closing,
   ...(this.options.report?{report:this.options.report}:{}),
  });
  this.scriptedLease=options.scriptedLease;
  this.retainedCheckoutExists=options.retainedCheckoutExists??entryExists;
  this.retainedCheckoutPruneIntervalMs=options.retainedCheckoutPruneIntervalMs??15000;
  if(options.teamFiles)this.teamFiles=options.teamFiles;
  this.boards=new BoardAdministration({hubs,...(options.sharing?{sharing:boardSharingPort(options.sharing)}:{}),...(options.report?{report:options.report}:{}),activity:{inFlight:(hubId,boardId)=>this.boardActivity(hubId,boardId)},impact:createScriptedImpact(()=>this.nativeScripted),...(options.revisions?{revisions:options.revisions}:{}),onWorkflowWritten:async(hubId,boardId)=>{try{await this.reconcileBoardWorkflow(hubId,boardId);}catch(error){this.options.report?.(error);}},...(options.agentAvailability?{agentAvailability:options.agentAvailability}:{})});
  this.observations=new ConversationObservationIndex({...(options.report===undefined?{}:{report:options.report}),onChange:()=>this.markChanged()});
  const observedFactsSource=withQuestionPending(createObservedFactsSource({source:{read:id=>this.sessions.facts(id)},index:this.observations}),this.questions);
  this.factsSource={read:id=>this.workMetrics.timeAsync('facts-read',()=>observedFactsSource.read(id))};
  if(workspaces)this.workspaceCoordinator=new WorkspaceCoordinator({
   workspaces,sessions,store:{
    all:()=>this.locator.allViews().map(located=>({hubId:located.hubId,task:located.task,project:located.project})),
    setProjectWorkspace:async(hubId,projectId,workspaceId,owned,admit)=>{await this.hubs.hub(hubId).setProjectWorkspace(projectId,workspaceId,owned,admit);},
    setTaskWorktreeWorkspace:async(hubId,taskId,workspaceId,owned,admit)=>{await this.hubs.hub(hubId).setTaskWorktreeWorkspace(taskId,workspaceId,owned,admit);},
   },
   ...(options.report?{report:options.report}:{}),
  });
  // Built once from the configured stores; a host without them has no file surface.
  if(options.taskAttachments)this.attachmentsService=new TaskAttachments({store:options.taskAttachments,hub:hubId=>this.hubs.requireHub(hubId)});
  if(options.answerAttachments)this.answerAttachmentsService=new QuestionAttachments(options.answerAttachments);
  this.worktrees=new WorktreeCoordinator(new RepositoryWorktreeStore(hubs),sessions,git,{signal:options.signal,queue:this.operationQueue,worktreeDefaults:{derive:async taskId=>this.worktreeDefaultsFor(this.locatedTask(taskId).task)},onTaskDeleted:async task=>{try{await this.workspaceCoordinator?.cleanup(task as HubTask);await this.scriptedRuntime?.collectSources();}catch(error){this.options.report?.(error);}await this.removeConversationQuestionState(task.sessionIds);await this.removeTaskAttachmentFiles(task);},onCheckoutRetained:(task,project,retainedPath,reason)=>this.retainCheckout(task,project,retainedPath,reason)});
  this.relocations=new ProjectRelocationCoordinator(new RepositoryProjectRelocationStore(hubs),sessions,git,{queue:this.operationQueue,signal:options.signal,...(this.workspaceCoordinator?{workspaces:{bind:async(hubId,project)=>{await this.workspaceCoordinator!.rebindProject(hubId,project);}}}:{}),...(options.report?{report:options.report}:{})});
  this.pendingWork=new PendingWorkRunner({resumeWorktrees:async()=>{await this.worktrees.resumePending();},resumeRelocations:async()=>{await this.relocations.resumePending();},dispatchPending:async()=>{await this.dispatchPending();},report:error=>this.options.report?.(error)});
  this.attention=new AttentionCoordinator({source:this.factsSource,tasks:()=>this.attentionTasks(),runPendingWork:async()=>{await this.pendingWork.run();},onChange:changedSessionIds=>this.attentionChanged(changedSessionIds),onFacts:()=>this.markChanged(),report:error=>this.options.report?.(error)});
  this.turnAdvance=new TurnAdvanceCoordinator({
   locateBySession:sessionId=>{const located=this.locator.viewBySession(sessionId);return located?{task:located.task,board:located.board}:undefined;},
   locate:taskId=>{const located=this.locator.viewByTask(taskId);return located?{task:located.task,board:located.board}:undefined;},
   facts:sessionId=>this.factsSource.read(sessionId),
   admit:(taskId,plan,origin,isCurrent,ownerSessions)=>this.admitTurnAdvance(taskId,plan,origin,isCurrent,ownerSessions),
   pause:(taskId,reason,message,expectedColumnId)=>this.pauseAutoMode(taskId,reason,message,expectedColumnId),
   schedule:callback=>setTimeout(callback,TURN_ADVANCE_SETTLE_MS),
   cancel:handle=>clearTimeout(handle as ReturnType<typeof setTimeout>),
   report:error=>this.options.report?.(error),
  });
  this.exceptionalTurn=new ExceptionalTurnObserver({
   taskForSession:sessionId=>this.locator.viewBySession(sessionId)?.task.id,
   matches:(taskId,identity)=>{const located=this.locator.viewByTask(taskId);return !!located&&openSessionIds(located.task).includes(identity.sessionId)&&resolveExceptionalTransition(located.board.workflow,located.task,identity)!==undefined;},
   admit:(taskId,identity,isObserved)=>this.settleExceptionalTurn(taskId,identity,isObserved),
   expire:(taskId,id)=>this.expireExceptionalTurn(taskId,id),
   ownerCompleted:taskId=>this.turnAdvance.forget(taskId),
   report:error=>this.options.report?.(error),
  });
  this.assembler=new SnapshotAssembler({hubs,onChange:()=>this.markChanged(),...(options.report===undefined?{}:{report:options.report}),...(options.sharing===undefined?{}:{sharing:()=>options.sharing!.views()}),...(options.sharingAuth===undefined?{}:{sharingAuth:options.sharingAuth})});
  this.startup=new StartupReconciler({...(options.signal===undefined?{}:{signal:options.signal}),...(options.report===undefined?{}:{report:options.report})});
  this.pendingTransitions.refresh(this.locator.summaries());
  this.disposers.push(hubs.subscribe(()=>{if(this.initialized)this.scriptedRuntime?.sync();this.assembler.invalidateState();this.pendingTransitions.refresh(this.locator.summaries());this.markChanged();void this.dispatchPending().catch(error=>options.report?.(error));this.deferredReleasePass();this.heldEntryReleasePass();this.coordinationPass();void this.dispatchScriptedHandoffs().catch(error=>options.report?.(error));this.retryUnresolvedFirstStarts();}));
 }
 /** Attach the live schedule runtime once the app exists; commands require it. */
 attachScheduleRuntime(port:ScheduleRuntimePort):void{this.scheduleRuntime=port;}
 /** Attach the fork-claim port once the adoption coordinator exists. */
 attachForkClaim(port:ForkClaimPort):void{this.forkClaim=port;}
 /** Attach the repair pipeline once the host composed it; absent refuses the action. */
 attachSessionRepair(repairer:{repair(sessionId:string):Promise<SessionRepairResult>}):void{this.repairer=repairer;}
 /**
  * Repair one conversation's stored log. The pipeline owns every safety rule and
  * every refusal; this method only proves the host composed one and republishes.
  */
 async sessionRepair(sessionId:string):Promise<SessionRepairResult>{
  const repairer=this.repairer;
  invariant(repairer,'SESSION_REPAIR_UNAVAILABLE','This host cannot repair a stored Session log.');
  const result=await repairer.repair(sessionId);
  this.markChanged();
  return result;
 }
 private requireScheduleRuntime():ScheduleRuntimePort{
  invariant(this.scheduleRuntime,'SCHEDULES_UNAVAILABLE','Session schedules are unavailable in this host.');
  return this.scheduleRuntime;
 }
 /**
  * The host model catalog for the settings editors. It is asked of the session model
  * port, which is what a board needs it for; the schedule runtime answers only when
  * this host wired no port, so reading the catalog to choose a board's default model
  * never depends on whether schedules are available.
  */
 async modelCatalog(refresh=false):Promise<ModelCatalog>{
  const models=this.options.models;
  if(models!==undefined)return models.catalog(refresh);
  return this.requireScheduleRuntime().modelCatalog(refresh);
 }
 /**
  * The MCP servers this host reports. A deployment without the manager reports
  * none, which the allowlist control presents as an empty live list rather than
  * hiding the stored entries.
  */
 mcpServers():readonly string[]{
  try{return [...(this.options.mcpServers?.()??[])];}catch(error){this.options.report?.(error);return [];}
 }

 /**
  * Register one project from a folder chosen during an import.
  *
  * It goes through the same canonicalization and Git detection as the project dialog,
  * and binds the native workspace afterwards so the project's first conversation finds it.
  */
 async registerImportedProject(hubId:string,input:ProjectInput):Promise<Project>{
  const store=this.hubStore(hubId);
  return store.saveProject(await this.project(input));
 }
 /** Bind the native workspace of one project; a host without workspaces has nothing to bind. */
 async ensureImportedProjectWorkspace(hubId:string,projectId:string):Promise<void>{
  if(this.workspaceCoordinator===undefined)return;
  const project=this.hubs.requireHub(hubId).projects.find(value=>value.id===projectId);
  if(project!==undefined)await this.workspaceCoordinator.ensureProject(hubId,project);
 }
 /**
  * Create the checkout of an imported task on a branch the import restored.
  *
  * The path is derived the same way a new task's is, from the destination's worktree base
  * path, and the coordinator owns the creation, so its safety checks, journal, and
  * workspace registration apply unchanged.
  */
 async createImportedWorktree(taskId:string,input:{branch:string;path?:string}):Promise<{path:string}>{
  const located=this.locatedView(taskId);
  const project=requireGitProject(located.project);
  const target=input.path??defaultWorktreeDestination({gitRootPath:project.gitRootPath,basePath:this.hubs.settingsView().worktreeBasePath,branchName:input.branch});
  invariant(target!=='','INVALID_WORKTREE_PATH','The branch name cannot be converted into a usable worktree path.');
  await this.serial(()=>this.worktrees.request(taskId,{kind:'create',mode:'existing',path:target,branchName:input.branch}));
  const settled=this.locatedTask(taskId).task;
  if(settled.worktree?.status!=='ready')throw settled.operation?.error??new KanbanError('WORKTREE_NOT_READY','The worktree creation did not complete.');
  return {path:settled.worktree.path};
 }
 private transferService?:TransferService;
 /**
  * Attach the transfer service after composition. The service needs this application's
  * project, workspace, and worktree operations, so it is built after the application
  * and attached here, the way the schedule runtime is.
  */
 attachTransfer(service:TransferService):()=>void{
  this.transferService=service;
  return ()=>{if(this.transferService===service)this.transferService=undefined;};
 }
 private requireTransfer():TransferService{
  invariant(this.transferService!==undefined,'TRANSFER_UNAVAILABLE','Hub transfer is unavailable in this host.');
  return this.transferService;
 }
 /** Validate an export selection and report what it would do. Nothing is written. */
 prepareTransfer(request:TransferPrepareRequest):Promise<TransferPrepareResult>{
  return this.requireTransfer().prepare({...request,hubId:this.hubs.resolveHubId(request.hubId)});
 }
 /** Open one export as a stream; the authenticated download route is its only caller. */
 openTransferExport(query:TransferExportQuery):Promise<{fileName:string;stream:Readable}>{
  return this.requireTransfer().openExport({...query,hubId:this.hubs.resolveHubId(query.hubId)});
 }
 /** Store one uploaded archive; the authenticated upload route is its only caller. */
 storeTransferUpload(body:Readable,declaredBytes:number|undefined):Promise<TransferUploadResult>{
  return this.requireTransfer().storeUpload(body,declaredBytes);
 }
 /** Read what one stored upload would do to a Hub. Nothing is written. */
 readTransfer(request:WorkflowImportReadRequest):Promise<WorkflowImportPlan>{
  return this.requireTransfer().read({hubId:this.hubs.resolveHubId(request.hubId),uploadId:request.uploadId});
 }
 /** Delete one stored upload the person will not apply. */
 discardTransfer(request:{uploadId:string}):Promise<void>{return this.requireTransfer().discard(request.uploadId);}
 /** The latest progress of one export or import. */
 transferProgress(request:{id:string}):TransferProgress|null{return this.requireTransfer().progress(request.id);}
 /**
  * Apply one settled archive. Each board and task lands on its own, so the result is
  * the only statement of what landed.
  */
 async importTransfer(request:{hubId:string;uploadId:string;decisions:readonly WorkflowImportDecision[];projects:readonly TransferProjectDecision[]}):Promise<WorkflowImportResult>{
  const result=await this.requireTransfer().apply({...request,hubId:this.hubs.resolveHubId(request.hubId)});
  this.markChanged();
  return result;
 }
 /** Attach isolated execution after composition; task records remain the only authority. */
 attachScriptedRuntime(nativeRuntime:ScriptedRuntime):()=>Promise<void>{
  // Attaching execution is what makes a lease possible, so the host must have wired the
  // filesystem reader from the same private directory. Without it an agent deletion
  // could not verify ownership, so the composition is refused here instead.
  invariant(this.scriptedLease!==undefined,'EXECUTION_LEASE_UNVERIFIABLE','Wiring scripted execution requires the filesystem lease reader, or an agent deletion cannot verify native ownership.');
  this.nativeScripted=nativeRuntime;
  const route=createScriptedRouter({ownerWaiting:id=>this.ownerWaiting(id),hubs:this.hubs,sessions:this.sessions,pending:task=>readPendingUserWork(this.factsSource,task.sessionIds),reserved:id=>this.scriptedSurface.isReserved(id)||this.contextAdmissions.has(id),notify:()=>{void this.dispatchScriptedHandoffs().catch(error=>this.options.report?.(error));},placed:(taskId,columnId)=>{void this.onStagePlaced(taskId,columnId).catch(error=>this.options.report?.(error));}});
  const transact=<T>(taskId:string,change:(task:HubTask,located:LocatedTask)=>T):Promise<T>=>{
   const found=this.locatedTask(taskId);
   return this.hubs.hub(found.hubId).transact(draft=>{const task=draft.tasks.find(value=>value.id===taskId);invariant(task,'TASK_NOT_FOUND','The task no longer exists.');const board=draft.boards.find(value=>value.id===task.boardId)!;const project=draft.projects.find(value=>value.id===task.projectId)!;return change(task,{hubId:draft.id,hub:draft,board,project,task});});
  };
  this.scriptedRuntime=new ScriptedSupervisor(createNativeSupervisorPorts({nativeRuntime,
   locate:id=>this.locator.byTask(id),view:id=>this.locator.viewByTask(id),all:()=>this.locator.allViews(),transact,
   route,canStart:id=>!this.contextAdmissions.has(id),report:error=>this.options.report?.(error),notify:()=>this.markChanged(),id:()=>randomUUID(),now:()=>new Date().toISOString(),
  }));
  const attached=this.scriptedRuntime;
  const approval=new ScriptedApprovalService({runtime:()=>this.nativeScripted,findBoard:boardId=>this.hubs.findBoard(boardId),locate:taskId=>this.locator.byTask(taskId),all:()=>this.locator.allViews(),transact,wake:filter=>this.scriptedRuntime?.wakeWaiting(filter)});
  this.scriptedApproval=approval;
  if(this.initialized){
    // Late native attachment: normalize legacy captures before supervision starts.
    void this.migrateScriptedCaptures().then(
      ()=>{if(!this.disposed&&this.scriptedRuntime===attached)attached.start();this.markChanged();},
      error=>{this.options.report?.(error);if(!this.disposed&&this.scriptedRuntime===attached)attached.start();},
    );
  }
  this.markChanged();
  return async()=>{attached.dispose();await attached.settle();if(this.scriptedRuntime===attached){this.scriptedRuntime=undefined;if(this.scriptedApproval===approval)this.scriptedApproval=undefined;if(this.nativeScripted===nativeRuntime)this.nativeScripted=undefined;this.markChanged();}};
 }
 /** Run one stage program against a simulated shell; never captures, approves, routes, or moves a task. */
 async testStageScript(input:ScriptTestInput,signal:AbortSignal):Promise<ScriptTestResult>{return testStageScript({hubs:this.hubs,runtime:()=>this.nativeScripted},input,signal);}
 private requireApproval():ScriptedApprovalService{invariant(this.scriptedApproval,'SCRIPTED_UNAVAILABLE','This host does not expose isolated scripted execution.');return this.scriptedApproval;}
 /**
  * Authorize the executable version an author's own editor save produced.
  *
  * The stage editor's save is the author reviewing the inline program it stores, so
  * it approves that exact version. Every other write surface keeps leaving the
  * version for review: an external file source holds bytes the author did not write,
  * and a tool write, shared update, publish, or restored revision is not an author
  * save. The rule lives at this command boundary because the shared stage write is
  * also what those other surfaces call.
  */
 private async approveAuthorSavedInlineProgram(command:{boardId:string;stageId:string;patch:{scripted?:unknown;id?:string}},before:ScriptedDefinition|undefined):Promise<void>{
  if(command.patch.scripted===undefined||this.scriptedApproval===undefined)return;
  const found=this.hubs.findBoard(command.boardId);
  const stageId=command.patch.id??command.stageId;
  const column=found?.board.workflow.columns.find(value=>value.id===stageId);
  // Only an inline program is the text the author wrote in the editor, and only a
  // save that actually changed it is a review of it: echoing the stored field back
  // would otherwise authorize a version some other surface wrote.
  if(column===undefined||column.scripted===undefined||column.scripted.file!==undefined)return;
  if(before!==undefined&&scriptedEqual(before,column.scripted))return;
  try{
   const review=await this.scriptedApproval.review({boardId:command.boardId,stageId});
   if(review.approval==='approved')return;
   await this.scriptedApproval.approve({boardId:command.boardId,stageId,fingerprint:review.version.fingerprint,stageGeneration:review.version.stageGeneration},'author-save');
  }catch{
   // A version this host cannot resolve is not approved by a save. The save stands
   // and the version keeps waiting, exactly as an unreadable source always did.
  }
 }
 private requireScripted():ScriptedSupervisor{invariant(this.scriptedRuntime,'SCRIPTED_UNAVAILABLE','This host does not expose isolated scripted execution.');return this.scriptedRuntime;}
 private async ensureScriptedEntry(taskId:string):Promise<HubTask>{
  const found=this.locatedTask(taskId);if(found.task.stageEntry)return found.task;
  await this.hubs.hub(found.hubId).transact(hub=>{const task=hub.tasks.find(value=>value.id===taskId)!;if(task.stageEntry)return;const board=hub.boards.find(value=>value.id===task.boardId)!;
   const stageIdentity=ensureLocalStageIdentity(board,task.columnId,()=>randomUUID());
   task.stageEntry={id:randomUUID(),columnId:task.columnId,stageIdentity,enteredAt:task.createdAt};
  });return this.locatedTask(taskId).task;
 }
 async scriptedReview(request:{boardId?:string;stageId?:string;taskId?:string}|string):Promise<ScriptedStageReview>{
  if(typeof request==='string'){
   const located=this.locatedTask(request);
   return this.requireApproval().review({boardId:located.board.id,stageId:located.task.columnId,taskId:request});
  }
  if(request.taskId!==undefined&&(request.boardId===undefined||request.stageId===undefined)){
   const located=this.locatedTask(request.taskId);
   return this.requireApproval().review({boardId:located.board.id,stageId:located.task.columnId,taskId:request.taskId});
  }
  invariant(request.boardId!==undefined&&request.stageId!==undefined,'BOARD_NOT_FOUND','The board does not exist.');
  return this.requireApproval().review({boardId:request.boardId,stageId:request.stageId,...(request.taskId===undefined?{}:{taskId:request.taskId})});
 }
 async scriptedVariables(taskId:string):Promise<{env:string[];variables:Array<{name:string;configured:boolean}>}>{
  return this.requireApproval().variables(taskId);
 }
 /** Whether the host exposes scripted execution; a read reports the stored phase either way. */
 get scriptedExecutionAvailable():boolean{return this.scriptedRuntime!==undefined;}
 private scriptedSummaries():Record<string,ScriptedSummary>{return this.scriptedSurface.summaries();}
 private assertNoHandoffAdmission(taskId:string):void{this.scriptedSurface.assertUnreserved(taskId);}
 /** Reserve only native context admission, never an agent turn or the global command lane. */
 reserveScriptedHandoff(taskId:string,entryId:string,deliveryId:string):()=>void{return this.scriptedSurface.reserve(taskId,entryId,deliveryId);}
 async acceptScriptedHandoff(taskId:string,entryId:string,deliveryId:string):Promise<void>{await this.scriptedSurface.accept(taskId,entryId,deliveryId);}
 private async dispatchScriptedHandoffs():Promise<void>{await this.scriptedSurface.dispatch();}
 /** The first/default Hub facade retained for single-Hub callers and tests. */
 get store():HubStore{return this.hubs.defaultHub();}
 private hubStore(hubId?:string):HubStore{return this.hubs.hub(this.hubs.resolveHubId(hubId));}
 /** A detached copy, for a caller that mutates the task or keeps it across a commit. */
 private locatedTask(taskId:string):LocatedTask{return this.hubs.requireTask(taskId);}
 /** The stored task without a copy, for a caller that only reads it. Treat every field as read-only. */
 private locatedView(taskId:string):LocatedTaskView{return this.hubs.requireTaskView(taskId);}
 private changed():void{if(this.disposed)return;for(const listener of this.listeners){try{listener();}catch(error){this.options.report?.(error);}}}
 /**
  * Re-project one conversation's derived facts after a host-side change that emitted
  * no session event. This invalidates the facts cache and requests a publish only; it
  * deliberately does not run pending work, which a session-event touch also does.
  */
 private rederiveAttention(sessionId:string,immediate=false):void{
  if(this.disposed)return;
  this.attention.invalidate(sessionId);
  if(immediate){this.attentionChanged();return;}
  this.markChanged();
 }
 private markChanged():void{if(this.disposed)return;this.sequence++;this.publisher.request();}
 /** Record a transient retention notice once, after the deletion that retained the checkout completed. */
 private retainCheckout(task:Task,project:Project,retainedPath:string,reason:RetainedCheckoutReason):void{
  if(this.disposed)return;
  const index=this.retainedCheckouts.findIndex(value=>value.path===retainedPath);
  // A repeat retention replaces the entry so an existence check already running
  // cannot mistake the fresh notice for the record it captured.
  if(index>=0)this.retainedCheckouts[index]={path:retainedPath,projectId:project.id,taskTitle:task.title,reason};
  else this.retainedCheckouts.push({path:retainedPath,projectId:project.id,taskTitle:task.title,reason});
  this.armRetainedPrune();
  if(this.retainedCheckouts.length>20){
   const dropped=this.retainedCheckouts.shift();
   if(dropped)this.options.report?.(new KanbanError('RETAINED_CHECKOUT_DROPPED','The retained-checkout notice limit dropped an older path.',{path:dropped.path}));
  }
  this.markChanged();
 }
 /** Acknowledge retained checkouts the user dismissed; the directories themselves stay on disk. */
 private dismissRetainedCheckouts(paths:readonly string[]):void{
  if(this.disposed)return;
  const dismissed=new Set(paths);
  const kept=this.retainedCheckouts.filter(value=>!dismissed.has(value.path));
  if(kept.length===this.retainedCheckouts.length)return;
  this.retainedCheckouts.splice(0,this.retainedCheckouts.length,...kept);
  if(this.retainedCheckouts.length===0&&this.retainedPruneTimer!==undefined){clearTimeout(this.retainedPruneTimer);this.retainedPruneTimer=undefined;}
  this.markChanged();
 }
 /**
  * Start a retained-checkout existence check when one is due, otherwise keep a
  * periodic one armed. Either way the check runs off the awaited path, so a
  * snapshot never waits for the filesystem and an idle board still prunes.
  */
 private scheduleRetainedPrune():void{
  if(this.disposed||this.pruningRetained||this.retainedCheckoutPruneIntervalMs<0)return;
  if(this.retainedCheckouts.length===0)return;
  if(Date.now()-this.retainedPruneAt>=this.retainedCheckoutPruneIntervalMs){this.runRetainedPrune();return;}
  this.armRetainedPrune();
 }
 /** Arm the next periodic check; at most one timer exists while notices are retained. */
 private armRetainedPrune():void{
  if(this.disposed||this.pruningRetained||this.retainedPruneTimer!==undefined)return;
  if(this.retainedCheckouts.length===0)return;
  this.retainedPruneTimer=setTimeout(()=>{
   this.retainedPruneTimer=undefined;
   this.runRetainedPrune();
  },Math.max(this.retainedCheckoutPruneIntervalMs,0));
  this.retainedPruneTimer.unref?.();
 }
 /** Run one single-flight existence check, then re-arm while notices remain. */
 private runRetainedPrune():void{
  if(this.disposed||this.pruningRetained||this.retainedCheckouts.length===0)return;
  this.pruningRetained=true;
  this.retainedPruneAt=Date.now();
  // A microtask keeps the check off the snapshot's awaited path without a timer to clean up.
  this.retainedPrune=Promise.resolve().then(()=>this.pruneRetainedCheckouts()).catch(error=>{this.options.report?.(error);}).finally(()=>{this.pruningRetained=false;this.retainedPrune=undefined;this.armRetainedPrune();});
 }
 /**
  * Drop the retained notices whose directory is gone. The entries captured here
  * survive the check only by object identity, so a path recorded while the check
  * was running keeps its own notice.
  */
 private async pruneRetainedCheckouts():Promise<void>{
  if(this.disposed)return;
  const checked=new Set(this.retainedCheckouts);
  const missing=new Set<string>();
  for(const entry of checked){
   try{if(!await this.retainedCheckoutExists(entry.path))missing.add(entry.path);}
   catch{/* an unreadable path keeps its notice */}
  }
  if(this.disposed||missing.size===0)return;
  const kept=this.retainedCheckouts.filter(entry=>!(missing.has(entry.path)&&checked.has(entry)));
  if(kept.length===this.retainedCheckouts.length)return;
  this.retainedCheckouts.splice(0,this.retainedCheckouts.length,...kept);
  this.markChanged();
 }
 /**
  * Publish the new attention projection. A conversation-fact change wakes only the tasks
  * that own those conversations; a broad invalidation keeps the full reconciliation.
  */
 private attentionChanged(changedSessionIds?:readonly string[]):void{
  if(this.disposed)return;
  if(changedSessionIds===undefined)this.scriptedRuntime?.sync();
  else{const woken=new Set<string>();for(const sessionId of changedSessionIds){const task=this.locator.viewBySession(sessionId)?.task;if(task!==undefined&&!woken.has(task.id)){woken.add(task.id);this.scriptedRuntime?.wake(task.id);}}}
  this.sequence++;this.publisher.request();this.publisher.flush();
 }
 subscribe(listener:()=>void):()=>void{this.listeners.add(listener);return()=>this.listeners.delete(listener);}
 private attentionTasks():AttentionTask[]{
  return this.locator.summaries().map(summary=>({id:summary.taskId,sessionIds:summary.sessionIds,closedSessionIds:summary.closedSessionIds,...(summary.autoModeEnabled?{priority:'active' as const}:{})}));
 }
 /**
  * Startup recovery: history-free repairs stay awaited, while the persisted question
  * projection is restored synchronously so an unanswered question still holds an
  * automatic advance. History replay and workspace reconciliation run in background.
  */
 async initialize():Promise<void>{
  const summaries=this.locator.summaries();
  for(const summary of summaries)for(const sessionId of summary.sessionIds)this.restoreQuestionProjection(sessionId);
  for(const summary of summaries){if(summary.hasPendingTransition)await this.repairInterruptedTransition(summary);}
  await this.worktrees.resumePending();
  await this.relocations.resumePending();
  await this.dispatchPending();
  this.deferredReleasePass();
  this.heldEntryReleasePass();
  this.coordinationPass();
  await this.reconcileStoredReleases();
  this.scheduleStartupReconciliation(summaries);
  this.startup.run([() => this.runDraftRetention()]);
  await this.migrateScriptedCaptures();
  await this.reconcileRevisionLogs();
  this.initialized=true;this.scriptedRuntime?.start();
  // The app is up: compact existing question projections in the background.
  this.startup.run([() => this.compactStoredQuestions()]);
  await this.dispatchScriptedHandoffs();
 }
 /** Append a recovery revision for every board whose log no longer describes its document. */
 private async reconcileRevisionLogs():Promise<void>{
  const revisions=this.options.revisions;
  if(revisions?.reconcile===undefined)return;
  for(const hub of this.hubs.hubViews())for(const board of hub.boards){
   try{await revisions.reconcile({hubId:hub.id,boardId:board.id,storedText:board.workflowYaml,storedPresetMode:board.defaultPresetMode});}
   catch(error){this.options.report?.(error);}
  }
 }
 /** The workflow this installation last applied for one board, when the Hub is connected. */
 publishedWorkflow(hubId:string,boardId:string):string|undefined{return this.options.sharing?.publishedWorkflow(hubId,boardId);}
 /** Whether this board is part of the team's shared configuration. */
 boardShared(hubId:string,boardId:string):boolean{return this.options.sharing?.isBound(hubId,boardId)===true;}
 /** Rewrite verified pre-upgrade captures under the current version authority. */
 private async migrateScriptedCaptures():Promise<void>{
  const runtime=this.nativeScripted;if(!runtime)return;
  let changed=false;
  for(const located of this.locator.allViews()){
   const control=located.task.scripted;if(!control?.capture)continue;
   try{
    const normalized=await runtime.normalizeCapture(control.capture,control.definition);
    const acquired=normalized.sourceRef!==control.capture.sourceRef;
    try{
      if(!acquired)continue;
      await this.hubs.hub(located.hubId).transact(draft=>{const task=draft.tasks.find(value=>value.id===located.task.id);if(!task?.scripted||task.scripted.entryId!==control.entryId||task.scripted.executionId!==control.executionId)return;task.scripted.capture=normalized;});
      changed=true;
    }finally{if(acquired)runtime.releaseCapture(normalized);}
   }catch(error){this.options.report?.(error);}
  }
  if(changed)this.markChanged();
 }
 /** Resolves when the background startup reconciliation and any retained checkout check have finished. */
 async whenSettled():Promise<void>{await this.startup.whenSettled();await this.retainedPrune;}
 private async repairInterruptedTransition(summary:TaskSummary):Promise<void>{
  const located=this.locator.viewByTask(summary.taskId);const task=located?.task;if(!located||!task)return;
  const interrupted=task.pendingTransition;
  if(interrupted?.exceptionUnfinalized!==undefined){
   await this.hubStore(located.hubId).transact(d=>{const t=d.tasks.find(value=>value.id===task.id);if(t?.pendingTransition?.id!==interrupted.id||t.pendingTransition.exceptionUnfinalized!==interrupted.exceptionUnfinalized)return;delete t.pendingTransition;if(t.recordedTransition?.exception?.id===interrupted.exceptionUnfinalized)delete t.recordedTransition;});
   return;
  }
  if(task.pendingTransition?.status==='sending'){
   // Settle the release from the exact native evidence instead of assuming loss: an
   // append confirms it, a still-queued admission stays pending, and only an absent
   // or unreadable record is unconfirmed. The request still needs an explicit retry.
   const entryId=task.stageEntry?.id;
   const release=(located.hub.coordination?.releases??[]).find(value=>value.taskId===task.id&&value.entryId===entryId&&(value.outcome==='pending'||value.outcome==='unconfirmed'));
   const requestId=release?.requestId??task.pendingTransition.id;
    // The journal, not the first open tab, names the destination. A transition session
    // is used only when it is the sender recorded on this request.
    const sessionId=release?.sessionId??task.pendingTransition.sessionId;
    if(release!==undefined&&sessionId===undefined){
     await this.hubStore(located.hubId).transact(d=>{const t=d.tasks.find(t=>t.id===task.id);if(t?.pendingTransition?.status!=='sending')return;t.pendingTransition.status='failed';t.pendingTransition.error={code:'DELIVERY_UNCERTAIN',message:'A prior prompt admission was interrupted before its destination was journaled. Retry explicitly; the same native request identity will be reused.'};});
     return;
    }
    const outcome=sessionId===undefined?'unverified':await this.classifyStageDelivery(sessionId,requestId);
    await this.hubStore(located.hubId).transact(d=>{const t=d.tasks.find(t=>t.id===task.id);if(t?.pendingTransition?.status!=='sending')return;t.pendingTransition.status='failed';t.pendingTransition.error={code:'DELIVERY_UNCERTAIN',message:'A prior prompt admission was interrupted. Retry explicitly; the same native request identity will be reused.'};if(release!==undefined)settleCoordinationRelease(d,release.id,outcome==='appended'?'confirmed':outcome==='queued'?'pending':'unconfirmed',release?.sessionId===undefined?undefined:sessionId);});
   }
  const p=task.pendingTransition;
  if(p?.status==='waiting'&&p.worktreeRequest&&!task.operation&&task.worktree?.status!=='ready'){try{await this.worktrees.request(task.id,{kind:'create',...p.worktreeRequest});}catch(error){await this.failPending(located.hubId,task.id,p.id,error);}}
 }
 private scheduleStartupReconciliation(summaries:readonly TaskSummary[]):void{
  const jobs:Array<()=>Promise<void>>=[];
  // Workspace provisioning and session-directory repair are background recovery;
  // the board must not wait for the workspace registry before its first snapshot.
  if(this.workspaceCoordinator)jobs.push(()=>this.workspaceCoordinator!.reconcile());
  for(const summary of summaries){
   for(const sessionId of summary.sessionIds)jobs.push(()=>this.prepareQuestions(sessionId));
   if(summary.instructionPending!==null)jobs.push(()=>this.reconcileTaskInstructionPending(summary.taskId));
   if(summary.firstStartPending)jobs.push(()=>this.reconcileFirstStart(summary.taskId));
  }
  this.startup.run(jobs);
 }
 private restoreQuestionProjection(sessionId:string):void{
  if(this.forgottenSessions.has(sessionId))return;
  // The durable attempt loads with the projection, so startup can publish a pending
  // revision whose transcript message has not been claimed yet.
  this.loadRevisionAttempts(sessionId);
  const record=this.options.questionStore?.load(sessionId);
  if(record===undefined)return;
  try{this.questions.restoreSession(record);}catch(error){this.options.report?.(error);}
 }
 async prepareQuestions(sessionId:string):Promise<void>{
  if(this.prepared.has(sessionId))return this.prepared.get(sessionId);
  const work=(async()=>{
   this.restoreQuestionProjection(sessionId);
   const replies:HumanReply[]=[];
   if(this.options.history){
    const events=await this.options.history(sessionId);
    const admissible:Array<{type:string;seq:number;data:unknown}>=[];
    for(const event of events){
     if(this.forgottenSessions.has(sessionId))return;
     if(isEvent(event))admissible.push(event);
     const reply=humanReply(event);if(reply)replies.push(reply);
    }
    if(admissible.length>0)this.workMetrics.time('question-apply',()=>this.questions.applyAll(sessionId,admissible));
   }
   // A restored or replayed unanswered round changes the pending user work the
   // attention snapshot and the auto-mode hold derive from, without a live event.
   // A conversation deleted while its history was replayed must not resurrect.
   if(this.forgottenSessions.has(sessionId))return;
   // A round answered before the plugin recorded a durable retirement is reconstructed
   // from its own submission reply only; an ordinary steering message never matches it.
   if(replies.length>0)this.questions.retireAnsweredRounds(sessionId,replies);
   this.rederiveAttention(sessionId);
   this.schedulePersist(sessionId);
  })();
  this.prepared.set(sessionId,work);
  try{await work;}catch(error){this.prepared.delete(sessionId);throw error;}
 }
 private schedulePersist(sessionId:string):void{
  const store=this.options.questionStore;if(!store||this.disposed)return;
  const existing=this.saveTimers.get(sessionId);if(existing!==undefined)clearTimeout(existing);
  this.saveTimers.set(sessionId,setTimeout(()=>{this.saveTimers.delete(sessionId);void this.persistSession(sessionId);},250));
 }
 /**
  * Run one durable-write job after every job already queued for the conversation.
  *
  * Autosaves and retirements share this lane. The record is serialized inside the job,
  * not when it is queued, so a job that runs after a successful retirement already sees
  * the retired round and can never write the older state back.
  */
 private enqueuePersist<T>(sessionId:string,work:()=>Promise<T>):Promise<T>{
  const previous=this.persistLanes.get(sessionId)??Promise.resolve();
  const next=previous.then(work,work);
  // The lane must survive a failed job without rejecting the next one.
  const settled=next.then(()=>undefined,()=>undefined);
  this.persistLanes.set(sessionId,settled);
  // A settled empty lane is not needed; drop it only when no newer job replaced it.
  void settled.then(()=>{if(this.persistLanes.get(sessionId)===settled)this.persistLanes.delete(sessionId);});
  return next;
 }
 private async persistSession(sessionId:string):Promise<void>{
  const store=this.options.questionStore;if(!store||this.forgottenSessions.has(sessionId))return;
  await this.enqueuePersist(sessionId,async()=>{
   if(this.forgottenSessions.has(sessionId))return;
   const record=this.questions.serializeSession(sessionId);
   try{
    if(record===undefined)await store.remove(sessionId);
    else await store.save(sessionId,record);
   }catch(error){this.options.report?.(error);}
  });
 }
 /**
  * Rewrite every stored question projection compactly after startup, one record at a
  * time on its conversation's persist lane. A record is written only when strictly
  * smaller and removed only when nothing remains; a failed write keeps the original.
  * The loop yields between records and stops on shutdown or abort.
  */
 private async compactStoredQuestions():Promise<void>{
  const store=this.options.questionStore;if(!store)return;
  const signal=this.options.signal;
  let ids:string[];
  try{ids=store.ids();}catch(error){this.options.report?.(error);return;}
  for(const sessionId of ids){
   if(this.disposed||this.closing||signal?.aborted)return;
   try{
    await this.enqueuePersist(sessionId,async()=>{
     if(this.disposed||this.closing||signal?.aborted||this.forgottenSessions.has(sessionId))return;
     const record=store.load(sessionId);if(record===undefined)return;
     if(this.forgottenSessions.has(sessionId))return;
     const events=compactQuestionEvents(record.events);
     const dismissedTurns=record.dismissedTurns;
     if(events.length===0&&(dismissedTurns===undefined||dismissedTurns.length===0)){
      if(this.forgottenSessions.has(sessionId))return;
      // The record would be empty, so it is removed instead of saved.
      await store.remove(sessionId);
      return;
     }
     if(events.length>=record.events.length)return;
     if(this.forgottenSessions.has(sessionId))return;
     const compacted:QuestionSessionRecord={version:1,sessionId,events,...(dismissedTurns===undefined?{}:{dismissedTurns})};
     await store.save(sessionId,compacted);
    });
   }catch(error){this.options.report?.(error);}
   if(this.disposed||this.closing||signal?.aborted)return;
   // Yield between records so each record's synchronous compaction stays within budget.
   await new Promise<void>(resolve=>{setImmediate(resolve);});
  }
 }
 private async flushQuestions():Promise<void>{
  const ids=[...this.saveTimers.keys()];
  for(const timer of this.saveTimers.values())clearTimeout(timer);
  this.saveTimers.clear();
  await Promise.allSettled(ids.map(sessionId=>this.persistSession(sessionId)));
 }
 async rounds(sessionId:string):Promise<QuestionRound[]>{
  await this.prepareQuestions(sessionId);
  await this.reconcileRevisionAttempts(sessionId);
  const attempts=this.admittedAttempts(sessionId);
  return structuredClone(this.questions.getRounds(sessionId).map(round=>{
   const attempt=attempts.find(value=>value.roundId===round.id);
   if(attempt===undefined)return round;
   // The latest durable attempt owns the lock until its own terminal outcome. An older
   // projected outcome, or any other request's outcome, never answers for it.
   if(round.revision!==undefined&&round.revision.requestId===attempt.requestId)return round;
   return {...round,revision:this.pendingRevision(attempt)};
  }));
 }
 /**
  * Run one operation under the round's serialized boundary.
  *
  * A revision request and a structured answer both mutate the same round; whichever
  * reaches the boundary first decides, and the other observes the settled state. The
  * boundary is per conversation and round, so unrelated rounds never wait on each other.
  */
 private withRoundBoundary<T>(sessionId:string,roundId:string,work:()=>Promise<T>):Promise<T>{
  const key=JSON.stringify([sessionId,roundId]);
  const previous=this.roundBoundaries.get(key)??Promise.resolve();
  const next=previous.then(work,work);
  const settled=next.then(()=>undefined,()=>undefined);
  this.roundBoundaries.set(key,settled);
  void settled.then(()=>{if(this.roundBoundaries.get(key)===settled)this.roundBoundaries.delete(key);});
  return next;
 }
 /** The canonical turn that owns one tool call, used to bind a replacement to its request. */
 async questionCallTurn(sessionId:string,callId:string):Promise<number|undefined>{
  await this.prepareQuestions(sessionId);
  return this.questions.turnOfCall(sessionId,callId);
 }
 /**
  * The revision requests a replacement call may answer right now.
  *
  * Only the transcript can make a request eligible: a durable attempt whose message has
  * not been consumed is a waiting state for the person, not something the model may
  * replace yet.
  */
 async openQuestionRevisions(sessionId:string):Promise<ReturnType<QuestionIndex['openRevisions']>>{
  await this.prepareQuestions(sessionId);
  return this.questions.openRevisions(sessionId);
 }
 /** One listener hears every change to the merged question surface, including attempts. */
 onQuestionSurfaceChange(listener:(sessionId:string)=>void):()=>void{
  this.questionSurfaceListeners.add(listener);
  return ()=>{this.questionSurfaceListeners.delete(listener);};
 }
 /** A monotonic per-conversation count of surface changes that no canonical event caused. */
 questionSurfaceRevision(sessionId:string):number{return this.questionSurfaceRevisions.get(sessionId)??0;}
 private emitQuestionSurfaceChange(sessionId:string):void{
  this.questionSurfaceRevisions.set(sessionId,(this.questionSurfaceRevisions.get(sessionId)??0)+1);
  for(const listener of [...this.questionSurfaceListeners]){try{listener(sessionId);}catch(error){this.options.report?.(error);}}
 }
 private pendingRevision(attempt:QuestionRevisionAttempt):QuestionRevisionState{
  return {status:'pending',requestId:attempt.requestId,questionId:attempt.questionId,changed:[]};
 }
 private loadRevisionAttempts(sessionId:string):void{
  if(this.revisionLoaded.has(sessionId))return;
  this.revisionLoaded.add(sessionId);
  const store=this.options.questionRevisionStore;if(!store)return;
  try{const record=store.load(sessionId);if(record!==undefined)this.revisionAttempts.set(sessionId,structuredClone(record.attempts));}
  catch(error){this.options.report?.(error);}
 }
 private attemptList(sessionId:string):QuestionRevisionAttempt[]{
  this.loadRevisionAttempts(sessionId);
  return this.revisionAttempts.get(sessionId)??[];
 }
 private admittedAttempts(sessionId:string):QuestionRevisionAttempt[]{
  return this.attemptList(sessionId).filter(attempt=>attempt.admitted);
 }
 private setAttempts(sessionId:string,attempts:readonly QuestionRevisionAttempt[]):void{
  if(attempts.length===0)this.revisionAttempts.delete(sessionId);
  else this.revisionAttempts.set(sessionId,attempts.map(attempt=>({...attempt})));
  this.emitQuestionSurfaceChange(sessionId);
 }
 private async persistRevisionAttempts(sessionId:string,required=false):Promise<void>{
  const store=this.options.questionRevisionStore;
  if(store===undefined||this.forgottenSessions.has(sessionId)){
   if(required)throw new KanbanError('QUESTION_REVISION_NOT_SAVED','This host cannot record the revision request, so it was not sent.');
   return;
  }
  const attempts=this.attemptList(sessionId);
  try{
   if(attempts.length===0)await store.remove(sessionId);
   else await store.save(sessionId,{version:1,sessionId,attempts:structuredClone(attempts),updatedAt:new Date().toISOString()});
  }catch(error){
   this.options.report?.(error);
   if(required)throw new KanbanError('QUESTION_REVISION_NOT_SAVED','The revision request could not be recorded, so it was not sent.');
  }
 }
 /** Whether one round currently waits for a revision, from an attempt or the transcript. */
 private hasPendingRevision(sessionId:string,roundId:string):boolean{
  return this.attemptList(sessionId).some(attempt=>attempt.roundId===roundId)
   || this.questions.getRounds(sessionId).some(round=>round.id===roundId&&round.revision?.status==='pending');
 }
 private scheduleRevisionPersist(sessionId:string):void{
  if(this.disposed||this.options.questionRevisionStore===undefined)return;
  if(this.revisionPersistTimers.has(sessionId))return;
  this.revisionPersistTimers.set(sessionId,setTimeout(()=>{
   this.revisionPersistTimers.delete(sessionId);
   void this.enqueueDraftWrite(sessionId,()=>this.persistRevisionAttempts(sessionId)).catch(error=>this.options.report?.(error));
  },100));
 }
 private async flushRevisionAttempts():Promise<void>{
  const ids=[...this.revisionPersistTimers.keys()];
  for(const timer of this.revisionPersistTimers.values())clearTimeout(timer);
  this.revisionPersistTimers.clear();
  await Promise.allSettled(ids.map(sessionId=>this.persistRevisionAttempts(sessionId)));
 }
 /**
  * Drop attempts the transcript or native facts have superseded.
  *
  * An attempt is authoritative only until its ordinary message is recorded (the projection
  * then owns the round), the round retires, or the native queue no longer holds it. A
  * conversation that is idle with nothing queued lost the prompt: the original round is
  * restored unlocked rather than claiming a revision the agent never saw.
  */
 private async reconcileRevisionAttempts(sessionId:string):Promise<void>{
  if(this.forgottenSessions.has(sessionId))return;
  const attempts=this.attemptList(sessionId);
  if(attempts.length===0)return;
  const rounds=this.questions.getRounds(sessionId);
  let facts:ConversationFacts|undefined;
  let unreadable=false;
  let changed=false;
  const kept:QuestionRevisionAttempt[]=[];
  for(const attempt of attempts){
   const round=rounds.find(value=>value.id===attempt.roundId);
   if(round===undefined||round.answered||!attempt.admitted){changed=true;continue;}
   // The transcript owns the round once this exact request is recorded; an older request's
   // outcome never answers for a newer attempt.
   if(round.revision?.requestId===attempt.requestId){changed=true;continue;}
   let queued:boolean|undefined;
   try{queued=this.sessions.promptQueued?.(sessionId,attempt.requestId);}catch{queued=undefined;}
   if(queued===false){changed=true;continue;}
   if(queued===undefined){
    if(facts===undefined&&!unreadable){
     try{facts=await this.sessions.facts(sessionId);}catch{facts=undefined;unreadable=true;}
    }
    // An unreadable fact read is not evidence the prompt is gone: keep the wait.
    if(!unreadable&&facts!==undefined&&!facts.running&&facts.pending.queuedPrompts===0){changed=true;continue;}
   }
   kept.push(attempt);
  }
  if(!changed)return;
  this.setAttempts(sessionId,kept);
  this.scheduleRevisionPersist(sessionId);
 }
 /**
  * Admit one revision request for a question page.
  *
  * The host validates the open round and page, writes the latest draft under the draft lane,
  * records a durable attempt, then admits the ordinary message. The attempt is the pending
  * state every view and reload sees until the transcript records the request.
  */
 async requestQuestionRevision(input:{sessionId:string;roundId:string;questionId:string;reason:RevisionReason;draft:QuestionDraftContent}):Promise<{requestId:string}>{
  const {sessionId,roundId,questionId,reason}=input;
  let content:QuestionDraftContent;
  try{content=QuestionDraftContentSchema.parse(input.draft);}
  catch{throw new KanbanError('INVALID_QUESTION_DRAFT','The question draft is malformed or too large.');}
  // The round boundary serializes this request against a structured answer, so exactly one
  // of them can decide what happens to the round.
  return this.withRoundBoundary(sessionId,roundId,()=>this.enqueueDraftWrite(sessionId,async()=>{
   if(this.disposed||this.forgottenSessions.has(sessionId))throw new KanbanError('QUESTION_CONVERSATION_GONE','The conversation no longer exists.');
   await this.prepareQuestions(sessionId);
   // A prior request that the transcript already recorded must not block this one.
   await this.reconcileRevisionAttempts(sessionId);
   const rounds=this.questions.getRounds(sessionId);
   const round=rounds.find(value=>value.id===roundId);
   if(round===undefined||round.answered)throw new KanbanError('QUESTION_ROUND_NOT_FOUND','The question round is not available for a revision request.');
   if(!round.complete)throw new KanbanError('QUESTION_ROUND_NOT_READY','Wait for the current turn to finish before requesting a revision.');
   const pages=[...round.pages].sort((left,right)=>left.sequence-right.sequence||left.callId.localeCompare(right.callId));
   const index=pages.findIndex(page=>page.questionId===questionId);
   if(index<0)throw new KanbanError('QUESTION_PAGE_NOT_FOUND','That question is not part of the round.');
   if(this.hasPendingRevision(sessionId,roundId))throw new KanbanError('QUESTION_REVISION_PENDING','A revision request for this round is already being handled.');
   // Both prerequisite writes are required: a request whose draft or attempt could not be
   // recorded must not send a prompt that claims otherwise.
   await this.writeQuestionDraft(sessionId,roundId,content,true);
   const notes=content.answers[pages[index]!.callId]?.notes??'';
   const requestId=questionRevisionRequestId(roundId,questionId,questionRevisionNonce());
   const attempt:QuestionRevisionAttempt={roundId,questionId,requestId,admitted:false,createdAt:new Date().toISOString()};
   this.revisionAttempts.set(sessionId,[...this.attemptList(sessionId),attempt]);
   try{await this.persistRevisionAttempts(sessionId,true);}
   catch(error){
    this.setAttempts(sessionId,this.attemptList(sessionId).filter(value=>value.requestId!==requestId));
    await this.persistRevisionAttempts(sessionId);
    throw error;
   }
   try{
    await this.sessions.sendHumanPrompt(sessionId,[{type:'text',text:revisionRequestText(index,reason,notes)}],requestId);
   }catch(error){
    this.setAttempts(sessionId,this.attemptList(sessionId).filter(value=>value.requestId!==requestId));
    await this.persistRevisionAttempts(sessionId);
    const message=error instanceof Error?error.message:String(error);
    throw new KanbanError('QUESTION_REVISION_ADMISSION_FAILED','The revision request could not be sent: '+message);
   }
   this.setAttempts(sessionId,this.attemptList(sessionId).map(value=>value.requestId===requestId?{...value,admitted:true}:value));
   await this.persistRevisionAttempts(sessionId);
   return {requestId};
  }));
 }
 /**
  * Admit one structured answer for an open round, after the host decides.
  *
  * The person's answer is one queued human prompt carrying its text and uploaded file
  * receipts. The round boundary runs the eligibility decision before the native prompt is
  * admitted, then retirement records the answer. A revision request cannot interleave: it
  * shares the same boundary, so exactly one of the two actions ever wins.
  */
 async admitQuestionAnswer(input:{sessionId:string;roundId:string;content:HumanPromptContent;pageVersions:readonly QuestionPageVersion[]}):Promise<QuestionRound[]>{
  const {sessionId,roundId}=input;
  return this.withRoundBoundary(sessionId,roundId,async()=>{
   if(this.disposed||this.forgottenSessions.has(sessionId))throw new KanbanError('QUESTION_CONVERSATION_GONE','The conversation no longer exists.');
   await this.prepareQuestions(sessionId);
   const round=this.questions.getRounds(sessionId).find(value=>value.id===roundId);
   if(round===undefined||round.answered)throw new KanbanError('QUESTION_ROUND_NOT_FOUND','The question round is not available for a submission.');
   if(!round.complete)throw new KanbanError('QUESTION_ROUND_NOT_READY','Wait for the current turn to finish before submitting your answer.');
   if(this.hasPendingRevision(sessionId,roundId))throw new KanbanError('QUESTION_REVISION_PENDING','Wait for the pending revision request before submitting this round.');
   const versions=new Map(input.pageVersions.map(page=>[page.questionId,page.contentRevision]));
   if(input.pageVersions.length!==round.pages.length||versions.size!==round.pages.length||round.pages.some(page=>versions.get(page.questionId)!==page.contentRevision)){
    throw new KanbanError('QUESTION_ANSWER_OUTDATED','The questions changed before your answer was sent. Review the updated questions and try again.');
   }
   await this.sessions.sendHumanPrompt(sessionId,input.content,questionAnswerRequestId(roundId,questionAnswerNonce()));
   return this.retireQuestionRound(sessionId,roundId,'answered');
  });
 }
 /**
  * Retire one round because the person dismissed it. Only that round's block leaves the
  * stack: the other unresolved rounds keep their pages and drafts.
  */
 async dismissQuestions(sessionId:string,roundId:string):Promise<QuestionRound[]>{
  return this.retireQuestionRound(sessionId,roundId,'dismissed');
 }
 /**
  * Retire one round because its own answer was submitted and admitted. The durable fact
  * is the same as a dismissal, so the block never reappears after a reload; the reply
  * itself is the answer's record in the transcript.
  */
 async answerQuestionRound(sessionId:string,roundId:string):Promise<QuestionRound[]>{
  return this.retireQuestionRound(sessionId,roundId,'answered');
 }
 /**
  * Mark one round no longer answerable, durably, before anyone can observe it.
  *
  * The durable write comes first: the record is serialized with the round previewed as
  * retired, saved, and only then applied to the live projection. The feed and the
  * attention snapshot therefore never expose a retirement that the store rejected, and a
  * failed write needs no rollback. The draft lane keeps a concurrent draft write from
  * observing the change half-way. The durable list is the one dismissal has always used,
  * so an older plugin can still read the stored record.
  */
 private async retireQuestionRound(sessionId:string,roundId:string,trigger:'answered'|'dismissed'):Promise<QuestionRound[]>{
  const failure=trigger==='answered'
   ? 'The answered question round could not be recorded.'
   : 'The question dismissal could not be saved.';
  return this.enqueueDraftWrite(sessionId,async()=>{
   await this.prepareQuestions(sessionId);
   const rounds=this.questions.getRounds(sessionId);
   const target=rounds.find(round=>round.id===roundId);
   if(!target||target.answered)throw new KanbanError('QUESTION_ROUND_NOT_FOUND','The question round is not available for retirement.');
   // A pending revision owns the round until it resolves: neither submission nor dismissal
   // may retire it or race the agent's replacement.
   if(target.revision?.status==='pending'||this.attemptList(sessionId).some(attempt=>attempt.roundId===roundId)){
    throw new KanbanError('QUESTION_REVISION_PENDING','Wait for the pending revision request before submitting or dismissing this round.');
   }
   const turn=Number(target.turnId);
   const existing=this.saveTimers.get(sessionId);
   if(existing!==undefined){clearTimeout(existing);this.saveTimers.delete(sessionId);}
   const store=this.options.questionStore;
   if(store){
    if(this.forgottenSessions.has(sessionId))throw new KanbanError('QUESTION_CONVERSATION_GONE','The conversation no longer exists.');
    try{
     await this.enqueuePersist(sessionId,async()=>{
      if(this.forgottenSessions.has(sessionId))throw new KanbanError('QUESTION_CONVERSATION_GONE','The conversation no longer exists.');
      const record=this.questions.serializeSession(sessionId,[turn]);
      if(record===undefined)await store.remove(sessionId);
      else await store.save(sessionId,record);
      // Applying the retirement inside the lane job means every job queued behind it
      // serializes the retired state; no autosave can write the open round back.
      this.questions.dismiss(sessionId,[roundId]);
     });
    }
    catch(error){
     this.schedulePersist(sessionId);
     this.options.report?.(error);
     throw new KanbanError('STORAGE_SAVE_FAILED',failure);
    }
   }
   else{
    // The write holds (or is not durable here): now the live projection, the feed, and
    // the derived hold may change.
    this.questions.dismiss(sessionId,[roundId]);
   }
   // The round retires with any attempt it owned, so a later reload cannot revive it.
   if(this.attemptList(sessionId).some(attempt=>attempt.roundId===roundId)){
    this.setAttempts(sessionId,this.attemptList(sessionId).filter(attempt=>attempt.roundId!==roundId));
    await this.persistRevisionAttempts(sessionId);
   }
   // A retirement consumes pending user work without a conversation event, so the derived
   // hold must be re-projected even when the task has no activity left to reconcile.
   this.rederiveAttention(sessionId,true);
   this.cancelDraftPrune(sessionId);
   await this.pruneAnsweredDrafts(sessionId);
   return structuredClone([...this.questions.getRounds(sessionId)]);
  });
 }
 /** The stored drafts of one conversation's unresolved rounds; the round feed baseline carries them. */
 async questionDrafts(sessionId:string):Promise<Record<string,StoredQuestionDraft>>{
  const store=this.options.questionDraftStore;if(!store)return {};
  await this.prepareQuestions(sessionId);
  let record:ReturnType<QuestionDraftStore['load']>;
  // A draft-store read is best effort: a quarantined backend must not suppress the
  // rounds and their Submit surface that are otherwise available.
  try{record=store.load(sessionId);}
  catch(error){this.options.report?.(error);return {};}
  return record===undefined?{}:this.unresolvedDrafts(sessionId,record.drafts);
 }
 /**
  * Persist one round's draft, or clear it. Writes for one session are serialized and
  * merged per round, and a round that is already answered or dismissed is never
  * stored, so a late debounced write cannot resurrect a finished round's draft.
  */
 async saveQuestionDraft(sessionId:string,roundId:string,draft:QuestionDraftContent|null):Promise<StoredQuestionDraft|null>{
  const store=this.options.questionDraftStore;if(!store)return null;
  let content:QuestionDraftContent|null;
  try{content=draft===null?null:QuestionDraftContentSchema.parse(draft);}
  catch{throw new KanbanError('INVALID_QUESTION_DRAFT','The question draft is malformed or too large.');}
  const lane=this.enqueueDraftWrite(sessionId,()=>this.writeQuestionDraft(sessionId,roundId,content));
  // The lane has released, so a pass that skips busy sessions can now consider this one.
  return lane.then(async result=>{await Promise.resolve();await this.runDraftRetention();return result;});
 }
 /**
  * Write one round's draft inside the conversation's draft lane.
  *
  * The write is merged against the stored draft rather than trusted wholesale: a lagging
  * view can hold a larger local counter than the current one, so the durable page revision
  * stamped on each answer decides which content survives ([mergeDraftWrite]). Navigation
  * always follows the write, and a stale view can never erase current answers, notes, or
  * attachment links. A clear is intentional, except while a revision request holds the
  * round and the draft it captured must stay recoverable.
  */
 private async writeQuestionDraft(sessionId:string,roundId:string,content:QuestionDraftContent|null,required=false):Promise<StoredQuestionDraft|null>{
  const store=this.options.questionDraftStore;if(!store)return null;
  if(this.disposed)return null;
  await this.prepareQuestions(sessionId);
  let existing:ReturnType<QuestionDraftStore['load']>;
  try{existing=store.load(sessionId);}
  catch(error){
   this.options.report?.(error);
   if(required)throw new KanbanError('QUESTION_DRAFT_NOT_SAVED','The answer draft could not be saved, so the revision request was not sent.');
   return null;
  }
  const drafts=this.unresolvedDrafts(sessionId,existing?.drafts??{});
  const stored=drafts[roundId];
  let changed=existing!==undefined&&Object.keys(drafts).length!==Object.keys(existing.drafts).length;
  const keep=content!==null&&this.isUnresolvedRound(sessionId,roundId);
  if(keep){
   let merged:QuestionDraftContent;
   try{merged=await this.dropUnavailableDraftLinks(sessionId,stored,mergeDraftWrite(stored,content));}
   catch(error){
    this.options.report?.(error);
    if(required)throw new KanbanError('QUESTION_DRAFT_NOT_SAVED','The answer draft could not be saved, so the revision request was not sent.');
    return null;
   }
   if(stored===undefined||!sameDraftContent(stored,merged)||JSON.stringify(stored.active)!==JSON.stringify(merged.active)){
    drafts[roundId]={...merged,updatedAt:new Date().toISOString()};
    changed=true;
   }
  }
  else if(content===null&&Object.hasOwn(drafts,roundId)&&!this.hasPendingRevision(sessionId,roundId)){delete drafts[roundId];changed=true;}
  if(!changed)return null;
  try{
   if(Object.keys(drafts).length===0)await store.remove(sessionId);
   else await store.save(sessionId,{version:1,sessionId,drafts,updatedAt:new Date().toISOString()});
  }catch(error){
   this.options.report?.(error);
   if(required)throw new KanbanError('QUESTION_DRAFT_NOT_SAVED','The answer draft could not be saved, so the revision request was not sent.');
   return null;
  }


  // A cleared draft leaves its bytes unreachable, so they are reclaimed in this lane.
  await this.reclaimDraftBytes(sessionId,existing?.drafts??{},drafts);
  // Retention runs in this lane, as it always has: the pass re-reads before each removal
  // and never waits on another lane, so it cannot deadlock against a concurrent save.
  if(Object.keys(drafts).length>0)await this.runDraftRetention();
  return keep?drafts[roundId]??null:null;
 }
 /** Answer, dismissal, and retention all drop drafts whose round is no longer answerable. */
 private unresolvedDrafts(sessionId:string,drafts:Readonly<Record<string,StoredQuestionDraft>>):Record<string,StoredQuestionDraft>{
  const unresolved=new Set(this.questions.getRounds(sessionId).filter(round=>!round.answered).map(round=>round.id));
  const result:Record<string,StoredQuestionDraft>={};
  for(const [roundId,draft] of Object.entries(drafts))if(unresolved.has(roundId))result[roundId]=structuredClone(draft);
  return result;
 }
 private isUnresolvedRound(sessionId:string,roundId:string):boolean{
  return this.questions.getRounds(sessionId).some(round=>round.id===roundId&&!round.answered);
 }
 /** Serialize draft writes for one conversation; the next write runs even after a failed one. */
 private enqueueDraftWrite<T>(sessionId:string,work:()=>Promise<T>):Promise<T>{
  const previous=this.draftWrites.get(sessionId)??Promise.resolve();
  const next=previous.then(work,work);
  const settled=next.then(()=>undefined,()=>undefined);
  this.draftWrites.set(sessionId,settled);
  void settled.then(()=>{if(this.draftWrites.get(sessionId)===settled)this.draftWrites.delete(sessionId);
   // A pass skipped this lane while it was busy, so re-check retention now that it landed.

  });
  return next;
 }
 private scheduleDraftPrune(sessionId:string):void{
  if(this.disposed||!this.options.questionDraftStore)return;
  this.cancelDraftPrune(sessionId);
  this.draftPruneTimers.set(sessionId,setTimeout(()=>{
   this.draftPruneTimers.delete(sessionId);
   void this.enqueueDraftWrite(sessionId,()=>this.pruneAnsweredDrafts(sessionId)).catch(error=>this.options.report?.(error));
  },QUESTION_DRAFT_PRUNE_MS));
 }
 private cancelDraftPrune(sessionId:string):void{
  const timer=this.draftPruneTimers.get(sessionId);
  if(timer===undefined)return;
  clearTimeout(timer);this.draftPruneTimers.delete(sessionId);
 }
 private async pruneAnsweredDrafts(sessionId:string):Promise<void>{
  const store=this.options.questionDraftStore;if(!store||this.disposed)return;
  try{
   const existing=store.load(sessionId);if(existing===undefined)return;
   const drafts=this.unresolvedDrafts(sessionId,existing.drafts);
   if(Object.keys(drafts).length===Object.keys(existing.drafts).length)return;
   if(Object.keys(drafts).length===0)await store.remove(sessionId);
   else await store.save(sessionId,{version:1,sessionId,drafts,updatedAt:new Date().toISOString()});
   // The metadata now names only the surviving drafts, so any other object is unreachable.
   await this.reclaimDraftBytes(sessionId,existing.drafts,drafts);
  }catch(error){this.options.report?.(error);}
 }
 /**
  * Keep only the most recently updated draft records, at startup and whenever a new
  * conversation record is created, so orphaned conversations stay bounded. Runs are
  * single-flight, refreshed candidates are never deleted by an older view of them,
  * and a pass with skips re-reads the newer timestamps for replacement candidates.
  */
 private runDraftRetention():Promise<void>{
  const current=this.retentionPrune;
  if(current!==undefined)return current;
  const run=this.pruneDraftsToRetention().finally(()=>{this.retentionPrune=undefined;});
  this.retentionPrune=run;
  return run;
 }

 /**
  * Reclaim a removed draft record's bytes once the removal is observed to hold. A saving
  * client can revive the record with the same identities, so the bytes are only deleted
  * when the record is still absent on a later turn; a revival keeps them.
  *
  * @param sessionId - the conversation whose record was removed.
  * @param removed - the record that was removed.
  */
 private confirmRetentionReclaim(sessionId:string,removed:Readonly<Record<string,StoredQuestionDraft>>):void{
  const store=this.options.questionDraftStore;
  if(store===undefined||this.disposed)return;
  void this.enqueueDraftWrite(sessionId,async()=>{
   if(this.disposed)return;
   const live=store.load(sessionId);
   await this.reclaimDraftBytes(sessionId,removed,live?.drafts??{});
  }).catch(error=>this.options.report?.(error));
 }
 private async pruneDraftsToRetention():Promise<void>{
  const store=this.options.questionDraftStore;if(!store||this.disposed)return;
  try{
   for(;;){
    if(this.disposed)return;
    const records=store.records().sort((left,right)=>right.updatedAt.localeCompare(left.updatedAt)||right.sessionId.localeCompare(left.sessionId));
    const excess=records.length-QUESTION_DRAFT_RETENTION;
    if(excess<=0)return;
    const candidates=records.slice(QUESTION_DRAFT_RETENTION).reverse();
    let removed=0;
    for(const record of candidates){
     if(removed>=excess)break;
     // The record is re-read immediately before removal, so a refresh that landed first keeps
     // its record for a later pass.
     const current=store.load(record.sessionId);
     if(current===undefined||current.updatedAt!==record.updatedAt)continue;
     if(await store.remove(record.sessionId)){
      removed+=1;
      // The bytes are reclaimed only after the removal is observed to hold: a save that
      // raced it can revive the record naming the same identities.
      this.confirmRetentionReclaim(record.sessionId,current.drafts);
     }
    }
    if(removed===0)return;
   }
  }catch(error){this.options.report?.(error);}
 }
 /**
  * Task deletion removes the conversation-scoped question state: the draft records
  * and the durable projection. A failure is reported and never fails the deletion.
  */
 private async removeConversationQuestionState(sessionIds:readonly string[]):Promise<void>{
  const drafts=this.options.questionDraftStore;const projections=this.options.questionStore;
  const revisions=this.options.questionRevisionStore;
  for(const sessionId of sessionIds){
   // A history replay already in flight must not re-apply events or persist after this.
   this.forgottenSessions.add(sessionId);
   for(const listener of [...this.conversationForgetListeners]){try{listener(sessionId);}catch(error){this.options.report?.(error);}}
   this.cancelDraftPrune(sessionId);
   const saveTimer=this.saveTimers.get(sessionId);
   if(saveTimer!==undefined){clearTimeout(saveTimer);this.saveTimers.delete(sessionId);}
   const revisionTimer=this.revisionPersistTimers.get(sessionId);
   if(revisionTimer!==undefined){clearTimeout(revisionTimer);this.revisionPersistTimers.delete(sessionId);}
   this.revisionAttempts.delete(sessionId);
   this.revisionLoaded.delete(sessionId);
   if(revisions){try{await revisions.remove(sessionId);}catch(error){this.options.report?.(error);}}
   this.questions.forget(sessionId);
   if(drafts){try{await this.enqueueDraftWrite(sessionId,async()=>{
    // The record is read before removal: the draft copies it names are about to be
    // unreachable, so they are reclaimed in the same step.
    const discarded=drafts.load(sessionId);
    await drafts.remove(sessionId);
    await this.reclaimDraftBytes(sessionId,discarded?.drafts??{},{});
   });}catch(error){this.options.report?.(error);}}
   if(projections){
    try{
     // Delete on the same lane as compaction and live saves so a queued job cannot
     // resurrect the record after removal.
     await this.enqueuePersist(sessionId,async()=>{await projections.remove(sessionId);});
    }catch(error){this.options.report?.(error);}
   }
  }
 }
 /** Drain queued draft writes before shutdown, like the projection flush. */
 private async flushQuestionDrafts():Promise<void>{
  await Promise.allSettled([...this.draftWrites.values()]);
 }
 observe(sessionId:string,event:unknown):void{
  if(this.disposed||this.forgottenSessions.has(sessionId))return;
  const promptTime=userPromptTime(event);if(promptTime!==undefined)this.clearInstructionPending(sessionId,promptTime);
  const acceptedEntry=instructionAcceptance(event);if(acceptedEntry!==undefined)this.resolveAcceptedInstruction(sessionId,acceptedEntry);
  const questionChanged=isEvent(event)?this.workMetrics.time('question-apply',()=>this.questions.apply(sessionId,event)):false;
  if(questionChanged){this.schedulePersist(sessionId);this.scheduleDraftPrune(sessionId);}
  const taskRelevant=this.locator.hasSession(sessionId);
  // The exceptional capture is the same ownership rule as the ordinary coordinator: a
  // conversation that does not own the current stage never captures a transition.
  const taskLocated=taskRelevant?this.locator.viewBySession(sessionId):undefined;
  // A retained request waits on native status: an answered approval, a cleared
  // question, or a settled prompt is the edge that lets the drain re-evaluate.
  // A held entry also waits on native status: the same edge lets the release pass look again.
  if(taskLocated?.task.heldEntry!==undefined){this.heldEntryReleasePass();if(isEvent(event)&&event.type==='turn/end'){const timer=setTimeout(()=>this.heldEntryReleasePass(),TURN_ADVANCE_SETTLE_MS*2);timer.unref?.();}}
  if(taskLocated?.task.pendingTransition?.coordination!==undefined){void this.dispatchPending().catch(error=>this.options.report?.(error));
   // A turn end is the clearance edge; settle before reading facts again.
   if(isEvent(event)&&event.type==='turn/end'){const timer=setTimeout(()=>{void this.dispatchPending().catch(error=>this.options.report?.(error));},TURN_ADVANCE_SETTLE_MS*2);timer.unref?.();}}
  // A turn end is the clearance edge; read facts after the native projection settles.
  if(taskLocated?.task.pendingTransition?.coordination!==undefined)void this.dispatchPending().catch(error=>this.options.report?.(error));
  // The exact native append is the confirmation edge for a pending release whose
  // instruction has already started a turn.
  if(taskLocated!==undefined)void this.confirmObservedReleases(taskLocated.hubId,sessionId).catch(error=>this.options.report?.(error));
  const owns=taskLocated!==undefined&&ownsStage(taskLocated.task,taskLocated.board.workflow,taskLocated.task.columnId,sessionId);
  if(taskRelevant&&!(owns&&this.exceptionalTurn.observe(sessionId,event)))this.turnAdvance.observe(sessionId,event);
  if(taskRelevant)this.attention.touch(sessionId);
  if(taskRelevant&&!questionChanged)this.markChanged();
 }
 /**
  * The messages the task's current entry holds for one conversation. While any remain, the
  * entry is a batch entry: its instruction and those handoffs retire together, so a prompt
  * or an unproven append never strands them.
  */
 private batchHandoffsFor(task:Task,sessionId:string):HeldMessage[]{
  if(task.stageEntry===undefined||task.stageEntry.columnId!==task.columnId)return [];
  return heldMessagesFor(task,task.columnId).filter(message=>addressedConversationId(task,message.agent)===sessionId);
 }
 private clearInstructionPending(sessionId:string,time:number):void{
  const located=this.locator.viewBySession(sessionId);const task=located?.task;const marker=task?.instructionPending;
  if(!located||!task||!marker||marker.columnId!==task.columnId||marker.enteredAt>time)return;
  // A batch entry waits for its instruction and handoffs together, not for any prompt.
  if(this.batchHandoffsFor(task,sessionId).length>0)return;
  void this.hubStore(located.hubId).transact(draft=>{const current=draft.tasks.find(value=>value.id===task.id);const pending=current?.instructionPending;if(!current||!pending||pending.columnId!==current.columnId||pending.enteredAt>time)return;delete current.instructionPending;}).catch(error=>this.options.report?.(error));
 }
 /** Resolve an entry whose instruction its conversation durably recorded, retiring its retry action. */
 private resolveAcceptedInstruction(sessionId:string,entryId:string):void{
  const located=this.locator.viewBySession(sessionId);const task=located?.task;const marker=task?.instructionPending;
  if(!located||!task||!marker||marker.columnId!==task.columnId||task.stageEntry?.id!==entryId)return;
  // The batch admission retires a batch entry once every handoff is durable; this observer
  // only answers for entries that carry nothing into their first step.
  if(this.batchHandoffsFor(task,sessionId).length>0)return;
  void this.hubStore(located.hubId).transact(draft=>{
   const current=draft.tasks.find(value=>value.id===task.id);const pending=current?.instructionPending;
   if(!current||!pending||current.instructionPending?.columnId!==current.columnId||current.stageEntry?.id!==entryId)return;
   delete current.instructionPending;
  }).catch(error=>this.options.report?.(error));
 }
 /**
  * Resolve an entry from durable state after a restart or a slow observation. A batch entry
  * retires only when the log records its instruction and every handoff for the conversation;
  * recorded handoffs are finalized here, and an unrecorded remainder keeps the entry
  * actionable so the existing stage action can finish it without duplicating anything.
  */
 private async reconcileTaskInstructionPending(taskId:string):Promise<void>{
  if(!this.options.history)return;
  const located=this.locator.viewByTask(taskId);if(!located)return;
  const task=located.task;const marker=task.instructionPending;if(!marker||marker.columnId!==task.columnId)return;
  const entryId=task.stageEntry?.id;
  let resolved=false;
  for(const sessionId of task.sessionIds){
   let events:readonly unknown[];
   try{events=await this.options.history(sessionId);}
   catch(error){this.options.report?.(error);continue;}
   const prompted=events.some(event=>{const time=userPromptTime(event);return time!==undefined&&time>=marker.enteredAt;});
   const instructionRecorded=entryId!==undefined&&events.some(event=>instructionAcceptance(event)===entryId);
   const addressed=this.batchHandoffsFor(task,sessionId);
   if(addressed.length===0){if(prompted||instructionRecorded){resolved=true;break;}continue;}
   if(!instructionRecorded)continue;
   const recorded=addressed.filter(message=>recordedHeldMessage(events,message.id));
   if(recorded.length>0)await this.finalizeHeldMessages(task.id,recorded.map(message=>message.id));
   if(recorded.length===addressed.length){resolved=true;break;}
  }
  if(resolved)await this.hubStore(located.hubId).transact(draft=>{const current=draft.tasks.find(value=>value.id===task.id);if(current?.instructionPending?.enteredAt===marker.enteredAt)delete current.instructionPending;});
 }
 /** The exact native delivery evidence for one queued attempt: the message identity
  * the adapter admitted, found either as an inbox insertion or as a displayed
  * message. Unreadable history is "unverified", never "absent".
  */
 /**
  * The exact native evidence for one stage-delivery identity. Only a durable append
  * proves the paragraph was shown; a queued inbox admission is still pending, and
  * unreadable history is unverified rather than absent.
  */
 /** Confirm any pending release whose exact native append this conversation just recorded. */
 private async confirmObservedReleases(hubId:string,sessionId:string):Promise<void>{
  const located=this.hubs.requireHub(hubId);
  const pending=(located.coordination?.releases??[]).filter(value=>(value.outcome==='pending'||value.outcome==='unconfirmed')&&value.requestId!==undefined&&value.sessionId===sessionId);
  if(pending.length===0)return;
  for(const release of pending){
   const evidence=await this.classifyStageDelivery(sessionId,release.requestId!);
   if(evidence!=='appended')continue;
   await this.hubs.hub(hubId).transact(draft=>{
    const current=(draft.coordination?.releases??[]).find(value=>value.id===release.id);
    // Revalidate the exact tuple in the write: a different entry, request, or session
    // must never settle this receipt, even if the event carried the same request id.
    if(current===undefined||current.outcome==='confirmed')return;
    if(current.taskId!==release.taskId||current.entryId!==release.entryId||current.requestId!==release.requestId||current.sessionId!==sessionId)return;
    settleCoordinationRelease(draft,release.id,'confirmed',sessionId);
    const task=draft.tasks.find(value=>value.id===current.taskId);
    const marker=task?.instructionPending;
    // Retire the retry affordance only for this exact current entry, and only once the
    // batch it may belong to owns nothing else for this conversation.
    if(task!==undefined&&task.stageEntry?.id===current.entryId&&marker?.columnId===current.columnId&&this.batchHandoffsFor(task,sessionId).length===0)delete task.instructionPending;
   });
  }
 }
 /** Confirm a release whose exact append survived a restart, without downgrading an
  * unreadable or still-queued delivery.
  */
 /** Reconcile every admitted, unresolved delivery receipt on this startup, even after
  * the stage marker and pending transition are gone. The exact stored session and
  * request identity are the only evidence; a missing one is left untouched rather
  * than borrowed from another tab or task.
  */
 private async reconcileStoredReleases():Promise<void>{
  for(const hub of this.hubs.hubViews()){
   for(const release of hub.coordination?.releases??[]){
    if((release.outcome!=='pending'&&release.outcome!=='unconfirmed')||release.requestId===undefined||release.sessionId===undefined)continue;
    const evidence=await this.classifyStageDelivery(release.sessionId,release.requestId);
    const outcome=evidence==='appended'?'confirmed':evidence==='queued'?'pending':'unconfirmed';
    if(outcome==='pending')continue;
    await this.hubs.hub(hub.id).transact(draft=>{
     const current=(draft.coordination?.releases??[]).find(value=>value.id===release.id);
     if(current===undefined||current.outcome==='confirmed')return;
     settleCoordinationRelease(draft,release.id,outcome,release.sessionId);
     // A proven absence is the only unconfirmed state that offers the explicit retry:
     // restore the entry marker, and the run reuses the pinned request identity.
     if(outcome==='unconfirmed'&&evidence==='absent'){
      const task=draft.tasks.find(value=>value.id===release.taskId);
      if(task!==undefined&&task.stageEntry!==undefined&&(release.entryId===undefined||task.stageEntry.id===release.entryId)&&task.columnId===release.columnId&&task.instructionPending===undefined){
       const entered=Date.parse(task.stageEntry.enteredAt);
       if(Number.isFinite(entered))task.instructionPending={columnId:release.columnId,enteredAt:entered};
      }
     }
    });
   }
  }
 }

 private async classifyStageDelivery(sessionId:string,requestId:string):Promise<'appended'|'queued'|'absent'|'unverified'>{
  let queued:boolean|undefined;
  try{queued=this.sessions.promptQueued?.(sessionId,requestId);}catch{queued=undefined;}
  if(this.options.history===undefined)return queued===true?'queued':'unverified';
  let events:readonly unknown[];
  try{events=await this.options.history(sessionId);}catch(error){this.options.report?.(error);return 'unverified';}
  const appended=events.flatMap(event=>{const value=event as {type?:unknown;data?:unknown};return value.type==='user/message'?[value.data]:[];});
  const seen=appended.some(message=>{const source=(message as {source?:{kind?:unknown;requestId?:unknown}}|null|undefined)?.source;return source?.kind===STAGE_INSTRUCTION_SOURCE_KIND&&source.requestId===requestId;});
  if(seen)return 'appended';
  return queued===true?'queued':queued===false?'absent':'unverified';
 }
 private async firstStartEvidence(task:HubTask,record:FirstStartRecord):Promise<{kind:'delivered';sessionId:string}|{kind:'absent'}|{kind:'unverified'}>{
  if(task.sessionIds.length===0)return {kind:'absent'};
  if(!this.options.history)return {kind:'unverified'};
  let unverified=false;
  for(const sessionId of task.sessionIds){
   let events:readonly unknown[];
   try{events=await this.options.history(sessionId);}
   catch(error){this.options.report?.(error);unverified=true;continue;}
   if(deliveryRecorded(events,STAGE_INSTRUCTION_SOURCE_KIND,record.deliveryId))return {kind:'delivered',sessionId};
  }
  return unverified?{kind:'unverified'}:{kind:'absent'};
 }
 /**
  * Settle a start that was still pending when this host last stopped. The attempt did
  * not survive the restart, so it is never resent blindly: only the exact native
  * delivery identity this attempt recorded can prove it was dispatched. Known absence
  * and unverifiable history are reported separately, and the replacement entry is
  * never touched.
  */
 private async reconcileFirstStart(taskId:string):Promise<void>{
  const located=this.locator.viewByTask(taskId);const record=located?.task.firstStart;
  if(!located||record===undefined||record.status!=='pending')return;
  const task=located.task;
  const entryCurrent=task.columnId===record.columnId&&task.instructionPending?.columnId===record.columnId&&task.instructionPending.enteredAt===record.enteredAt;
  const evidence=await this.firstStartEvidence(task,record);
  const at=new Date().toISOString();
  try{
   await this.hubStore(located.hubId).transact(draft=>{
    const current=draft.tasks.find(value=>value.id===task.id);if(current===undefined)return;
    const identity={columnId:record.columnId,enteredAt:record.enteredAt,instruction:record.instruction,deliveryId:record.deliveryId};
    if(evidence.kind==='delivered'){
     settleFirstStart(current,identity,{status:'dispatched',sessionId:evidence.sessionId},at);
     if(current.instructionPending?.columnId===record.columnId&&current.instructionPending.enteredAt===record.enteredAt&&this.batchHandoffsFor(current,evidence.sessionId).length===0)delete current.instructionPending;
     return;
    }
    const failure=evidence.kind==='unverified'
     ?{code:'START_UNVERIFIED',message:'The queued first start could not be verified because conversation history is unavailable. Check the conversation before running the instruction from the card.'}
     :entryCurrent
      ?{code:'START_INTERRUPTED',message:'The queued first start was interrupted before it was dispatched. Run the stage instruction from the card to start this task.'}
      :{code:'START_SUPERSEDED',message:'The stage entry or its instruction changed before the queued first start could dispatch. Run the current stage instruction from the card.'};
    settleFirstStart(current,identity,{status:'failed',error:failure},at);
   });
  }catch(error){this.options.report?.(error);}
 }
 activityChanged():void{if(this.disposed)return;this.attention.touch();this.markChanged();}
 /** The question-aware conversation facts shared by attention and scheduled archiving. */
 conversationFacts(sessionId:string):Promise<ConversationFacts>{return this.factsSource.read(sessionId);}
 /**
  * Re-observe one conversation and report its diagnosis with its artifact location.
  * It answers for any Session, not only a task conversation, so an ordinary DSH chat
  * can be rechecked; the location is read from metadata and never from the log body.
  */
 async sessionInspect(sessionId:string):Promise<SessionInspection>{
  let failure:unknown;
  try{await this.factsSource.read(sessionId);}catch(error){failure=error;}
  // A null observation means "it was observed". A read that failed for a reason this
  // plugin cannot classify proves nothing, so it is reported instead of being presented
  // as a recovered conversation; a known-bad record still answers for the conversation.
  const known=this.observations.get(sessionId)??classifySessionFailure(failure as {code?:unknown;message?:unknown}|undefined);
  if(known===null&&failure!==undefined)throw failure;
  const observation=known;
  const located=observation===null?undefined:await this.sessions.locate?.(sessionId);
  return {observation,...(located===undefined?{}:{location:located})};
 }
 /** Refuse the plugin's own writes into a conversation it cannot observe. */
 private assertObservableConversation(sessionId:string):void{
  const observation=this.observations.get(sessionId);
  if(observation===undefined)return;
  throw new KanbanError('SESSION_UNOBSERVABLE',observation.state==='missing'
   ?'The stored Session log for this conversation is missing, so nothing was sent. Start another conversation or restore the log.'
   :'The stored Session log for this conversation cannot be validated, so nothing was sent. Repair the log or start another conversation.');
 }
 /**
  * One task's native execution facts, aggregated over its OPEN conversations. With
  * `wait`, the read is durable and any conversation that cannot be read makes the
  * value unavailable; without it, only facts the host already resolved are used, so
  * a listing never waits on a cold native read. Neither mode reports a failure as
  * an idle task.
  */
 async taskActivity(task:TaskActivityScope,options:TaskActivityOptions={}):Promise<TaskActivity>{
  const sessionIds=openSessionIds({sessionIds:task.sessionIds,closedSessionIds:task.closedSessionIds??[]});
  if(sessionIds.length===0)return aggregateTaskActivity([]);
  try{
   if(options.wait!==true){const resolved=this.attention.resolved(sessionIds);const entries=sessionIds.flatMap(sessionId=>{const facts=resolved[sessionId];return facts===undefined?[]:[{sessionId,facts}];});return entries.length===sessionIds.length?aggregateTaskActivity(entries):{...aggregateTaskActivity(entries),available:false};}
   const entries=await Promise.all(sessionIds.map(async sessionId=>({sessionId,facts:await this.attention.readResolved(sessionId)})));
   if(entries.some(entry=>entry.facts===undefined))return UNAVAILABLE_TASK_ACTIVITY;
   return aggregateTaskActivity(entries.filter((entry):entry is {sessionId:string;facts:ConversationFacts}=>entry.facts!==undefined));
  }catch{return UNAVAILABLE_TASK_ACTIVITY;}
 }
 /** The in-flight reasons one board reports: persisted task state plus the facts only the host can read. */
 private async boardActivity(hubId:string,boardId:string):Promise<readonly string[]>{
  const hub=this.hubs.requireHub(hubId);
  const tasks=hub.tasks.filter(task=>task.boardId===boardId);
  const reasons=new Set<string>();
  for(const task of tasks)for(const reason of persistedStageActivity(task))reasons.add(reason);
  const sessionIds=[...new Set(tasks.flatMap(task=>task.sessionIds))];
  for(const sessionId of sessionIds){
   let facts:ConversationFacts;
   try{facts=await this.factsSource.read(sessionId);}
   catch{continue;}
   const conversation=conversationStageActivity(facts);
   if(conversation.length>0){for(const reason of conversation)reasons.add(reason);break;}
  }
  return [...reasons];
 }
 sessionActivity(sessionId?:string):void{if(this.disposed)return;if(sessionId!==undefined&&!this.locator.hasSession(sessionId))return;this.attention.touch(sessionId);this.markChanged();if(sessionId!==undefined){const task=this.locator.viewBySession(sessionId)?.task;if(task)this.scriptedRuntime?.wake(task.id);}else for(const {task} of this.locator.allViews())if(task.scripted?.result)this.scriptedRuntime?.wake(task.id);}
 /**
  * One snapshot request. Presentation projects only resolved facts and schedules the
  * rest; an explicit refresh awaits only the conversations it was asked to re-read.
  */
 async snapshot(request:SnapshotRequest={},mode:'full'|'cache'='full'):Promise<FullHostSnapshot>{
  const startedAt=performance.now();
  const tasks=this.attentionTasks();
  if(mode==='full'&&request.priorityTaskIds!==undefined&&request.priorityTaskIds.length>0){
   const wanted=new Set(request.priorityTaskIds);
   this.attention.prioritize(tasks.filter(task=>wanted.has(task.id)).flatMap(task=>task.sessionIds));
  }
  // The sequence belongs to this request: an older in-flight snapshot must not adopt a
  // newer revision just because it resolved later.
  let conversations:Record<string,ConversationFacts>;let sequence:number;
  if(mode==='cache'){sequence=this.sequence;conversations=this.attention.presentCache(tasks);}
  else if(request.refreshSessionIds!==undefined&&request.refreshSessionIds.length>0){sequence=++this.sequence;conversations=await this.attention.refresh(request.refreshSessionIds,tasks);}
  else{sequence=this.sequence;conversations=this.attention.present(tasks);}
  const parts=await this.assembler.assemble(conversations,{refreshAuth:request.refreshAuth===true,allowAuthRefresh:mode==='full'});
  const scheduleRuntime=this.scheduleRuntime?.runtime()??{};
  const scripted=this.scriptedSummaries();
  this.scheduleRetainedPrune();
  this.observations.prune(new Set(tasks.flatMap(task=>task.sessionIds)));
  const conversationObservations=this.observations.all();
  const published:FullHostSnapshot={...parts,sequence,scripted,...(Object.keys(conversationObservations).length===0?{}:{conversationObservations}),...(Object.keys(scheduleRuntime).length===0?{}:{scheduleRuntime}),...(this.retainedCheckouts.length===0?{}:{retainedCheckouts:this.retainedCheckouts.map(value=>({...value}))}),...(this.attachmentCleanupWarnings.length===0?{}:{attachmentCleanupWarnings:this.attachmentCleanupWarnings.map(value=>({...value}))})};
  const duration=performance.now()-startedAt;
  this.snapshotCost.record(duration);
  this.workMetrics.record('snapshot',duration);
  return published;
 }
 /** Recent snapshot assembly cost for diagnosis; it adds no copy and no I/O. */
 snapshotMetrics():SnapshotMetricsSummary{return this.snapshotCost.summary();}
 /** Event-loop delay, per-kind plugin work duration, and read_conversation counters; no copy and no I/O. */
 hostMetrics():HostMetricsSummary{return {eventLoopDelay:this.eventLoopDelay.summary(),work:this.workMetrics.summary(),readConversation:this.conversationReads.summary()};}
 /** Observe one conversation's deletion so caches keyed by its id can be dropped. */
 onConversationForgotten(listener:(sessionId:string)=>void):()=>void{this.conversationForgetListeners.add(listener);return()=>{this.conversationForgetListeners.delete(listener);};}
 /** Publish a new snapshot after publishing or authorization state changed outside a board command. */
 sharingChanged():void{this.assembler.invalidateAuth();this.assembler.invalidateSharing();this.markChanged();}
 /** Execute one publishing action, then reconcile automatic checks and return a fresh snapshot. */
 async sharingCommand(command:SharingCommand):Promise<FullHostSnapshot>{
  invariant(!this.disposed,'PLUGIN_DISPOSED','The Kanban plugin is shutting down.');
  if(isAuthorizationCommand(command)){
   const auth=this.options.sharingAuth;invariant(auth,'SHARING_UNAVAILABLE','Google Drive authorization is unavailable in this host.');
   await auth.command(command);
  }else{
   const sharing=this.options.sharing;invariant(sharing,'SHARING_UNAVAILABLE','Team settings are unavailable in this host.');
   await sharing.command(command);
  }
  this.options.scheduler?.sync();
  this.assembler.invalidateAuth();
  this.assembler.invalidateSharing();
  return this.snapshot({refreshAuth:true});
 }
 async branches(taskId:string):Promise<string[]>{const located=this.locatedTask(taskId);return this.git.branches(requireGitProject(located.project),located.task.sessionIds);}
 async worktreeDefault(taskId:string):Promise<WorktreeDefaults>{
  const located=this.locatedView(taskId);return this.worktreeDefaultsFor(located.task);
 }
 private async worktreeDefaultsFor(task:Readonly<HubTask>):Promise<WorktreeDefaults>{
  const located=this.locator.viewByTask(task.id);invariant(located,'TASK_NOT_FOUND','Task does not exist.');
  const project=requireGitProject(located.project);const basePath=this.hubs.settingsView().worktreeBasePath;const slug=taskTitleSlug(task.title);
  const branches=await this.git.branches(project,task.sessionIds);const occupied=new Set<string>();
  for(const other of this.locator.summaries()){
   if(other.worktreePath)occupied.add(other.worktreePath);
   for(const pathValue of other.unclaimedWorktreePaths)occupied.add(pathValue);
   if(other.operationAttemptPath)occupied.add(other.operationAttemptPath);
   if(other.pendingWorktreePath)occupied.add(other.pendingWorktreePath);
  }
  for(let index=1;index<=100;index++){
   const branchName=index===1?slug:slug+'-'+index;if(branches.includes(branchName))continue;
   const pathValue=defaultWorktreeDestination({gitRootPath:project.gitRootPath,basePath,branchName});
   if(!pathValue)return {kind:'unavailable',reason:{code:'INVALID_WORKTREE_PATH',message:'The task title cannot be converted into a usable worktree path.'}};
   if(occupied.has(pathValue)||await pathExists(pathValue))continue;
   return {kind:'derived',branchName,path:pathValue,...(project.defaultBranch===undefined?{}:{sourceBranch:project.defaultBranch})};
  }
  return {kind:'unavailable',reason:{code:'WORKTREE_NAME_UNAVAILABLE',message:'Could not derive an available worktree name from the task title.'}};
 }
 async detectProject(pathValue:string):Promise<ProjectLocation>{const probe=this.options.probe;invariant(probe,'PROJECT_PROBE_UNAVAILABLE','Project detection is unavailable in this host.');return probe.inspect(pathValue);}
 async localDrive(request:LocalDriveRequest):Promise<LocalDriveResult>{
  const discovery=this.options.localDrive;invariant(discovery,'SHARING_UNAVAILABLE','Google Drive discovery is unavailable in this host.');
  return request.action==='roots'
   ? {action:'roots',discovery:request.refresh===true?await discovery.refresh():await discovery.roots()}
   : {action:'list',page:await discovery.browse(request.path)};
 }
 async assertExecutionContext(sessionId:string):Promise<void>{
  const located=this.locator.viewBySession(sessionId);if(!located)return;const task=located.task;const project=located.project;
  this.assertProjectRelocation(project,'running this task');
  if(!isGitProject(project)){
   // Without a Git root the recorded directory cannot be re-derived; it must still be the project path or its retained checkout.
   const expected=task.effectiveCwd;
   invariant(expected===project.projectPath||(task.worktree!==null&&containsPath(task.worktree.path,expected)),'CONTEXT_MISMATCH','The active task directory is neither its configured project nor its retained checkout. Restore the expected context before running.');
   await this.sessions.validateDirectory(sessionId,expected);
   const latest=this.locator.viewBySession(sessionId);
   invariant(latest&&latest.hubId===located.hubId&&latest.task.projectId===task.projectId&&latest.project.projectPath===project.projectPath&&latest.task.sessionIds.includes(sessionId)&&latest.task.effectiveCwd===expected,'CONTEXT_CHANGED','The task context changed while execution was being validated. Review its directory before retrying.');
   return;
  }
  const gitProject=requireGitProject(project);
  const atBase=task.effectiveCwd===project.projectPath;const root=!atBase&&task.worktree?.status==='ready'?task.worktree.path:undefined;
  invariant(atBase||root!==undefined,'CONTEXT_MISMATCH','The active task directory is neither its configured project nor a ready worktree. Restore the expected context before running.');
  const expected=await this.git.projectDirectory(gitProject,root);
  invariant(expected===task.effectiveCwd,'CONTEXT_MISMATCH','The recorded task directory no longer matches its active project or worktree. Restore the expected context before running.');
  await this.sessions.validateDirectory(sessionId,expected);
  const latest=this.locator.viewBySession(sessionId);
  invariant(latest&&latest.hubId===located.hubId&&latest.task.projectId===task.projectId&&latest.project.projectPath===project.projectPath&&latest.project.gitRootPath===project.gitRootPath&&latest.task.sessionIds.includes(sessionId)&&latest.task.effectiveCwd===expected,'CONTEXT_CHANGED','The task context changed while execution was being validated. Review its directory before retrying.');
 }
 /**
  * Prepare the conversation a cross-card message lands in: the first open
  * conversation, or a first conversation created after the default worktree when
  * the task has none. The whole preparation is serialized so a concurrent user
  * action cannot create a second conversation.
  */
 prepareMessageConversation(taskId:string,admit?:()=>Promise<void>):Promise<TaskMessagePreparation>{return this.serial(()=>this.prepareMessageConversationNow(taskId,admit));}
 /** Write one message held for a later stage; idempotent per message identity. */
 holdMessage(taskId:string,message:HeldMessage):Promise<void>{return this.serial(async()=>{
  const located=this.locatedTask(taskId);
  await this.hubs.hub(located.hubId).transact(draft=>{
   const task=draft.tasks.find(value=>value.id===taskId);
   if(task===undefined)return;
   const board=draft.boards.find(value=>value.id===task.boardId);
   invariant(board!==undefined,'INVALID_TARGET','The task board no longer exists.');
   // The stage and the agent are validated against the live workflow, not the call site:
   // a concurrent edit can make the addressed stage or agent disappear.
   invariant(board.workflow.columns.some(column=>column.id===message.columnId),'STAGE_NOT_FOUND','The workflow no longer defines the stage this message waits for.');
   invariant(message.agent===undefined||agentFor(board.workflow,message.agent)!==undefined,'AGENT_NOT_FOUND','The workflow no longer declares the agent this message is for.');
   if(wasReleased(task,message.id))return;
   if((task.heldMessages??[]).some(entry=>entry.id===message.id))return;
   invariant(addHeldMessage(task,message),'HELD_MESSAGE_LIMIT','This task already holds the maximum number of messages for later stages.');
  });
 });}
 /** The sending task's agent conversation, created with its preset and model when missing. */
 async conversationForAgent(taskId:string,agent:string,admit?:()=>Promise<void>):Promise<string>{return (await this.prepareAgentMessageConversation(taskId,agent,admit)).sessionId;}
 prepareAgentMessageConversation(taskId:string,agent:string,admit?:()=>Promise<void>):Promise<TaskMessagePreparation>{return this.serial(()=>this.prepareAgentConversationNow(taskId,agent,undefined,{forMessage:true,...(admit===undefined?{}:{admit})}));}
 private async prepareMessageConversationNow(taskId:string,admit?:()=>Promise<void>):Promise<TaskMessagePreparation>{
  const located=this.locatedTask(taskId);const existing=mainConversationId(located.task);
  if(existing!==undefined)return {sessionId:existing,createdConversation:false};
  const createdWorktree=await this.prepareMessageWorktree(located,admit);
  // A concurrent path may have created a conversation while the worktree was prepared.
  const reopened=mainConversationId(this.locatedTask(taskId).task);
  if(reopened!==undefined)return {sessionId:reopened,createdConversation:false,...(createdWorktree===undefined?{}:{createdWorktree})};
  const sessionId=(await this.createConversationNow(taskId,{ensureFirst:true,...(admit===undefined?{}:{admit})})).sessionId;
  return {sessionId,createdConversation:true,...(createdWorktree===undefined?{}:{createdWorktree})};
 }
 /** Apply the same non-interactive checkout policy for main and specialist messages. */
 private async prepareMessageWorktree(located:LocatedTask,admit?:()=>Promise<void>):Promise<TaskMessagePreparation['createdWorktree']>{
  const decision=worktreeDecision(located.task,located.project);
  invariant(decision!=='blocked','WORKTREE_BINDING_UNRESOLVED','Resolve the worktree binding in the Git section before messaging this task.');
  let createdWorktree:{path:string;branch:string}|undefined;
  if(decision==='create-default'){
   const defaults=await this.worktreeDefaultsFor(located.task);
   if(defaults.kind==='unavailable')throw new KanbanError(defaults.reason.code,defaults.reason.message,defaults.reason.details);
   await this.worktrees.request(located.task.id,{kind:'create',mode:'new',path:defaults.path,branchName:defaults.branchName,...(defaults.sourceBranch===undefined?{}:{sourceBranch:defaults.sourceBranch})},admit===undefined?{}:{admit});
   const current=this.locatedTask(located.task.id);
   createdWorktree=current.task.worktree?{path:current.task.worktree.path,branch:current.task.worktree.branch}:{path:defaults.path,branch:defaults.branchName};
  }
  return createdWorktree;
 }
 /** The visible native workspace of one Hub project, provisioned on demand. */
 async ensureProjectWorkspace(hubId:string,projectId:string):Promise<string|undefined>{
  const project=this.hubStore(hubId).requireProject(projectId);
  return this.workspaceCoordinator?.ensureProject(hubId,project);
 }
 private async settings(input:BoardSettings,expectedRevision?:number):Promise<BoardSettings>{
  // One shared shape rule keeps the command path and the domain normalizer from diverging.
  const normalized=operations.normalizeSettings(input);const base=normalized.worktreeBasePath;
  if(base===undefined)return this.hubs.saveSettings({},expectedRevision);
  let resolved:string;try{resolved=await realpath(base);}catch{throw new KanbanError('INVALID_WORKTREE_BASE_PATH','Worktree base path must be an existing directory.',{path:base});}
  invariant((await stat(resolved)).isDirectory(),'INVALID_WORKTREE_BASE_PATH','Worktree base path must be an existing directory.');
  return this.hubs.saveSettings({worktreeBasePath:resolved},expectedRevision);
 }
 private async project(input:ProjectInput):Promise<ProjectInput>{
  invariant(input.gitRootPath===undefined||typeof input.gitRootPath==='string','INVALID_INPUT','Git root must be text.');
  // One canonical resolution validates shape, existence, and alias resolution; the probe
  // decides the Git association instead of repeating the path checks.
  const projectPath=await resolveCanonicalPath(input.projectPath);
  invariant((await stat(projectPath)).isDirectory(),'INVALID_PROJECT_PATH','The project path must be an existing directory.');
  const requestedGitRoot=typeof input.gitRootPath==='string'&&input.gitRootPath.trim()?input.gitRootPath.trim():undefined;
  if(requestedGitRoot===undefined){const {gitRootPath:_gitRootPath,...rest}=input;return {...rest,projectPath};}
  const gitRootPath=await resolveCanonicalPath(requestedGitRoot);
  invariant((await stat(gitRootPath)).isDirectory(),'INVALID_PROJECT_PATH','The Git root must be an existing directory.');
  const relative=path.relative(gitRootPath,projectPath);
  invariant(relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)),'INVALID_PROJECT_PATH','Project path must be inside its configured Git root.');
  const probe=this.options.probe;
  invariant(probe,'PROJECT_PROBE_UNAVAILABLE','Project detection is unavailable in this host.');
  const location=await probe.inspect(projectPath);
  if(location.kind!=='git')throw new KanbanError('INVALID_GIT_ROOT','The project path is not inside a Git repository.',{path:projectPath});
  if(location.gitRootPath!==gitRootPath)throw new KanbanError('INVALID_GIT_ROOT','The Git root must be the repository top-level directory.',{configured:gitRootPath,actual:location.gitRootPath});
  return {...input,projectPath,gitRootPath};
 }
 private assertContext(taskId:string):void{const task=this.locatedTask(taskId).task;invariant(!task.operation,'CONTEXT_OPERATION_PENDING','Resolve the task context operation before admitting another conversation or execution.');}
 /** A recorded project relocation owns every directory-changing action in its project. */
 private assertProjectRelocation(project:Project,action:string):void{invariant(!project.operation,'PROJECT_RELOCATING','Resolve the project relocation before '+action+'.');}
 /**
  * Put a new conversation on the model its board chose. A board default is a
  * convenience and never a gate: whatever the host answers, the conversation
  * someone asked for is still created, and the outcome rides on the receipt so
  * the client can say which model it actually starts on.
  */
 private async applyBoardDefaultModel(board:Board,sessionId:string,admit?:()=>Promise<void>):Promise<ConversationModelOutcome|undefined>{
  const models=this.options.models;
  const requested=resolveTaskConversationModel({boardModel:effectiveBoardModel(board.workflow)});
  if(models===undefined||requested===undefined)return undefined;
  try{
   const outcome=await (admit===undefined?models.apply(sessionId,requested):models.apply(sessionId,requested,admit));
   return {requested,applied:outcome.applied,...(outcome.applied?{}:{reason:outcome.reason,...(outcome.inUse===undefined?{}:{inUse:outcome.inUse})})};
  }catch(error){
   if(admit!==undefined)throw error;
   // The port reports every host refusal as an outcome, so this is a defect guard and
   // not a policy branch. Whatever it is, the conversation someone asked for is
   // still created and the fallback is still reported.
   this.options.report?.(error);
   return {requested,applied:false,reason:'failed'};
  }
 }

 /** The task file surface, or a refusal when this host wired none. */
 private taskAttachmentService():TaskAttachments{
  if(this.attachmentsService===undefined)throw new KanbanError('ATTACHMENTS_UNAVAILABLE','Task attachments are unavailable in this host.');
  return this.attachmentsService;
 }
 /** The answer-file surface, or a refusal when this host wired none. */
 private questionAttachmentService():QuestionAttachments{
  if(this.answerAttachmentsService===undefined)throw new KanbanError('ATTACHMENTS_UNAVAILABLE','Answer files are unavailable in this host.');
  return this.answerAttachmentsService;
 }
 /** Allocate the identity a task about to be created will keep. */
 private allocateTaskId(store:HubStore):string{
  const existing=new Set(store.snapshot().tasks.map(task=>task.id));
  for(let attempt=0;attempt<8;attempt++){
   const candidate=this.hubs.operationDeps().id();
   if(!existing.has(candidate))return candidate;
  }
  throw new KanbanError('ID_COLLISION','Could not allocate a unique task identifier.');
 }
 /**
  * Store resolved sources and record them on the task, rolling the bytes back when the
  * record cannot be written. The caller already holds the command lane, so this never
  * re-enters it: nesting the lane deadlocks the writer waiting for the outer turn.
  */
 private async recordTaskAttachments(hubId:string,taskId:string,service:TaskAttachments,sources:readonly {name:string;origin:'path'|'upload'|'clipboard';data:Uint8Array}[]):Promise<HubTask>{
  const store=this.hubStore(hubId);
  invariant(store.requireTask(taskId).operation===null,'TASK_BUSY','Resolve the task operation before changing its files.');
  const written=await service.storeAll(taskId,sources);
  try{return await store.addTaskAttachments(taskId,written);}
  catch(error){await service.removeAll(taskId,written).catch(cleanup=>this.options.report?.(cleanup));throw error;}
 }
 /** Add files to an existing task from absolute host paths. */
 async addTaskAttachments(hubId:string,taskId:string,paths:readonly string[]):Promise<HubTask>{
  invariant(paths.length>0,'INVALID_INPUT','Provide at least one attachment path.');
  const sources=await TaskAttachments.resolvePaths(paths);
  return this.recordTaskAttachments(hubId,taskId,this.taskAttachmentService(),sources);
 }
 /** Add attachments supplied as bytes from the browser, keeping the caller's order. */
 async addTaskAttachmentBytes(hubId:string,taskId:string,uploads:readonly {name:string;origin:'upload'|'clipboard';data:string}[]):Promise<HubTask>{
  invariant(uploads.length>0,'INVALID_INPUT','Provide at least one attachment.');
  const sources=uploads.map(upload=>({name:upload.name,origin:upload.origin,data:new Uint8Array(Buffer.from(upload.data,'base64'))}));
  return this.recordTaskAttachments(hubId,taskId,this.taskAttachmentService(),sources);
 }
 /** Remove one attachment from a task, deleting its bytes. */
 async removeTaskAttachment(hubId:string,taskId:string,attachmentId:string,confirmed:boolean):Promise<HubTask>{
  const service=this.taskAttachmentService();
  const store=this.hubStore(hubId);
  const task=store.requireTask(taskId);
  invariant(task.operation===null,'TASK_BUSY','Resolve the task operation before changing its files.');
  assertAttachmentRemoval(task,attachmentId,confirmed);
  // Bytes first, record second: a failed unlink leaves the record naming a file the
  // person can still retry, while dropping the record first would hide it forever.
  const removed=requireTaskAttachment(store.snapshot(),taskId,attachmentId);
  await service.removeBytes(taskId,removed);
  await store.removeTaskAttachment(taskId,attachmentId);
  return store.requireTask(taskId);
 }
 /**
  * Read one attachment's exact bytes for the browser.
  *
  * @param hubId - the Hub, when the caller knows it.
  * @param taskId - the owning task.
  * @param attachmentId - the recorded identity.
  */
 async readTaskAttachment(hubId:string|undefined,taskId:string,attachmentId:string):Promise<ReadTaskAttachment>{
  const resolved=hubId??this.locator.viewByTask(taskId)?.hubId;
  invariant(resolved!==undefined,'TASK_NOT_FOUND','The task does not exist.');
  return this.taskAttachmentService().read(resolved,taskId,attachmentId);
 }
 /** Store one draft answer file for a conversation and return the reference the draft keeps. */
 async saveQuestionAttachment(sessionId:string,name:string,data:string):Promise<{id:string;name:string;bytes:number}>{
  return this.questionAttachmentService().save(sessionId,{name,data:new Uint8Array(Buffer.from(data,'base64'))},randomUUID());
 }
 /**
  * Read one draft answer file back, so a restored draft can still deliver it. The caller
  * supplies only the identity it was given; the name and the length come from the object
  * on disk, so a tampered reference cannot relabel a file.
  */
 async readQuestionAttachment(sessionId:string,reference:{id:string}):Promise<{name:string;data:string}>{
  invariant(typeof reference?.id==='string'&&reference.id.length>0,'INVALID_INPUT','An answer file reference is required.');
  const read=await this.questionAttachmentService().read(sessionId,reference);
  return {name:read.name,data:Buffer.from(read.data).toString('base64')};
 }
 /** Clean up a provisional copy, without deleting a file still linked by a saved draft. */
 async removeQuestionAttachment(sessionId:string,reference:{id:string}):Promise<void>{
  invariant(typeof reference?.id==='string'&&reference.id.length>0,'INVALID_INPUT','An answer file reference is required.');
  await this.enqueueDraftWrite(sessionId,async()=>{
   const drafts=this.options.questionDraftStore?.load(sessionId)?.drafts;
   if(this.draftAttachmentIds(Object.values(drafts??{})).has(reference.id))return;
   await this.questionAttachmentService().remove(sessionId,reference);
  });
 }
 /** The readable host path of every attachment one task holds, for its task context. */
 taskAttachmentPaths(task:Task):Array<{attachment:TaskAttachment;path:string}>{
  const service=this.attachmentsService;
  if(service===undefined)return [];
  return taskAttachments(task).map(attachment=>({attachment,path:service.pathOf(task.id,attachment)}));
 }
 /** The attachment records one task carries. */
 taskAttachmentsOf(task:Task):readonly TaskAttachment[]{
  return taskAttachments(task);
 }
 /**
  * Delete every stored object of a task that its committed record no longer names. The
  * record is the authority, so sweeping both deletes a removed file and repairs an unlink
  * that failed earlier. A failure is reported and, when it matters, shown on the board.
  *
  * @param taskId - the task whose objects are reconciled with its record.
  * @param announce - whether a failure deserves a person-facing warning.
  */
 private async sweepTaskAttachments(taskId:string,announce:boolean):Promise<void>{
  const store=this.options.taskAttachments;
  if(store===undefined)return;
  const task=this.locator.viewByTask(taskId)?.task;
  if(task===undefined)return;
  try{await store.removeUnreferenced(taskId,new Set(taskAttachments(task).map(attachment=>attachment.id)));}
  catch(error){
   this.options.report?.(error);
   if(!announce)return;
   const message=error instanceof Error?error.message:String(error);
   this.attachmentCleanupWarnings.push({taskId,taskTitle:task.title,message:'The files of "'+task.title+'" could not be fully reconciled on disk: '+message});
   if(this.attachmentCleanupWarnings.length>20)this.attachmentCleanupWarnings.shift();
   this.markChanged();
  }
 }
 /**
  * Delete a deleted task's attachment bytes. The record is already gone, so a failure
  * never resurrects it; the warning names the task so the person can inspect the folder.
  */
 private async removeTaskAttachmentFiles(task:Task):Promise<void>{
  const service=this.attachmentsService;
  if(service===undefined)return;
  const failure=await service.removeTaskFiles(task.id);
  if(failure===undefined)return;
  this.attachmentCleanupWarnings.push({taskId:task.id,taskTitle:task.title,message:'The files of "'+task.title+'" could not be deleted from disk: '+failure.message});
  if(this.attachmentCleanupWarnings.length>20)this.attachmentCleanupWarnings.shift();
  this.markChanged();
  this.options.report?.(failure);
 }
 /** Do not re-link a deleted copy when a delayed write arrives after cleanup. */
 private async dropUnavailableDraftLinks(sessionId:string,before:QuestionDraftContent|undefined,after:QuestionDraftContent):Promise<QuestionDraftContent>{
  const store=this.options.answerAttachments;
  if(store===undefined)return after;
  const known=this.draftAttachmentIds(before?[before]:[]);
  const added=[...this.draftAttachmentIds([after])].filter(id=>!known.has(id));
  if(added.length===0)return after;
  const available=await store.existingIds(sessionId,added);
  if(available.size===added.length)return after;
  const keep=(id:string)=>known.has(id)||available.has(id);
  const {pageAttachments,roundAttachments,attachmentOrder,...rest}=after;
  const pages=Object.entries(pageAttachments??{}).map(([id,files])=>[id,files.filter(file=>keep(file.id))] as const).filter(([,files])=>files.length>0);
  const files=(roundAttachments??[]).filter(file=>keep(file.id));
  const order=(attachmentOrder??[]).filter(keep);
  return {...rest,...(pages.length?{pageAttachments:Object.fromEntries(pages)}:{}),...(files.length?{roundAttachments:files}:{}),...(order.length?{attachmentOrder:order}:{})};
 }
 private draftAttachmentIds(drafts:Iterable<QuestionDraftContent>):Set<string>{
  const ids=new Set<string>();
  for(const draft of drafts){
   for(const attachments of Object.values(draft.pageAttachments??{}))for(const attachment of attachments)ids.add(attachment.id);
   for(const attachment of draft.roundAttachments??[])ids.add(attachment.id);
  }
  return ids;
 }
 /**
  * Delete every stored answer-file object the surviving drafts no longer name. A draft
  * record and its bytes have independent lifetimes, so pruning the record alone would
  * leave a discarded answer on disk indefinitely.
  *
  * @param sessionId - the conversation whose drafts were just written.
  * @param drafts - the drafts that survived the write.
  */
 private async reclaimDraftBytes(sessionId:string,before:Readonly<Record<string,StoredQuestionDraft>>,after:Readonly<Record<string,StoredQuestionDraft>>):Promise<void>{
  const store=this.options.answerAttachments;
  if(store===undefined)return;
  // Only identities named by a DISCARDED record are removed, never everything the
  // surviving records omit: a file attached a moment ago is stored before its debounced
  // draft write records it, so a keep-set sweep could delete a live upload.
  const surviving=this.draftAttachmentIds(Object.values(after));
  const discarded=[...this.draftAttachmentIds(Object.values(before))].filter(id=>!surviving.has(id));
  if(discarded.length===0)return;
  try{await store.removeIds(sessionId,discarded);}
  catch(error){this.options.report?.(error);}
 }
 private serial<T>(run:()=>Promise<T>):Promise<T>{const result=this.commandTail.then(run);this.commandTail=result.then(()=>undefined,()=>undefined);return result;}
 createConversation(taskId:string,options:{ensureFirst?:boolean}={}):Promise<string>{return this.serial(async()=>(await this.createConversationNow(taskId,options)).sessionId);}
 /**
  * Put a new conversation on the agent preset its board chose. A board default is
  * a convenience and never a gate: whatever the host answers, the conversation
  * someone asked for is still created, and the outcome rides on the receipt so
  * the client can say which preset it actually starts on.
  */
 /**
  * Apply the board's MCP tool policy to the conversation agent. The board already
  * owns the conversation, so the policy can read it; a failure is reported and
  * never fails the conversation someone asked for.
  */
 private async applyBoardToolPolicy(sessionId:string):Promise<void>{
  const tools=this.options.tools;
  if(tools===undefined)return;
  try{await tools.apply(sessionId);}catch(error){this.options.report?.(error);}
 }
 private async applyBoardDefaultPreset(board:Board,sessionId:string,admit?:()=>Promise<void>):Promise<ConversationPresetOutcome|undefined>{
  const presets=this.options.presets;
  const requested=effectiveBoardPreset(board).preset;
  if(requested===undefined)return undefined;
  if(presets===undefined)return {requested,applied:false,reason:'unsupported'};
  try{
   const outcome=await (admit===undefined?presets.apply(sessionId,requested):presets.apply(sessionId,requested,admit));
   return {requested,...outcome};
  }catch(error){
   if(admit!==undefined)throw error;
   // The port reports every host refusal as an outcome, so this is a defect guard and
   // not a policy branch. Whatever it is, the conversation someone asked for is
   // still created and the fallback is still reported.
   this.options.report?.(error);
   return {requested,applied:false,reason:'failed'};
  }
 }
 private async createConversationNow(taskId:string,options:{allowUndecided?:boolean;ensureFirst?:boolean;agent?:WorkflowAgent;columnId?:string;outsideLane?:boolean;admit?:()=>Promise<void>}={}):Promise<CreatedConversation>{
  this.assertContext(taskId);let located=this.locatedTask(taskId);const store=this.hubs.hub(located.hubId);let before=located.task;const project=located.project;
  this.assertProjectRelocation(project,'creating a conversation');
  // A first-start request queued behind a message preparation must reuse the
  // conversation that preparation created; an explicit plus action never sets this.
  // An agent conversation is never the main one, so it never joins that reuse.
  if(options.ensureFirst===true&&options.agent===undefined){const existing=mainConversationId(before);if(existing!==undefined)return {sessionId:existing};}
  invariant(!(options.allowUndecided===true&&before.sessionIds.length===0&&unresolvedWorktreeBinding(before,project)),'WORKTREE_BINDING_UNRESOLVED','Resolve the worktree binding in the Git section before starting the first conversation.');
  invariant(options.allowUndecided===true||!requiresWorktreeDecision(before,project),'WORKTREE_DECISION_REQUIRED','Choose whether to create a worktree or continue in the base project before starting the first conversation.');
  // A project whose policy always creates a worktree resolves that choice itself, so an
  // explicit first conversation cannot silently run in the base project and strand the
  // task without the worktree its policy promises.
  let createdWorktree:TaskMessagePreparation['createdWorktree'];
  if(worktreePolicy(project)==='always'&&before.sessionIds.length===0&&createsDefaultWorktree(before,project)){
   const defaults=await this.worktreeDefaultsFor(before);
   if(defaults.kind==='unavailable')throw new KanbanError(defaults.reason.code,defaults.reason.message,defaults.reason.details);
   await this.worktrees.request(taskId,{kind:'create',mode:'new',path:defaults.path,branchName:defaults.branchName,...(defaults.sourceBranch===undefined?{}:{sourceBranch:defaults.sourceBranch})},options.admit===undefined?{}:{admit:options.admit});
   located=this.locatedTask(taskId);before=located.task;
   if(before.worktree!==null)createdWorktree={path:before.worktree.path,branch:before.worktree.branch};
  }
  const projectDirectory=requireProjectPath(project);
  await options.admit?.();
  const workspaceId=await this.workspaceCoordinator?.ensureTaskWorkspace(located.hubId,before,project,options.admit);
  await options.admit?.();
  const id=await this.sessions.create(projectDirectory,workspaceId,options.admit);
  try{
   await options.admit?.();
   if(before.effectiveCwd!==projectDirectory){
    if(options.admit===undefined)await this.sessions.setDirectory(id,before.effectiveCwd);
    else await this.sessions.setDirectory(id,before.effectiveCwd,undefined,options.admit);
   }
   const agent=options.agent;
   // The conversation's name is its tab title, set before it can be read: the agent's
   // for a specialist, the authored main agent's for the main conversation.
   const title=agent===undefined?authoredMainAgent(located.board.workflow)?.name:agent.name;
   if(title!==undefined&&this.sessions.title!==undefined){
    const admit=options.admit;
    let admissionRefused=false;
    try{
     if(admit===undefined)await this.sessions.title(id,title);
     else await this.sessions.title(id,title,async()=>{
      try{await admit();}catch(error){admissionRefused=true;throw error;}
     });
    }catch(error){if(admissionRefused)throw error;this.options.report?.(error);}
   }
   // The preset recomposes the Agent, so it is selected before the model, which is a
   // per-session selection applied afterwards.
   await options.admit?.();
   const preset=agent===undefined?await this.applyBoardDefaultPreset(located.board,id,options.admit):await this.applyAgentPreset(agent,id,options.admit);
   await options.admit?.();
   const model=agent===undefined?await this.applyBoardDefaultModel(located.board,id,options.admit):await this.applyAgentModel(located.board,agent,id,options.admit);
   // The commit arbitrates ensure-first reuse: another path may have opened the main
   // conversation while this native session was being created. Only the persisted
   // winner is messaged; a speculative loser is archived, never persisted.
   const commit=async():Promise<{winner?:string}>=>{
    this.assertContext(taskId);const current=store.requireTask(taskId);invariant(current.effectiveCwd===before.effectiveCwd,'CONTEXT_CHANGED','Task directory changed while the conversation was being created.');
    if(options.ensureFirst===true&&agent===undefined){const winner=mainConversationId(current);if(winner!==undefined)return {winner};}
    // The binding and the route it fell back from are one durable record, written with
    // the attachment; the card and the instruction read it instead of a second field.
    const fallback=agent!==undefined&&model!==undefined&&!model.applied?{requested:model.requested,...(model.inUse===undefined?{}:{inUse:model.inUse})}:undefined;
    await store.addSession(taskId,id,undefined,agent?.id,fallback,options.admit);return {};
   };
   const committed=options.outsideLane===true?await this.serial(commit):await commit();
   if(committed.winner!==undefined){
    try{await this.sessions.archive(id);}catch(archiveError){this.options.report?.(archiveError);}
    return {sessionId:committed.winner};
   }
   await this.applyBoardToolPolicy(id);
   return {...(preset===undefined?{}:{preset}),...(model===undefined?{}:{model}),...(createdWorktree===undefined?{}:{createdWorktree}),sessionId:id};}
  catch(error){
   // A creation that failed after the session existed leaves no task reference: the
   // native conversation is archived and the id and binding are rolled back.
   try{await this.sessions.archive(id);}catch(archiveError){this.options.report?.(archiveError);}
   try{await store.transact(draft=>{const task=draft.tasks.find(value=>value.id===taskId);if(!task)return;
    const at=task.sessionIds.indexOf(id);if(at>=0)task.sessionIds.splice(at,1);
    const closed=task.closedSessionIds.indexOf(id);if(closed>=0)task.closedSessionIds.splice(closed,1);
    if(task.sessionRoles!==undefined){delete task.sessionRoles[id];if(Object.keys(task.sessionRoles).length===0)delete task.sessionRoles;}
   });}catch(cleanupError){this.options.report?.(cleanupError);}
   throw error;}
 }
 /**
  * Select the preset a stage's agent declares. A preset the host does not offer is a
  * refusal, not a fallback: the conversation is archived and the entry is held, so the
  * stage never runs on an agent nobody chose.
  */
 private async applyAgentPreset(agent:WorkflowAgent,sessionId:string,admit?:()=>Promise<void>):Promise<ConversationPresetOutcome|undefined>{
  const requested=agent.preset;
  if(requested===undefined)return undefined;
  const presets=this.options.presets;
  if(presets===undefined)throw new KanbanError('AGENT_PRESET_UNAVAILABLE','The agent preset cannot be selected in this host.',{agent:agent.id,preset:requested});
  const outcome=await (admit===undefined?presets.apply(sessionId,requested):presets.apply(sessionId,requested,admit));
  if(!outcome.applied)throw new KanbanError('AGENT_PRESET_UNAVAILABLE','The stage agent preset is not available on this host.',{agent:agent.id,preset:requested,reason:outcome.reason});
  return {requested,applied:true};
 }
 /**
  * Put an agent conversation on its model: the agent's route, then the main agent's
  * route, then the deployment default. The fallback is recorded on the task so the card
  * and the stage instruction can report it.
  */
 private async applyAgentModel(board:Board,agent:WorkflowAgent,sessionId:string,admit?:()=>Promise<void>):Promise<ConversationModelOutcome|undefined>{
  const models=this.options.models;
  if(models===undefined)return undefined;
  const mainModel=effectiveBoardModel(board.workflow);
  const requested=agent.model??mainModel;
  if(requested===undefined)return undefined;
  try{
   const primary=await (admit===undefined?models.apply(sessionId,requested):models.apply(sessionId,requested,admit));
   if(primary.applied)return {requested,applied:true};
   if(agent.model!==undefined&&mainModel!==undefined){
    await admit?.();
    const fallback=await (admit===undefined?models.apply(sessionId,mainModel):models.apply(sessionId,mainModel,admit));
    if(fallback.applied)return {requested,applied:false,reason:primary.reason,inUse:mainModel};
   }
   return {requested,applied:false,reason:primary.reason,...(primary.inUse===undefined?{}:{inUse:primary.inUse})};
  }catch(error){if(admit!==undefined)throw error;this.options.report?.(error);return {requested,applied:false,reason:'failed'};}
 }
 /** Hold one stage entry because its agent preset is unavailable, without pausing auto mode. */
 private async recordAgentPresetHold(taskId:string,columnId:string,agent:WorkflowAgent):Promise<void>{
  const located=this.locatedTask(taskId);
  await this.hubs.hub(located.hubId).transact(draft=>{
   const task=draft.tasks.find(value=>value.id===taskId);const marker=task?.instructionPending;
   if(!task||!marker||marker.columnId!==columnId)return;
   marker.hold={code:'agent-preset-unavailable',agent:agent.id,...(agent.preset===undefined?{}:{preset:agent.preset})};
  });
 }
 /**
  * The conversation a stage's instruction is delivered to: the declared agent's
  * conversation, created with its preset and model on first use, or the main
  * conversation when the stage names no agent. A closed agent conversation is reopened
  * rather than replaced, so its history survives the close.
  */
 private async ensureStageConversation(taskId:string,columnId:string,options:{allowUndecided?:boolean;outsideLane?:boolean}={}):Promise<string>{
  const located=this.locatedTask(taskId);
  const agent=stageAgent(located.board.workflow,columnId);
  if(agent===undefined)return this.ensureMainConversation(taskId,options);
  return this.ensureAgentConversation(taskId,agent.id,columnId,options);
 }
 /**
  * The conversation a first execution creates for one stage: the stage owner's existing
  * conversation, a closed one reopened, or a new conversation on the agent's preset and
  * model. It never creates a second conversation beside that owner, so a first execution
  * in an agent stage leaves no empty main conversation behind. A stage without an agent
  * keeps the main path, including its ensure-first arbitration.
  */
 private async createStageConversationNow(taskId:string,columnId:string):Promise<CreatedConversation>{
  const located=this.locatedTask(taskId);
  invariant(located.board.workflow.columns.some(column=>column.id===columnId),'STAGE_NOT_FOUND','The workflow does not define the requested stage.');
  // The command carries the stage the caller prepared for. A task that moved since then
  // must not get a conversation for a stage it just left, and a request that was not
  // prepared for the current entry is abandoned rather than silently prepared again.
  invariant(located.task.columnId===columnId,'PREPARATION_ABANDONED','The stage entry changed before the first conversation could be created.');
  const agent=stageAgent(located.board.workflow,columnId);
  if(agent===undefined)return this.createConversationNow(taskId,{ensureFirst:true});
  const open=agentConversationId(located.task,agent.id);
  if(open!==undefined)return {sessionId:open};
  const closed=located.task.sessionIds.find(sessionId=>located.task.closedSessionIds.includes(sessionId)&&conversationAgent(located.task,sessionId)===agent.id);
  if(closed!==undefined){await this.hubs.hub(located.hubId).reopenSession(taskId,closed);return {sessionId:closed};}
  try{
   // The worktree answer belongs to the preparation that asked for this stage, so the
   // agent branch enforces the same decision guard as the main branch instead of
   // creating in the base project behind a decision the person never made.
   return await this.createConversationNow(taskId,{agent,columnId});
  }catch(error){
   // The stage entry is already held by the same condition, so the card names the
   // missing preset instead of reporting a conversation that was never created.
   if(error instanceof KanbanError&&error.code==='AGENT_PRESET_UNAVAILABLE')await this.recordAgentPresetHold(taskId,columnId,agent);
   throw error;
  }
 }
 /** The main conversation, created for the board's main agent when none is open. */
 private async ensureMainConversation(taskId:string,options:{outsideLane?:boolean}={}):Promise<string>{
  const located=this.locatedTask(taskId);
  const main=mainConversationId(located.task);
  if(main!==undefined)return main;
  // This path wants the one main conversation: asking the commit to arbitrate reuse
  // keeps a concurrent ensure-first from leaving two main sessions associated.
  return (await this.createConversationNow(taskId,{allowUndecided:true,ensureFirst:true,...(options.outsideLane===true?{outsideLane:true}:{})})).sessionId;
 }
 /** One agent's conversation, created with the agent's preset and model when missing. */
 private async ensureAgentConversation(taskId:string,agentId:string,columnId?:string,options:{outsideLane?:boolean;admit?:()=>Promise<void>}={}):Promise<string>{
  return (await this.prepareAgentConversationNow(taskId,agentId,columnId,options)).sessionId;
 }
 private async prepareAgentConversationNow(taskId:string,agentId:string,columnId?:string,options:{outsideLane?:boolean;forMessage?:boolean;admit?:()=>Promise<void>}={}):Promise<TaskMessagePreparation>{
  const located=this.locatedTask(taskId);
  const open=agentConversationId(located.task,agentId);
  if(open!==undefined)return {sessionId:open,createdConversation:false};
  const closed=located.task.sessionIds.find(sessionId=>located.task.closedSessionIds.includes(sessionId)&&conversationAgent(located.task,sessionId)===agentId);
  if(closed!==undefined){await this.hubs.hub(located.hubId).reopenSession(taskId,closed,options.admit);return {sessionId:closed,createdConversation:false};}
  const agent=agentFor(located.board.workflow,agentId);
  invariant(agent!==undefined,'AGENT_NOT_FOUND','The workflow does not declare that agent.');
  try{
   if(options.forMessage===true&&agent.preset!==undefined){
    const availability=await this.options.presets?.checkAvailability?.(agent.preset);
    if(availability?.applied!==true)throw new KanbanError('AGENT_PRESET_UNAVAILABLE','Verify that the specialist preset is available on this host before sending.',{agent:agent.id,preset:agent.preset,reason:availability?.reason??'unsupported'});
   }
   // The standalone path prepares a cold target like a main message. Card senders
   // retain the earlier specialist behavior: Ask permits base, Always creates a checkout.
   const createdForMessage=options.forMessage===true&&options.admit!==undefined?await this.prepareMessageWorktree(located,options.admit):undefined;
   const created=await this.createConversationNow(taskId,{allowUndecided:true,agent,...(options.admit===undefined?{}:{admit:options.admit}),...(columnId===undefined?{}:{columnId}),...(options.outsideLane===true?{outsideLane:true}:{})});
   const createdWorktree=createdForMessage??created.createdWorktree;
   return {sessionId:created.sessionId,createdConversation:true,...(createdWorktree===undefined?{}:{createdWorktree})};
  }catch(error){
   if(error instanceof KanbanError&&error.code==='AGENT_PRESET_UNAVAILABLE'&&columnId!==undefined)await this.recordAgentPresetHold(taskId,columnId,agent);
   throw error;
  }
 }
 /**
  * Deliver the messages held for one stage, now that the task enters it. A message whose
  * target is the conversation its instruction just reached is left to the batch
  * admission, which joins it to that instruction's first step and confirms it from the
  * native log. Every other message is released once here, after the instruction, and
  * removed from the task only after its own delivery.
  */
 private async releaseHeldMessages(taskId:string,columnId:string,deliveredSessionId?:string):Promise<void>{
  for(;;){
   const located=this.locatedTask(taskId);
   const message=heldMessagesFor(located.task,columnId).find(value=>deliveredSessionId===undefined||addressedConversationId(located.task,value.agent)!==deliveredSessionId);
   if(message===undefined)return;
   try{
    const sessionId=message.agent===undefined?await this.ensureMainConversation(taskId):await this.ensureAgentConversation(taskId,message.agent);
    await this.deliverHeldMessage(taskId,sessionId,message);
   }catch(error){this.options.report?.(error);return;}
   await this.hubs.hub(located.hubId).transact(draft=>{const task=draft.tasks.find(value=>value.id===taskId);if(task){takeHeldMessage(task,message.id);recordReleased(task,message.id);}});
  }
 }
 /** Deliver one held message as the plugin-sourced context message the message path uses. */
 private async deliverHeldMessage(taskId:string,sessionId:string,message:HeldMessage):Promise<void>{
  const delivery=this.options.taskMessageDelivery;
  invariant(delivery!==undefined,'MESSAGE_DELIVERY_UNAVAILABLE','This host cannot deliver a held message.');
  const located=this.locatedTask(taskId);
  await delivery.deliver(sessionId,composeHeldMessageDelivery(located.task,located.board.workflow,message));
 }
 /**
  * Remove the held messages a conversation's native log durably recorded and record each
  * released identity in the same write, so a replay neither queues nor delivers it again.
  * A message another path already removed is left to that path's own record.
  */
 /** Deliver the messages a stage entry still holds for destinations other than one conversation. */
 releaseSeparately(taskId:string,columnId:string,deliveredSessionId:string):Promise<void>{return this.releaseHeldMessages(taskId,columnId,deliveredSessionId);}
 /** Retire a batch entry only once its instruction and every handoff it carried are durable. */
 retireInstructionEntry(taskId:string,entryId:string):Promise<void>{return this.serial(async()=>{
  const located=this.locator.viewByTask(taskId);
  if(located===undefined)return;
  await this.hubs.hub(located.hubId).transact(draft=>{
   const current=draft.tasks.find(value=>value.id===taskId);const marker=current?.instructionPending;
   if(!current||!marker||current.stageEntry?.id!==entryId||marker.columnId!==current.columnId)return;
   delete current.instructionPending;
  });
 });}
 finalizeHeldMessages(taskId:string,ids:readonly string[]):Promise<void>{return this.serial(async()=>{
  if(ids.length===0)return;
  const located=this.locator.viewByTask(taskId);
  if(located===undefined)return;
  await this.hubs.hub(located.hubId).transact(draft=>{
   const task=draft.tasks.find(value=>value.id===taskId);
   if(task===undefined)return;
   for(const id of ids)if(takeHeldMessage(task,id)!==undefined)recordReleased(task,id);
  });
 });}
 /**
  * Drop the messages a workflow edit made undeliverable and record each discard, so a
  * message never waits for a stage the board no longer defines.
  */
 /**
  * Reconcile the task state a workflow edit affects: a held message that waits for a
  * stage the board stopped defining is discarded, and a conversation bound to an agent
  * the board stopped declaring becomes an ordinary conversation again.
  */
 private async reconcileBoardWorkflow(hubId:string,boardId:string):Promise<void>{
  const hub=this.hubs.requireHub(hubId);
  const board=hub.boards.find(value=>value.id===boardId);
  if(board===undefined)return;
  const columns=new Set(board.workflow.columns.map(column=>column.id));
  const stranded=(task:HubTask):boolean=>(task.heldMessages??[]).some(message=>!columns.has(message.columnId));
  const detached=(task:HubTask):boolean=>task.sessionRoles!==undefined
    &&Object.entries(task.sessionRoles).some(([,role])=>role.agent!==MAIN_AGENT_ID&&agentFor(board.workflow,role.agent)===undefined);
  // The workflow write reconciled its own draft; this post-commit repair stays only for
  // older paths, and a board with nothing to repair never bumps the revision.
  if(!hub.tasks.some(task=>task.boardId===boardId&&(stranded(task)||detached(task))))return;
  await this.hubs.hub(hubId).transact(draft=>operations.reconcileBoardWorkflow(draft,boardId,this.hubs.operationDeps()));
 }
 /** Run the stage-entry consequences of one placement: release or discard held messages. */
 private async onStagePlaced(taskId:string,columnId:string):Promise<void>{
  const located=this.locatedTask(taskId);
  if(located.task.columnId!==columnId)return;
  const stage=located.board.workflow.columns.find(column=>column.id===columnId);
  // A message for another stage can never arrive once the flow leaves no onward route,
  // so a terminal entry strands it. The messages this entry owns still arrive: with its
  // instruction when it authors one, and right here when it does not.
  if(!hasOnwardRoute(located.board.workflow,columnId))await this.discardHeldMessagesAtTerminal(taskId,columnId);
  // An instructed stage releases its messages when that instruction is delivered, so
  // a manual or timed entry never hands them over before the stage's own instruction.
  if(entryInstruction(stage)!==undefined)return;
  await this.releaseHeldMessages(taskId,columnId);
 }
 /**
  * Drop the held messages a terminal entry stranded, keeping the ones addressed to the
  * stage it entered. A stage without an automatic default route is not terminal when it
  * routes by a script's exits, a decision gate's options, or explicit transitions, and
  * the entry is re-read before anything is discarded.
  */
 private async discardHeldMessagesAtTerminal(taskId:string,enteredColumnId?:string):Promise<void>{
  const located=this.locatedTask(taskId);
  if(located.task.heldMessages===undefined)return;
  if(hasOnwardRoute(located.board.workflow,located.task.columnId))return;
  const stranded=(message:HeldMessage):boolean=>enteredColumnId===undefined||message.columnId!==enteredColumnId;
  if(!located.task.heldMessages.some(stranded))return;
  await this.hubs.hub(located.hubId).transact(draft=>{
   const task=draft.tasks.find(value=>value.id===taskId);if(!task||task.heldMessages===undefined)return;
   for(const message of dropHeldMessages(task,stranded))recordHeldMessageDiscard(task,{at:new Date().toISOString(),action:'discarded',columnId:message.columnId,reason:'task-terminal',...(message.agent===undefined?{}:{agent:message.agent})});
  });
 }
 async createTask(input:NewTask&{hubId?:string},options:{startFirstExecution?:boolean}={}){return this.serial(()=>this.createTaskNow(input,options));}
 private async createTaskNow(input:NewTask&{hubId?:string;attachmentUploads?:readonly {name:string;origin:'upload'|'clipboard';data:string}[]},options:{startFirstExecution?:boolean}={}){
  invariant(!this.disposed,'PLUGIN_DISPOSED','The Kanban plugin is shutting down.');
  let hubId:string;let hub:HubState;let project:Project|undefined;let boardId=input.boardId;
  if(input.hubId){hubId=this.hubs.resolveHubId(input.hubId);hub=this.hubs.requireHub(hubId);project=hub.projects.find(value=>value.id===input.projectId);invariant(project,'PROJECT_NOT_FOUND','Project does not exist in the selected Hub.');}
  else if(input.boardId){const found=this.hubs.hubViews().find(value=>value.boards.some(board=>board.id===input.boardId));invariant(found,'BOARD_NOT_FOUND','Board does not exist.');hubId=found.id;hub=found;project=hub.projects.find(value=>value.id===input.projectId);invariant(project,'PROJECT_NOT_FOUND','Project does not exist in the board Hub.');}
  else{const located=this.locator.project(input.projectId);invariant(located,'PROJECT_NOT_FOUND','Project does not exist.');hubId=located.hubId;hub=located.hub;project=located.project;}
  boardId??=hub.boards[0]?.id;invariant(boardId,'BOARD_NOT_FOUND','The Hub has no board.');invariant(hub.boards.some(board=>board.id===boardId),'BOARD_NOT_FOUND','Board does not exist in the selected Hub.');
  // The creation contract is checked before any attachment byte is staged, so an
  // invalid title or an ineligible project cannot leave stored objects behind. The
  // persistence step runs the same rule, so a later failure is still authoritative.
  operations.assertTaskCreation(hub,{boardId,projectId:input.projectId,title:input.title,description:input.description,...(input.autoMode===undefined?{}:{autoMode:input.autoMode})});
  const store=this.hubs.hub(hubId);
  const paths=input.attachments??[];
  const uploads:readonly {name:string;origin:'upload'|'clipboard';data:string}[]=input.attachmentUploads??[];
  if(paths.length===0&&uploads.length===0)return store.createTask({...input,boardId},options);
  // Both sources resolve before the task exists, so a failure in either creates no task.
  const sources=[...await TaskAttachments.resolvePaths(paths),...uploads.map(upload=>({name:upload.name,origin:upload.origin,data:new Uint8Array(Buffer.from(upload.data,'base64'))}))];
  const service=this.taskAttachmentService();
  // The bytes are stored under the identity the task will receive, before the task
  // exists. A failure therefore stores nothing durable, and only once every byte is on
  // disk is the task created carrying the matching records in one mutation.
  const id=this.allocateTaskId(store);
  const written=await service.storeAll(id,sources);
  try{
   return await store.createTask({...input,boardId,id,attachmentRecords:written},options);
  }catch(error){
   await service.removeAll(id,written).catch(cleanup=>this.options.report?.(cleanup));
   throw error;
  }
 }
 startFirstExecution(taskId:string,request:FirstExecutionRequest):Promise<{sessionId:string;sent:boolean}>{
  // Each step re-enters the command lane on its own, because the worktree wait must
  // not hold the lane: see startFirstExecutionNow.
  return this.startFirstExecutionNow(taskId,request);
 }
 /**
  * The creation-and-start use case for agent-created cards. Creation is admitted in
  * the command lane, and the first execution that follows re-enters it per step, so
  * the background worktree wait never holds the lane for other commands.
  */
 async createTaskAndStart(input:NewTask&{hubId?:string},send:boolean):Promise<{task:HubTask;firstExecution:FirstExecutionReceipt}>{
  const created=await this.createTask(input,{startFirstExecution:send});
  // A planned creation retains its first execution: the receipt reports the hold and
  // nothing is prepared, counted down, or sent until the reviewed plan releases it.
  if(created.deferredFirstStart?.status==='held')return {task:this.locatedTask(created.id).task,firstExecution:{status:'held'}};
  const intent=firstStartIdentity(created);
  if(intent===undefined)return {task:this.locatedTask(created.id).task,firstExecution:{status:'not-applicable'}};
  this.launchFirstStart(created.id,intent);
  return {task:this.locatedTask(created.id).task,firstExecution:{status:'queued'}};
 }
 /**
  * Prepare and dispatch the recorded start from a host-owned background attempt. The
  * attempt outlives the calling tool turn, records its known result durably, and never
  * retries: a failure keeps the card and, while its entry is still current, leaves that
  * entry unresolved for the person to run from the card.
  */
 private launchFirstStart(taskId:string,intent:FirstStartIdentity):void{
  const attempt=this.startFirstExecutionNow(taskId,{send:true,columnId:intent.columnId,expectedEnteredAt:intent.enteredAt,expectedInstruction:intent.instruction,firstStart:intent})
   .then<FirstStartResult,FirstStartResult>(
    prepared=>({status:'dispatched',sessionId:prepared.sessionId}),
    error=>({status:'failed',error:recordedProblem(error)}),
   ).then(outcome=>this.finalizeFirstStart(taskId,{identity:intent,outcome}));
  this.firstStarts.set(taskId,attempt);
  void attempt.finally(()=>{if(this.firstStarts.get(taskId)===attempt)this.firstStarts.delete(taskId);});
 }
 /**
  * Record a known result without repeating preparation or delivery. If storage is
  * unavailable, keep the result for a later write or status read; a restart still
  * reconciles it from the durable delivery identity.
  */
 private async finalizeFirstStart(taskId:string,finalization:FirstStartFinalization):Promise<void>{
   const {identity,outcome}=finalization;
  for(let attempt=0;attempt<3;attempt++){
   const located=this.locator.viewByTask(taskId);if(!located){this.unresolvedFirstStarts.delete(taskId);return;}
   try{
    await this.hubStore(located.hubId).transact(draft=>{
     const task=draft.tasks.find(value=>value.id===taskId);if(task===undefined)return;
     const settled=settleFirstStart(task,identity,outcome,new Date().toISOString());
         // A batch entry keeps its marker until its instruction and every handoff it
     // carries are durable; only an entry with nothing left is retired here.
     if(settled&&outcome.status==='dispatched'&&task.instructionPending?.columnId===identity.columnId&&task.instructionPending.enteredAt===identity.enteredAt&&this.batchHandoffsFor(task,outcome.sessionId).length===0)delete task.instructionPending;
    });
    this.unresolvedFirstStarts.delete(taskId);
    return;
   }catch(error){
       if(attempt===2){
     this.unresolvedFirstStarts.set(taskId,finalization);
     this.options.report?.(error);
     return;
    }
    await new Promise<void>(resolve=>setTimeout(resolve,0));
   }
  }
 }
 /**
  * Recover one known first-start result whose guarded write has not landed yet. The
  * status read is the supported on-demand path; the repository-change edge also
  * retries opportunistically, and both use the same guarded transaction.
  */
 async recoverFirstStart(taskId:string):Promise<void>{
  const unresolved=this.unresolvedFirstStarts.get(taskId);
  if(unresolved===undefined)return;
  await this.recoverFirstStartNow(taskId,unresolved);
 }
 private recoverFirstStartNow(taskId:string,unresolved:FirstStartFinalization):Promise<void>{
  const active=this.recoveringFirstStarts.get(taskId);
  if(active!==undefined)return active;
  const recovery=Promise.resolve().then(()=>this.finalizeFirstStart(taskId,unresolved))
   .finally(()=>this.recoveringFirstStarts.delete(taskId));
  this.recoveringFirstStarts.set(taskId,recovery);
  return recovery;
 }
 private retryUnresolvedFirstStarts():void{
  if(this.disposed)return;
  for(const [taskId,unresolved] of [...this.unresolvedFirstStarts])void this.recoverFirstStartNow(taskId,unresolved);
 }
 /** Resolves when every queued first start this host is running has settled. */
 async whenFirstStartsSettled():Promise<void>{while(this.firstStarts.size>0)await Promise.allSettled([...this.firstStarts.values()]);while(this.deferredStarts.size>0)await Promise.allSettled([...this.deferredStarts.values()]);}
 /**
  * The one application entry for an automatic first execution. The preparation
  * creates the default worktree and the first conversation; `send` then dispatches
  * the stage instruction through the same admission as a user run action.
  */
 private async startFirstExecutionNow(taskId:string,request:FirstExecutionRequest):Promise<{sessionId:string;sent:boolean;model?:ConversationModelOutcome;preset?:ConversationPresetOutcome}>{
  // One preparation per task at a time, without holding the command lane: a second
  // caller then joins the conversation the first created instead of deriving a second
  // worktree name behind its back.
  return this.serializeFirstExecution(taskId,()=>this.runFirstExecution(taskId,request));
 }
 private serializeFirstExecution<T>(taskId:string,run:()=>Promise<T>):Promise<T>{
  const previous=this.firstExecutionTails.get(taskId)??Promise.resolve();
  const result=previous.then(run);
  const tail=result.then(()=>{},()=>{});
  this.firstExecutionTails.set(taskId,tail);
  void tail.then(()=>{if(this.firstExecutionTails.get(taskId)===tail)this.firstExecutionTails.delete(taskId);});
  return result;
 }
 private async runFirstExecution(taskId:string,request:FirstExecutionRequest):Promise<{sessionId:string;sent:boolean;model?:ConversationModelOutcome;preset?:ConversationPresetOutcome}>{
  const located=this.locatedTask(taskId);const marker=located.task.instructionPending;
  invariant(located.task.columnId===request.columnId,'TASK_MOVED','The task moved to another stage. Review the current stage before starting its first execution.');
  invariant(marker!==undefined&&marker.columnId===request.columnId,'INSTRUCTION_ALREADY_RESOLVED','The stage entry is no longer unresolved.');
  const columnId=request.columnId;const instruction=entryInstruction(located.board.workflow.columns.find(column=>column.id===columnId));
  invariant(instruction!==undefined,'EMPTY_PROMPT','The stage has no entry instruction.');
  const expectedEnteredAt=request.expectedEnteredAt??marker.enteredAt;
  const prepared=await prepareFirstExecution({
   locate:value=>this.locatedTask(value),
   // The checkout is slow: admit it in the lane, wait outside it, then re-enter to
   // read what the journal settled on. The wait is why this use case is not one lane.
   createWorktree:async(value,draft)=>{
    // A concurrent preparation may have created it between the plan and this call.
    if(this.locatedTask(value).task.worktree?.status==='ready')return;
    await this.serial(()=>this.worktrees.request(value,{kind:'create',...draft},{background:true}));
    await this.worktrees.whenSettled(value);
    const settled=this.locatedTask(value);
    if(settled.task.worktree?.status!=='ready')throw settled.task.operation?.error??new KanbanError('WORKTREE_NOT_READY','The worktree creation did not complete; resolve it in the Git section before starting the first execution.');
   },
   existingConversation:(value,columnId)=>{const task=this.locator.viewByTask(value);return task===undefined?undefined:stageConversationId(task.task,task.board.workflow,columnId);},
   // Native conversation creation is slow and belongs to this task only: it must
   // never hold the shared command lane. Its final commit re-enters the lane briefly.
   createConversation:async(value,columnId)=>({sessionId:await this.ensureStageConversation(value,columnId,{allowUndecided:false,outsideLane:true})}),
  },{taskId,columnId,expectedEnteredAt,...(request.expectedInstruction===undefined?{}:{expectedInstruction:request.expectedInstruction}),...(request.deferred===undefined?{}:{deferredDeliveryId:request.deferred.deliveryId})});
  if(!request.send)return {...prepared,sent:false};
  // Admission revalidates the entry and the reviewed text after every native check,
  // so it runs outside the shared lane: a slow native send belongs to this task and
  // must not hold an unrelated tool write.
  // A released coordination paragraph rides this first entry, and its delivery
  // outcome settles through the same native acceptance as the stage instruction.
  const coordination=this.pendingCoordinationRelease(taskId);
  // Planned creation and saved-script entries share this common admission: pin the
  // exact destination session on the release before the native transport.
  if(coordination!==undefined){await this.hubs.hub(located.hubId).transact(d=>{const release=(d.coordination?.releases??[]).find(value=>value.id===coordination.releaseId);if(release!==undefined&&release.sessionId===undefined)release.sessionId=prepared.sessionId;});}
  await admitStageInstruction(this.stageInstructionDeps(),{
   taskId,columnId,instruction,expectedEnteredAt,sessionId:prepared.sessionId,
   ...(request.expectedInstruction===undefined?{}:{reviewedInstruction:request.expectedInstruction}),
   ...(coordination===undefined?{}:{coordination}),
   ...(request.firstStart===undefined&&request.deferred===undefined?{}:{
    requestId:request.firstStart?.deliveryId??request.deferred!.deliveryId,
    onAccepted:(task,sessionId)=>request.firstStart!==undefined
      ?settleFirstStart(task,request.firstStart,{status:'dispatched',sessionId},new Date().toISOString())
      :settleDeferredFirstStart(task,request.deferred!.deliveryId,{status:'started',sessionId},new Date().toISOString()),
   }),
  });
  return {...prepared,sent:true};
 }
 /** Refuse an unknown task, then abort that task's pass without joining its serial lane. */
 private async cancelOperation(command:Extract<Command,{type:'operation.cancel'}>):Promise<FullHostSnapshot>{
  this.locatedTask(command.taskId);
  await this.worktrees.cancel(command.taskId);
  return this.snapshot();
 }
 saveNote(input:Extract<Command,{type:'note.save'}>){return this.serial(()=>this.saveNoteNow(input));}
 private async saveNoteNow(input:Extract<Command,{type:'note.save'}>) {invariant(!this.disposed,'PLUGIN_DISPOSED','The Kanban plugin is shutting down.');const located=this.locatedTask(input.taskId);return this.hubs.hub(located.hubId).saveNote(input.taskId,{id:input.noteId,content:input.content,tags:input.tags});}
 private async deleteNoteNow(input:Extract<Command,{type:'note.delete'}>) {invariant(!this.disposed,'PLUGIN_DISPOSED','The Kanban plugin is shutting down.');const located=this.locatedTask(input.taskId);return this.hubs.hub(located.hubId).deleteNote(input.taskId,input.noteId);}
 async command(command:Command,policy:HostCommandPolicy={}):Promise<FullHostSnapshot>{
  if(command.type.startsWith('task.scripted'))return this.execute(command);
  // Cancellation interrupts a pass that is still awaiting Git, so it cannot queue
  // behind the serial lane that pass holds.
  if(command.type==='operation.cancel')return this.cancelOperation(command);
  const ids=command.type==='project.relocate'&&command.confirmed?this.locator.allViews().filter(value=>value.project.id===command.project.id).map(value=>value.task.id)
   :((command.type==='task.delete'||command.type==='worktree.remove')&&command.confirmed)||command.type==='worktree.create'||command.type==='worktree.attach'||command.type==='worktree.discardCreate'||command.type==='operation.return'?[command.taskId]:[];
  for(const id of ids)invariant(!this.contextAdmissions.has(id),'CONTEXT_ADMISSION_PENDING','Another operation is changing this task context.');
  for(const id of ids)this.contextAdmissions.add(id);
  try {
   if(command.type==='task.delete'&&policy.signal?.aborted===true)throw policy.signal.reason;
   if(policy.freshDestructive===true&&command.type==='task.delete')assertFreshDestructiveJournal(this.locatedTask(command.taskId).task);
   // Preparation can stop and reclaim a scripted execution, which changes the card, so a
   // caller that may still be cancelled must not run it: the card may not change before
   // the write is known to happen. It still may not pass a native owner it cannot prove
   // is gone, so a cancellable deletion asserts the live context read-only instead.
   if(policy.signal===undefined){
    const preparing=this.prepareScriptedContext(command);
    if(preparing)await preparing;
   }else if(command.type==='task.delete'){
    // Two authorities, because each is blind to what the other sees. The supervisor
    // knows this process: an in-memory execution and the current scripted control.
    // The filesystem reader knows the lease file, which outlives the host that wrote it
    // and survives runtime detachment.
    const located=this.locatedTask(command.taskId);
    const leaseScope={hubId:located.hubId,boardId:located.board.id,projectId:located.project.id,stageIdentity:located.task.stageEntry?.stageIdentity??'unbound'};
    if(this.scriptedRuntime)await this.scriptedRuntime.assertContextFree(command.taskId);
    // Absent reader means this host has no scripted execution storage, so no lease can
    // exist for any card. A host that does attach execution is refused at composition
    // unless it wired the reader too.
    if(this.scriptedLease)await this.scriptedLease.assertNoTaskLease(leaseScope,command.taskId);
   }
   // The wait for the shared lane is the last place a cancellation can still stop this
   // deletion, so the check runs inside the turn that would record it. After the journal
   // is handed to storage the deletion is never interrupted.
   return await this.serial(()=>{
    if(command.type==='task.delete')policy.signal?.throwIfAborted();
    return this.execute(command,policy);
   });
  }
  finally { for(const id of ids){this.contextAdmissions.delete(id);this.scriptedRuntime?.reconcile(id);} }
 }
 /** Cancellation may wait for native drain, so it stays outside the global command lane. */
 private prepareScriptedContext(command:Command):Promise<void>|undefined{
  if(!this.scriptedRuntime)return undefined;
  let taskIds:string[]=[];
  if(command.type==='project.relocate'&&command.confirmed)taskIds=this.locator.allViews().filter(value=>value.project.id===command.project.id).map(value=>value.task.id);
  else if(command.type==='task.delete'||command.type==='worktree.remove'){
   if(!command.confirmed)return undefined;
   this.assertDestructiveTarget(command.taskId,command.expectedWorktreePath,command.type==='task.delete'?'delete':'remove');taskIds=[command.taskId];
  }else if(command.type==='worktree.create'||command.type==='worktree.attach'||command.type==='worktree.discardCreate'||command.type==='operation.return')taskIds=[command.taskId];
  for(const id of taskIds)this.assertNoHandoffAdmission(id);
  if(taskIds.length===0)return undefined;
  // A replaced entry can leave a native lease even when the current task has no control.
  return Promise.all(taskIds.map(id=>this.scriptedRuntime!.beforeContextChange(id))).then(()=>undefined);
 }
 private assertScriptContextStopped(taskId:string):void{
  this.assertNoHandoffAdmission(taskId);const control=this.locatedTask(taskId).task.scripted;
  invariant(!this.scriptedRuntime?.hasContextOwner(taskId)&&(!control||(['stopped','failed'].includes(control.phase)&&!['OWNERSHIP_UNCERTAIN','OWNERSHIP_CONFLICT','EXECUTION_OWNERSHIP_UNCERTAIN'].includes(control.error?.code??''))),'EXECUTION_CONTEXT_CHANGED','A new script execution owns this task; stop it before changing its directory.');
 }

/** The card deletion tool port: the Hub lookup the scope rule needs. */
 requireHub(hubId:string):HubState{return this.hubs.requireHub(hubId);}
 /**
  * The card deletion tool consequence read. It composes the deletion-target
  * resolution the cleanup itself applies, so a plain-folder checkout is reported
  * as retained before anything is admitted.
  */
 async preview(input:{hub:HubState;task:HubTask;project:Project}){
  const { task, project } = input;
  return previewDeletion({
   hub: input.hub, task, project,
   resolveTarget: () => resolveDeletionTarget({ task, project, git: this.git }),
   git: this.git,
  });
 }
 /**
  * The card deletion tool admission. It goes through the command lane, so the
  * agent path shares the interface confirmation, target, and script-context
  * checks instead of reaching the worktree coordinator directly.
  */
 async requestDeletion(input:{hubId:string;taskId:string;expectedWorktreePath:string|null;signal:AbortSignal}):Promise<{phase:string}>{
  // The policy is restated as a host-only flag, so the shared command and the
  // per-task lane both refuse a journal carrying consent this call never stated.
  await this.command({
   type: 'task.delete', hubId: input.hubId, taskId: input.taskId, confirmed: true,
   expectedWorktreePath: input.expectedWorktreePath,
  }, { freshDestructive: true, signal: input.signal });
  // A refusal before admission throws; a recorded operation reports its phase.
  // The admission phase is `queued` by construction: the journal is persisted in
  // that phase before the repository lane is handed the job. Reading the task
  // here would race the worker, which may already have advanced the phase or
  // removed the card entirely.
  return { phase: 'queued' };
 }

 /** The pause tools' port: run the command, then re-read the task it changed. */
 pauseTask(taskId:string,reason:string):Promise<LocatedTask>{return this.command({type:'task.pause',taskId,reason}).then(()=>this.locatedTask(taskId));}
 resumeTask(taskId:string):Promise<LocatedTask>{return this.command({type:'task.resume',taskId}).then(()=>this.locatedTask(taskId));}
 /**
  * The routing write the transition tools depend on. It goes through the command
  * lane, so a declaration is serialized with every other write and a stale one
  * never lands after the task moved.
  */
 recordTransition(taskId:string,write:{columnId?:string;reason?:string;parameters?:Record<string,string>}):Promise<LocatedTask>{
  return this.command({type:'task.recordTransition',taskId,...(write.columnId===undefined?{}:{columnId:write.columnId}),...(write.reason===undefined?{}:{reason:write.reason}),...(write.parameters===undefined?{}:{parameters:write.parameters})}).then(()=>this.locatedTask(taskId));
 }
 /** A restart cannot reconstruct the live token from persisted exception metadata. */
 exceptionalTransitionArmed(taskId:string,id:string):boolean{
  const located=this.locator.viewByTask(taskId),recorded=located?.task.recordedTransition,owner=recorded?.exception;
  if(!located||!recorded||!owner||owner.id!==id||!openSessionIds(located.task).includes(owner.sessionId))return false;
  const state=this.exceptionalTurn.state(taskId,id);
  if(state===undefined)return false;
  if(state==='open'&&(this.options.turnBoundary===undefined||openTurnIdentity(this.options.turnBoundary,owner.sessionId)?.turn!==owner.turn)){
   this.exceptionalTurn.forget(taskId);return false;
  }
  return resolveExceptionalTransition(located.board.workflow,located.task,{...owner,fromColumnId:recorded.fromColumnId,columnId:recorded.columnId})!==undefined;
 }
 /** Declare a non-configured route only while the exact caller turn remains open. */
 recordExceptionalTransition(taskId:string,write:{columnId:string;reason?:string;parameters?:Record<string,string>},sessionId:string):Promise<LocatedTask>{
  const port=this.options.turnBoundary;
  const turn=port===undefined?undefined:openTurnIdentity(port,sessionId);
  invariant(turn,'EXCEPTION_TURN_UNAVAILABLE','The originating open turn cannot be verified. Retry in the task conversation or use a configured transition.');
  const before=this.locatedTask(taskId).task;
  invariant(openSessionIds(before).includes(sessionId),'EXCEPTION_TURN_UNAVAILABLE','The calling conversation is not open on this task.');
  const entryId=before.stageEntry?.id,fromColumnId=before.columnId;
  const isCurrent=()=>openTurnIdentity(port!,sessionId)?.turn===turn.turn;
  return this.serial(async()=>{
   invariant(!this.disposed&&!this.closing,'PLUGIN_DISPOSED','The Kanban plugin is shutting down.');
   const located=this.locatedTask(taskId);
   const saved=await this.hubs.hub(located.hubId).transact(draft=>operations.recordExceptionalTransition(draft,taskId,write.columnId,write.reason,write.parameters,{sessionId,turn:turn.turn,...(entryId===undefined?{}:{entryId}),fromColumnId,isCurrent},this.hubs.operationDeps()));
   const owner=saved.recordedTransition!.exception!;const id=owner.id;
   if(!isCurrent()){
    await this.hubs.hub(located.hubId).transact(draft=>operations.clearExceptionalTransition(draft,taskId,id,this.hubs.operationDeps()));
    throw new KanbanError('EXCEPTION_TURN_UNAVAILABLE','The originating turn ended before the declaration could be recorded.');
   }
   this.turnAdvance.forget(taskId);
   this.exceptionalTurn.register(taskId,{id,sessionId,turn:turn.turn,entryId:owner.entryId,fromColumnId,columnId:write.columnId});
   return this.locatedTask(taskId);
  });
 }
 private async execute(command:Command,policy:HostCommandPolicy={}):Promise<FullHostSnapshot>{
  invariant(!this.disposed,'PLUGIN_DISPOSED','The Kanban plugin is shutting down.');
  let commandReceipt:HostSnapshot['commandReceipt'];let importResult:WorkflowImportResult|undefined;
  switch(command.type){
   case 'hub.create':{const hub=await this.hubs.createHub(command.name);commandReceipt={kind:'hub',id:hub.id};break;}
   case 'hub.rename':{await this.hubs.renameHub(command.hubId,command.name,command.expectedRevision);break;}
   case 'hub.delete':{
    invariant(command.confirmed,'CONFIRMATION_REQUIRED','Confirm deleting the Hub and its task-free projects.');
    await this.hubs.deleteHub(command.hubId);
    try{await this.options.revisions?.removeHub?.(command.hubId);}catch(error){this.options.report?.(error);}
    try{await this.options.sharing?.removeHub(command.hubId);}catch(error){this.options.report?.(error);}
    this.options.scheduler?.sync();
    break;
   }
   case 'board.create':{const value=await this.boards.create({hubId:command.hubId,name:command.name},'never');commandReceipt={kind:'board',id:value.board.id};break;}
   case 'board.rename':{await this.boards.update({hubId:command.hubId,boardId:command.boardId,name:command.name,expectedRevision:command.expectedRevision},'never');break;}
   case 'board.delete':{await this.boards.remove({hubId:command.hubId,boardId:command.boardId,confirmed:command.confirmed,expectedRevision:command.expectedRevision,sharing:command.sharing},'never');break;}
   case 'board.workflow.save':await this.boards.saveWorkflow({hubId:command.hubId,boardId:command.boardId,yaml:command.yaml,expectedRevision:command.expectedRevision,...(command.presetChoice===undefined?{}:{presetChoice:command.presetChoice})},'never');break;
   case 'board.stage.update':{
    // findBoard hands back live objects the write then mutates, so the pre-write
    // definition is copied before the comparison can observe it.
    const authored=this.hubs.findBoard(command.boardId)?.board.workflow.columns.find(value=>value.id===command.stageId)?.scripted;
    const before=authored===undefined?undefined:structuredClone(authored);
    await this.boards.updateStage({hubId:command.hubId,boardId:command.boardId,stageId:command.stageId,patch:command.patch,expectedRevision:command.expectedRevision},'never');
    await this.approveAuthorSavedInlineProgram(command as {boardId:string;stageId:string;patch:{scripted?:unknown;id?:string}},before);
    break;
   }
   case 'board.projects.save':await this.boards.saveProjectScope({hubId:command.hubId,boardId:command.boardId,...(command.projectKeys===undefined?{}:{projectKeys:command.projectKeys}),...(command.expectedRevision===undefined?{}:{expectedRevision:command.expectedRevision})},'never');break;
   case 'hub.transfer.import':{importResult=await this.importTransfer({hubId:command.hubId,uploadId:command.uploadId,decisions:command.decisions,projects:command.projects});break;}
   case 'project.save':{const store=this.hubStore(command.hubId);const state=this.hubs.requireHub(store.hubId);const existing=command.project.id===undefined?undefined:state.projects.find(project=>project.id===command.project.id);invariant(!existing?.operation,'PROJECT_BUSY','Resolve the recorded project relocation before saving the project.');const value=await store.saveProject(await this.project(command.project),command.expectedRevision);commandReceipt={kind:'project',id:value.id};break;}
   case 'project.relocate':{
    invariant(command.confirmed,'CONFIRMATION_REQUIRED','Confirm the project relocation and its migration impact.');
    const store=this.hubStore(command.hubId);
    const found=this.hubs.findProject(command.project.id);invariant(found,'PROJECT_NOT_FOUND','Project does not exist.');invariant(found.hubId===store.hubId,'PROJECT_NOT_FOUND','Project does not exist in the selected Hub.');
    for(const value of this.locator.allViews())if(value.project.id===command.project.id)this.assertScriptContextStopped(value.task.id);
     await this.relocations.request({...await this.project(command.project),id:command.project.id},command.expectedRevision);
    commandReceipt={kind:'project',id:command.project.id};
    break;
   }
   case 'project.dismiss':{const store=this.hubStore(command.hubId);store.requireProject(command.projectId);await store.dismissProject(command.projectId,command.dismissed,command.expectedRevision);break;}
   case 'project.relocationRetry':{const store=this.hubStore(command.hubId);const project=store.requireProject(command.projectId);invariant(project.id===command.projectId,'PROJECT_NOT_FOUND','Project does not exist in the selected Hub.');await this.relocations.retry(command.projectId);break;}
   case 'project.relocationCancel':{const store=this.hubStore(command.hubId);store.requireProject(command.projectId);await this.relocations.cancel(command.projectId);break;}
   case 'project.delete':{const store=this.hubStore(command.hubId);invariant(command.confirmed,'CONFIRMATION_REQUIRED','Confirm deleting the project registration.');const project=store.requireProject(command.projectId);invariant(!project.operation,'PROJECT_BUSY','Resolve the project relocation before deleting the project.');await store.deleteProject(command.projectId,command.expectedRevision);break;}
   case 'settings.save':await this.settings(command.settings,command.expectedRevision);break;
   case 'task.create':{const value=await this.createTaskNow(command);commandReceipt={kind:'task',id:value.id};break;}
   case 'task.scriptedPlay':{
    invariant(!this.contextAdmissions.has(command.taskId),'CONTEXT_ADMISSION_PENDING','A task context operation is being admitted.');
    const task=await this.ensureScriptedEntry(command.taskId);invariant(task.stageEntry,'STAGE_ENTRY_REQUIRED','Move into this stage before starting a script.');
    const control=task.scripted;const saved=control!==undefined&&control.entryId===task.stageEntry.id?control.result:undefined;
    const runtime=this.requireScripted();
    if(saved!==undefined&&saved.deliveryStatus!=='accepted'){const owned=control!;
     if(owned.phase==='delivering')runtime.wake(task.id);
     else await runtime.retryDelivery({taskId:task.id,entryId:owned.entryId,executionId:owned.executionId});}
    else await runtime.play(task.id,task.stageEntry.id);
    break;}
   case 'task.scriptedRunAgain':{
    invariant(!this.contextAdmissions.has(command.taskId),'CONTEXT_ADMISSION_PENDING','A task context operation is being admitted.');
    const task=await this.ensureScriptedEntry(command.taskId);invariant(task.stageEntry?.id===command.entryId,'STALE_EXECUTION','This stage entry has been replaced.');
    const control=task.scripted;invariant(control===undefined||!['active','stopping'].includes(control.phase),'EXECUTION_ACTIVE','Stop the running execution before starting a new one.');
    await this.requireScripted().play(task.id,task.stageEntry.id);break;}
   case 'task.scriptedCancelJob':{
    const located=this.locatedTask(command.taskId);const task=located.task;const hold=task.scripted?.hold;
    const named=hold?.background?.some(fact=>fact.kind==='job'&&fact.id===command.jobId)===true;
    invariant(named,'STALE_HOLD','This job is not the one blocking the saved result.');
    const cancel=this.sessions.cancelJob;invariant(cancel,'JOBS_UNAVAILABLE','The native background-job registry is unavailable.');
    let cancelled:'requested'|'already-finished'|undefined;
    for(const sessionId of task.sessionIds){if(task.closedSessionIds.includes(sessionId))continue;
     try{cancelled=await cancel.call(this.sessions,sessionId,command.jobId);}catch(error){
      if((error as {code?:string}).code==='JOB_NOT_OWNED'||(error as {code?:string}).code==='SESSION_STATE_UNAVAILABLE')continue;throw error;}
     break;}
    invariant(cancelled!==undefined,'JOB_NOT_OWNED','The background job does not belong to this task conversation.');
    this.requireScripted().wake(task.id);break;}
   case 'task.scriptedStop':{const task=this.locatedTask(command.taskId).task;invariant(task.scripted,'EXECUTION_NOT_FOUND','This task has no scripted execution.');await this.requireScripted().stop({taskId:task.id,entryId:task.scripted.entryId,executionId:command.executionId??task.scripted.executionId});break;}
   case 'board.scriptedApprove':await this.requireApproval().approve({boardId:command.boardId,stageId:command.stageId,fingerprint:command.fingerprint,stageGeneration:command.stageGeneration,...(command.taskId===undefined?{}:{taskId:command.taskId})},'review');break;
   case 'task.scriptedApprove':{
    const located=this.locator.viewByTask(command.taskId);invariant(located,'TASK_NOT_FOUND','Task does not exist.');
    if(located.task.scripted?.executionId!==command.executionId)throw new KanbanError('STALE_VERSION','The captured execution changed before approval. Review the current version.');
    const review=await this.scriptedReview({boardId:located.task.boardId,stageId:located.task.columnId,taskId:command.taskId});
    if(review.version.fingerprint!==command.fingerprint)throw new KanbanError('STALE_VERSION','The reviewed version changed before approval. Review the current version.');
    await this.requireApproval().approve({boardId:located.task.boardId,stageId:located.task.columnId,fingerprint:review.version.fingerprint,stageGeneration:review.version.stageGeneration,taskId:command.taskId},'review');
    break;
   }
   case 'task.scriptedVariable':{const located=this.locatedTask(command.taskId);invariant(located.project.id===command.projectId,'STALE_STAGE','The task project changed before this value could be saved.');await this.ensureScriptedEntry(command.taskId);const current=this.locatedTask(command.taskId).task;invariant(current.stageEntry?.stageIdentity===command.stageIdentity,'STALE_STAGE','The task moved to another stage before this value could be saved.');await this.requireScripted().variable(command.taskId,command.name,command.value??null,command.stageIdentity);break;}
   case 'task.scriptedRetryDelivery':{const task=this.locatedTask(command.taskId).task;invariant(task.scripted?.entryId===command.entryId&&task.scripted.executionId===command.executionId,'STALE_EXECUTION','This saved result no longer owns the stage entry.');await this.requireScripted().retryDelivery({taskId:task.id,entryId:command.entryId,executionId:command.executionId});break;}
   case 'task.scriptedParameters':await this.requireScripted().parameters(command.taskId,command.entryId,command.values);break;

   case 'task.edit':{
    const located=this.locator.byTask(command.taskId);invariant(located,'TASK_NOT_FOUND','Task does not exist.');
    // Everything that can reject is checked before anything is written. A removal ID is
    // de-duplicated because the same identity twice would drop the first and then fail on
    // the second, after bytes were already gone.
    const removalIds=[...new Set(command.removeAttachmentIds??[])];
    for(const attachmentId of removalIds)assertAttachmentRemoval(located.task,attachmentId,command.confirmed===true);
    if(command.title!==undefined)invariant(command.title.trim().length>0,'INVALID_INPUT','A task title cannot be empty.');
    if(command.expectedRevision!==undefined)invariant(this.hubs.hub(located.hubId).snapshot().revision===command.expectedRevision,'STALE_REVISION','The task changed before this edit was saved.');
    // A text-only edit never asks for the store, so a host without attachments keeps
    // renaming and re-describing cards exactly as before.
    const touchesFiles=(command.attachmentPaths?.length??0)>0||(command.attachmentUploads?.length??0)>0||removalIds.length>0;
    const service=touchesFiles?this.taskAttachmentService():undefined;
    // An edit is staged so a failure cannot leave half of it applied: the new bytes are
    // written first under fresh identities, every metadata change commits in ONE
    // transaction, and only then are the removed bytes deleted.
    const pathSources=command.attachmentPaths===undefined||command.attachmentPaths.length===0?[]:await TaskAttachments.resolvePaths(command.attachmentPaths);
    const uploadSources=(command.attachmentUploads??[]).map(upload=>({name:upload.name,origin:upload.origin,data:new Uint8Array(Buffer.from(upload.data,'base64'))}));
    const sources=[...pathSources,...uploadSources];
    const store=this.hubStore(located.hubId);
    const staged=sources.length===0||service===undefined?[]:await service.storeAll(command.taskId,sources);
    try{
     await store.applyTaskEdit(command.taskId,{...(command.title!==undefined?{title:command.title}:{}),...(command.description!==undefined?{description:command.description}:{})},staged,removalIds,command.expectedRevision);
    }catch(error){
     // Nothing was recorded, so the staged bytes are unreachable and are swept.
     if(staged.length>0&&service!==undefined)await service.removeAll(command.taskId,staged).catch(cleanup=>this.options.report?.(cleanup));
     throw error;
    }
    // The metadata is committed, so the surviving record is the authority on which objects
    // may exist. Sweeping by reference deletes the removed bytes and repairs anything an
    // earlier failed unlink left behind, so a removal never leaves an orphan silently.
    if(service!==undefined)await this.sweepTaskAttachments(command.taskId,removalIds.length>0);
    break;
   }
   case 'conversation.create':{const created=command.columnId===undefined?await this.createConversationNow(command.taskId,{ensureFirst:command.ensureFirst===true}):await this.createStageConversationNow(command.taskId,command.columnId);commandReceipt={kind:'conversation',id:created.sessionId,...(created.model===undefined?{}:{model:created.model}),...(created.preset===undefined?{}:{preset:created.preset})};break;}
   case 'conversation.close':{const located=this.locatedTask(command.taskId);await this.hubs.hub(located.hubId).closeSession(command.taskId,command.sessionId);if(located.task.recordedTransition?.exception?.sessionId===command.sessionId)this.exceptionalTurn.forget(command.taskId);break;}
   case 'conversation.reopen':{const located=this.locatedTask(command.taskId);await this.hubs.hub(located.hubId).reopenSession(command.taskId,command.sessionId);break;}
   case 'conversation.attach':{
    const located=this.locatedTask(command.taskId);
    // The branch must come from one of this task's own conversations, so a claim
    // can never attach an unrelated or foreign Session to the task.
    invariant(located.task.sessionIds.includes(command.parentSessionId),'SESSION_NOT_FOUND','The branch source is not a conversation of this task.');
    invariant(command.sessionId!==command.parentSessionId,'INVALID_ATTACH','A conversation cannot be attached to itself.');
    const claim=this.forkClaim;
    invariant(claim,'FORK_CLAIM_UNAVAILABLE','Attaching a branch is unavailable in this host.');
    await claim.claim({taskId:command.taskId,parentSessionId:command.parentSessionId,sessionId:command.sessionId});
    commandReceipt={kind:'conversation',id:command.sessionId};
    break;
   }
   case 'note.save':{const value=await this.saveNoteNow(command);commandReceipt={kind:'note',id:value.id};break;}
   case 'note.delete':{const value=await this.deleteNoteNow(command);commandReceipt={kind:'note',id:value.id};break;}
   case 'task.delete':invariant(command.confirmed,'CONFIRMATION_REQUIRED','Confirm task data/worktree removal and native conversation archiving.');this.assertDestructiveTarget(command.taskId,command.expectedWorktreePath,'delete');this.assertScriptContextStopped(command.taskId);await this.worktrees.request(command.taskId,{kind:'delete',discardChanges:command.discardChanges??false,expectedWorktreePath:command.expectedWorktreePath,...(command.force===true?{force:true}:{})},{background:true,clearPending:true,...(policy.freshDestructive===true?{freshDestructive:true}:{}),...(policy.signal===undefined?{}:{signal:policy.signal})});break;
   case 'worktree.create':this.assertScriptContextStopped(command.taskId);this.assertContext(command.taskId);this.assertProjectRelocation(this.locatedTask(command.taskId).project,'changing its worktree');invariant(!this.locatedTask(command.taskId).task.pendingTransition,'TASK_BUSY','Resolve the confirmed transition first.');await this.worktrees.request(command.taskId,{kind:'create',mode:command.mode,path:command.path,branchName:command.branchName,sourceBranch:command.sourceBranch},command.background===true?{background:true}:{});break;
   case 'worktree.attach':this.assertScriptContextStopped(command.taskId);this.assertContext(command.taskId);this.assertProjectRelocation(this.locatedTask(command.taskId).project,'changing its worktree');invariant(!this.locatedTask(command.taskId).task.pendingTransition,'TASK_BUSY','Resolve the confirmed transition first.');await this.worktrees.request(command.taskId,{kind:'attach',path:command.path});break;
   case 'worktree.discardCreate':this.assertScriptContextStopped(command.taskId);this.assertProjectRelocation(this.locatedTask(command.taskId).project,'recovering its worktree');invariant(!this.locatedTask(command.taskId).task.pendingTransition,'TASK_BUSY','Resolve the confirmed transition first.');await this.worktrees.discardCreate(command.taskId,command.confirmed);break;
   case 'worktree.dismiss':{this.assertContext(command.taskId);const located=this.locatedTask(command.taskId);invariant(isGitProject(located.project),'PROJECT_NOT_GIT','Worktree choices require a Git-backed project.');invariant(!located.task.pendingTransition,'TASK_BUSY','Resolve the confirmed transition first.');invariant(!located.task.worktree,'WORKTREE_EXISTS','The task already has a worktree.');if(located.task.worktreeDismissed!==true)await this.hubs.hub(located.hubId).dismissWorktree(command.taskId);break;}
   case 'worktree.remove':invariant(command.confirmed,'CONFIRMATION_REQUIRED','Confirm removal of the worktree while preserving the task and branch.');this.assertProjectRelocation(this.locatedTask(command.taskId).project,'changing its worktree');this.assertDestructiveTarget(command.taskId,command.expectedWorktreePath,'remove');this.assertScriptContextStopped(command.taskId);await this.worktrees.request(command.taskId,{kind:'remove',discardChanges:command.discardChanges??false,expectedWorktreePath:command.expectedWorktreePath,...(command.force===true?{force:true}:{})},{background:true,clearPending:true});break;
   case 'operation.retry':{
    const located=this.locatedTask(command.taskId);const store=this.hubs.hub(located.hubId);const task=located.task;this.assertProjectRelocation(located.project,'retrying a context operation');if(task.operation){await this.worktrees.retry(command.taskId,{background:true});const current=store.snapshot().tasks.find(t=>t.id===command.taskId);if(current&&!current.operation&&current.pendingTransition?.worktreeRequest&&current.pendingTransition.status==='failed')await store.transact(d=>{const p=d.tasks.find(t=>t.id===command.taskId)!.pendingTransition!;p.status='waiting';delete p.error;});}else if(task.pendingTransition){await store.transact(d=>{const t=d.tasks.find(t=>t.id===command.taskId)!;if(t.pendingTransition){t.pendingTransition.status='waiting';delete t.pendingTransition.error;}});}await this.dispatchPending();break;
   }
   case 'operation.return':this.assertScriptContextStopped(command.taskId);this.assertProjectRelocation(this.locatedTask(command.taskId).project,'returning to the base project');await this.clearPending(command.taskId);await this.worktrees.returnToBase(command.taskId);break;
   case 'operation.dismiss':await this.dismissFailedAdvance(command.taskId);break;
   case 'retainedCheckout.dismiss':this.dismissRetainedCheckouts(command.paths);break;
   case 'task.move':await this.move(command);this.exceptionalTurn.forget(command.taskId);break;
   case 'task.decide':await this.decide(command);break;
   // Changing the setting forgets a turn that has not settled yet, so enabling — or
   // resuming a paused task — never advances a turn that ended before the change.
   case 'task.autoMode':{const located=this.locatedTask(command.taskId);await this.hubs.hub(located.hubId).setAutoMode(command.taskId,command.enabled);this.turnAdvance.forget(command.taskId);break;}
   case 'task.recordTransition':{const located=this.locatedTask(command.taskId);await this.hubs.hub(located.hubId).recordTransition(command.taskId,command.columnId,command.reason,command.parameters);this.exceptionalTurn.forget(command.taskId);break;}
   case 'task.pause':{const located=this.locatedTask(command.taskId);await this.hubs.hub(located.hubId).pauseTask(command.taskId,command.reason);this.turnAdvance.forget(command.taskId);this.exceptionalTurn.forget(command.taskId);break;}
   case 'task.resume':{const located=this.locatedTask(command.taskId);await this.hubs.hub(located.hubId).transact(draft=>{
     operations.resumeTask(draft,command.taskId,this.hubs.operationDeps());
     // A card the person resumes is an ordinary resume: a milestone-return marker loses its priority.
     const resumed=draft.tasks.find(value=>value.id===command.taskId);
     if(resumed!==undefined)demoteMilestoneReturn(resumed,this.hubs.operationDeps().now());
     // A card resumed into a plan that has no free slot goes to the end of its queue; nothing running is interrupted.
     const at=this.hubs.operationDeps().now();
     const waiting=resumeHold(draft,command.taskId,at,this.ownerWaiting);
     const task=draft.tasks.find(value=>value.id===command.taskId);
     if(waiting!==undefined&&task?.stageEntry!==undefined)task.heldEntry={entryId:task.stageEntry.id,columnId:task.columnId,hold:waiting.hold,mode:'resume',since:at};
    });this.turnAdvance.forget(command.taskId);this.scriptedRuntime?.wake(command.taskId);break;}
   case 'task.runInstruction':await this.runInstruction(command);break;
   case 'schedule.save':{
    const store=this.hubStore(command.hubId);
    const saved=await store.saveSchedule({...(command.scheduleId===undefined?{}:{id:command.scheduleId}),title:command.title,prompt:command.prompt,cron:command.cron,timeZone:command.timeZone,projectId:command.projectId,...(command.model===undefined?{}:{model:command.model}),newConversation:command.newConversation,archiveWhenIdle:command.archiveWhenIdle},command.expectedRevision);
    commandReceipt={kind:'schedule',id:saved.id};
    break;
   }
   case 'schedule.delete':{
    invariant(command.confirmed,'CONFIRMATION_REQUIRED','Confirm deleting the schedule.');
    const store=this.hubStore(command.hubId);
    store.requireSchedule(command.scheduleId);
    const removed=await store.deleteSchedule(command.scheduleId,command.expectedRevision);
    await this.scheduleRuntime?.scheduleDeleted(removed.id);
    break;
   }
   case 'schedule.setEnabled':{const store=this.hubStore(command.hubId);await store.setScheduleEnabled(command.scheduleId,command.enabled,command.expectedRevision);break;}
   case 'schedule.runNow':{const store=this.hubStore(command.hubId);store.requireSchedule(command.scheduleId);await this.requireScheduleRuntime().runNow(store.hubId,command.scheduleId);break;}
  }
  this.scriptedRuntime?.sync();await this.dispatchPending();const snapshot=await this.snapshot({},'cache');return {...snapshot,...(commandReceipt?{commandReceipt}:{}),...(importResult?{workflowImport:importResult}:{})};
 }
 /**
  * The in-memory command guard. It runs before any pending transition is cleared,
  * so a rejected command never discards confirmed workflow state; the queued
  * admission re-checks the same persisted binding before it enqueues.
  */
 private assertDestructiveTarget(taskId:string,expected:string|null,kind:'delete'|'remove'):void{
  const task=this.locatedTask(taskId).task;
  invariant(bindingMatches(task,expected),'WORKTREE_CHANGED','The worktree changed since this confirmation was displayed.');
  const operation=task.operation;
  if(!operation)return;
  const sameFailed=operation.phase==='failed'&&operation.request.kind===kind;
  // An explicit deletion may discard a failed operation that left no unclaimed create
  // attempt and did not start archiving; the deletion owns the checkout binding and
  // retains anything it cannot verify.
  const replaceable=kind==='delete'&&replaceableByDeletion(operation);
  invariant(sameFailed||replaceable,'CONTEXT_OPERATION_PENDING','Resolve the existing context operation before replacing its intent.');
 }
 private async clearPending(taskId:string):Promise<void>{const located=this.locatedTask(taskId);const task=located.task;invariant(task.pendingTransition?.status!=='sending','EXECUTION_ADMISSION_PENDING','Wait until native prompt admission completes.');if(task.pendingTransition)await this.hubs.hub(located.hubId).transact(d=>{delete d.tasks.find(t=>t.id===taskId)!.pendingTransition;});}
 private stageInstructionDeps():StageInstructionDeps{
  return {
   // Admission only reads the card and re-reads it after every await; its writes go through transact.
   locate:taskId=>{const located=this.locatedView(taskId);return {hubId:located.hubId,task:located.task,board:located.board};},
   transact:(hubId,change)=>this.hubs.hub(hubId).transact(change),
   resolveSession:async(task,columnId)=>this.ensureStageConversation(task.id,columnId),
   releaseHeld:async(taskId,columnId,sessionId)=>{await this.releaseHeldMessages(taskId,columnId,sessionId);},
   ...(this.options.stageBatch===undefined?{}:{prepareHeld:this.options.stageBatch.prepare,abandonHeld:this.options.stageBatch.abandon}),
   // The same recipient rule the batch admission uses decides whether the instruction's
   // own first step owns this entry's acceptance.
   retainsEntry:(task,columnId,sessionId)=>{
    const located=this.locator.viewByTask(task.id);
    if(located===undefined||located.task.columnId!==columnId)return false;
    return heldMessagesFor(located.task,columnId).some(message=>addressedConversationId(located.task,message.agent)===sessionId);
   },
   assertExecutionContext:sessionId=>this.assertExecutionContext(sessionId),
   report:error=>this.options.report?.(error),
   deliver:async(sessionId,delivery)=>{
    // A conversation the plugin cannot observe cannot receive a stage instruction:
    // the write would fail at the host, so it is refused with the diagnosis instead.
    this.assertObservableConversation(sessionId);
    await this.sessions.deliverStageInstruction(sessionId,delivery);
   },
   coordinationReleaseFor:(taskId,entryId,requestId)=>{
    if(entryId===undefined)return undefined;
    const located=this.locator.viewByTask(taskId);if(located===undefined)return undefined;
    // The exact identity wins; a release committed for a manual move has no request
    // identity yet, so the entry it belongs to is the fallback binding.
    const pendingReleases=(located.hub.coordination?.releases??[]).filter(value=>value.taskId===taskId&&value.entryId===entryId&&(value.outcome==='pending'||value.outcome==='unconfirmed'));
    const release=pendingReleases.find(value=>value.requestId===requestId)??pendingReleases[0];
    return release===undefined?undefined:{releaseId:release.id,paragraph:release.paragraph,...(release.requestId===undefined?{}:{requestId:release.requestId}),...(release.sessionId===undefined?{}:{sessionId:release.sessionId})};
   },
   classifyDelivery:(sessionId,requestId)=>this.classifyStageDelivery(sessionId,requestId),
  };
 }
  /**
   * The one admission path for a decision choice. The client submits it after its
   * five-second window; the host re-reads the entry, the option, the destination,
   * and the destination's stable identity, then persists exactly one pending
   * transition the drain applies durably. Nothing is recorded when any of them
   * changed in the meantime.
   */
  private async decide(command: Extract<Command, { type: 'task.decide' }>): Promise<void> {
    this.assertContext(command.taskId);
    this.assertProjectRelocation(this.locatedTask(command.taskId).project, 'answering a decision');
    // A task that predates stage entries gets one when the gate first addresses it;
    // the reported entry identifier then binds the choice to that exact entry.
    if (this.locatedTask(command.taskId).task.stageEntry === undefined) await this.ensureDecisionEntry(command.taskId);
    const initial = this.locatedTask(command.taskId);
    const expectedEntryId = command.entryId.length === 0 ? initial.task.stageEntry?.id ?? '' : command.entryId;
    const stage = initial.board.workflow.columns.find(column => column.id === initial.task.columnId);
    invariant(stage?.decision !== undefined, 'DECISION_NOT_AVAILABLE', 'This task is not waiting in a decision stage.');
    invariant(initial.task.stageEntry?.id === expectedEntryId && initial.task.stageEntry.columnId === initial.task.columnId,
      'STALE_DECISION', 'The stage entry changed before the choice was applied.');
    invariant(!initial.task.operation && !blockingDecision(initial.task.pendingTransition), 'TASK_BUSY', 'Resolve the current task operation before deciding.');
    const option = stage.decision.options.find(value => value.id === command.optionId);
    invariant(option !== undefined, 'DECISION_OPTION_GONE', 'The chosen option is no longer authored by this stage.');
    const destination = initial.board.workflow.columns.find(column => column.id === option.to);
    invariant(destination !== undefined, 'INVALID_TARGET', 'The chosen destination stage does not exist.');
    const destinationIdentity = command.destinationIdentity;
    invariant(destinationIdentity === stageIdentityOf(initial.board, option.to), 'STALE_DECISION', 'The destination stage changed before the choice was applied.');
    const note = normalizeDecisionNote(command.note);
    const reason = composeDecisionReason(option, note);
    const instruction = entryInstruction(destination);
    // The destination conversation is resolved when the instruction is delivered, after
    // the placement, so an unavailable agent preset holds the destination entry.
    const latest = this.locatedTask(command.taskId);
    const latestStage = latest.board.workflow.columns.find(column => column.id === latest.task.columnId);
    invariant(latest.task.stageEntry?.id === expectedEntryId && latest.task.stageEntry.columnId === latest.task.columnId,
      'STALE_DECISION', 'The stage entry changed before the choice was applied.');
    invariant(!latest.task.operation && !blockingDecision(latest.task.pendingTransition), 'TASK_BUSY', 'Resolve the current task operation before deciding.');
    const latestOption = latestStage?.decision?.options.find(value => value.id === command.optionId);
    invariant(latestOption !== undefined && latestOption.to === option.to && stageIdentityOf(latest.board, latestOption.to) === destinationIdentity,
      'STALE_DECISION', 'The option or its destination changed before the choice was applied.');
    const transition: PendingTransition = {
      id: randomUUID(), fromColumnId: latest.task.columnId, columnId: destination.id,
      mode: instruction === undefined ? 'move' : 'run', status: 'waiting',
      // The gate's confirm action is the explicit confirmation of this authored route;
      // a decision stage classifies every manual move as restricted, so the drain needs it.
      transitionOverride: true,
      decision: { optionId: command.optionId, ...(note === undefined ? {} : { note }), destinationIdentity }, reason,
      ...(latest.task.stageEntry === undefined ? {} : { sourceEntryId: latest.task.stageEntry.id }),
      ...(stableStageIdentity(latest.board, option.to) === undefined ? {} : { destinationStageIdentity: stableStageIdentity(latest.board, option.to)! }),
      ...(instruction === undefined ? {} : { text: instruction }),
    };
    await this.hubs.hub(latest.hubId).transact(draft => {
      const task = draft.tasks.find(value => value.id === command.taskId);
      const board = task && draft.boards.find(value => value.id === task.boardId);
      invariant(task !== undefined && board !== undefined, 'TASK_NOT_FOUND', 'Task does not exist.');
      invariant(task.stageEntry?.id === expectedEntryId && task.stageEntry.columnId === task.columnId,
        'STALE_DECISION', 'The stage entry changed before the choice was applied.');
      invariant(!task.operation && !blockingDecision(task.pendingTransition), 'TASK_BUSY', 'Resolve the current task operation before deciding.');
      const current = board.workflow.columns.find(column => column.id === task.columnId)?.decision;
      const currentOption = current?.options.find(value => value.id === command.optionId);
      invariant(currentOption !== undefined && currentOption.to === option.to && stageIdentityOf(board, currentOption.to) === destinationIdentity,
        'STALE_DECISION', 'The option or its destination changed before the choice was applied.');
      delete transition.coordination;
      task.pendingTransition = transition;
    });
  }

  /** Establish the stage entry a legacy task lacked before the gate can bind a choice to it. */
  private async ensureDecisionEntry(taskId: string): Promise<void> {
    const found = this.locatedTask(taskId);
    if (found.task.stageEntry !== undefined) return;
    await this.hubs.hub(found.hubId).transact(hub => {
      const task = hub.tasks.find(value => value.id === taskId)!;
      if (task.stageEntry !== undefined) return;
      const board = hub.boards.find(value => value.id === task.boardId)!;
      const stageIdentity = ensureLocalStageIdentity(board, task.columnId, () => randomUUID());
      task.stageEntry = { id: randomUUID(), columnId: task.columnId, stageIdentity, enteredAt: task.createdAt };
      recordCoordinationEntry(hub, board, task, this.hubs.operationDeps().now());
    });
  }

 /**
  * Build one stage-entry request inside the Hub transaction: recheck the source
  * entry and busy state, then evaluate the governing gate. The manual move and the
  * coordination wake pass both write through this one admission path.
  */
 private admitEntryTransition(draft:HubState,input:{taskId:string;expectedFromColumnId:string;expectedSourceEntryId?:string;destinationColumnId:string;mode:'move'|'run';text?:string;reason?:string;beforeTaskId?:string|null;transitionOverride?:boolean}):PendingTransition{
  const task=draft.tasks.find(value=>value.id===input.taskId);
  invariant(task!==undefined,'TASK_NOT_FOUND','Task does not exist.');
  const board=draft.boards.find(value=>value.id===task.boardId);
  invariant(board!==undefined,'BOARD_NOT_FOUND','The task board does not exist.');
  invariant(!task.operation&&!task.pendingTransition&&task.columnId===input.expectedFromColumnId,'REVISION_CONFLICT','Task changed before the transition could be admitted.');
  invariant(task.stageEntry?.id===input.expectedSourceEntryId,'REVISION_CONFLICT','Task changed before the transition could be admitted.');
  const destination=board.workflow.columns.find(value=>value.id===input.destinationColumnId);
  invariant(destination!==undefined,'INVALID_TARGET','The destination stage does not exist.');
  const sameColumn=task.columnId===destination.id;
  const stableDestination=stableStageIdentity(board,destination.id);
  const pending:PendingTransition={id:randomUUID(),fromColumnId:task.columnId,columnId:destination.id,mode:input.mode,status:'waiting',...(task.stageEntry===undefined?{}:{sourceEntryId:task.stageEntry.id}),...(stableDestination===undefined?{}:{destinationStageIdentity:stableDestination}),...(input.transitionOverride===true?{transitionOverride:true}:{}),...(input.beforeTaskId===undefined?{}:{beforeTaskId:input.beforeTaskId}),...(input.reason===undefined?{}:{reason:input.reason}),...(input.text===undefined?{}:{text:input.text})};
  // The gate is evaluated once, by the drain: a held entry places the card and waits there,
  // so the admission records only the authorized request.
  delete pending.coordination;
  task.pendingTransition=pending;
  return pending;
 }
   /** Whether one card currently has pending user work: the fact that prevents a wake. */
  /**
   * Whether a card is waiting for the person, read only from facts already resolved:
   * this runs inside hold evaluation, which must stay synchronous and never start a
   * conversation read. A conversation whose facts are not resolved yet is unknown, and
   * unknown never frees a slot, so it reports false and the card keeps occupying one.
   */
  private ownerWaiting=(taskId:string):boolean=>{
   const located=this.locator.viewByTask(taskId);
   if(located===undefined)return false;
   const resolved=this.attention.resolved(located.task.sessionIds);
   const facts=located.task.sessionIds.flatMap(id=>resolved[id]===undefined?[]:[resolved[id]!]);
   return hasPendingUserWork(mergePendingUserWork(facts.map(value=>value.pending)));
  };
  async pendingUserBusy(taskId:string):Promise<boolean>{
   const located=this.locator.viewByTask(taskId);
   if(located===undefined)return false;
   // Copy the conversation ids before awaiting: the view belongs to the snapshot read here.
   const sessionIds=[...located.task.sessionIds];
   try{
    const facts=await Promise.all(sessionIds.map(id=>this.factsSource.read(id)));
    return hasPendingUserWork(mergePendingUserWork(facts.map(value=>value.pending)));
   }catch(error){this.options.report?.(error);return true;}
  }
  /** One wake and halt reconciliation pass for every plan with committed work or an active activation. */
  private coordinationPass():void{
   if(this.disposed)return;
   for(const hub of this.hubs.hubViews()){
    for(const plan of hub.coordination?.plans??[]){
     const unconfirmed=(plan.lastActive?.wakes??[]).some(wake=>!wake.confirmed)||(plan.halts??[]).some(halt=>!halt.confirmed);
     const active=plan.state==='active'&&plan.lastActive?.activation!==undefined;
     if(!unconfirmed&&!active)continue;
     const key=hub.id+'\u0000'+plan.id;
     if(this.coordinationRuns.has(key)){this.coordinationAgain.add(key);continue;}
     const run=this.runCoordinationPlan(hub.id,plan.id).catch(error=>this.options.report?.(error)).finally(()=>{this.coordinationRuns.delete(key);if(this.coordinationAgain.delete(key))this.coordinationPass();});
     this.coordinationRuns.set(key,run);
    }
   }
  }
  /** The conversation a coordination message lands in: the stage owner for in-progress work, the main conversation for a backlog member. */
  private async coordinationConversation(taskId:string):Promise<string>{
   const located=this.locator.viewByTask(taskId);
   invariant(located!==undefined,'TASK_NOT_FOUND','The target task no longer exists.');
   const task=located.task;const board=located.board;
   if(task.columnId!==board.workflow.initialColumnId){
    const recipientAgent=stageRecipientAgent(board.workflow,undefined,task.columnId);
    if(recipientAgent!==undefined)return (await this.prepareAgentMessageConversation(task.id,recipientAgent)).sessionId;
   }
   return (await this.prepareMessageConversation(task.id)).sessionId;
  }
  /** Compose a plan message as the planning card, with its deterministic delivery identity. */
  private coordinationMessage(plan:CoordinationPlan,hub:HubState,body:string):{text:string;summary:string;senderSessionId:string;senderTaskId:string}{
   const owner=hub.tasks.find(task=>task.id===plan.ownerTaskId);
   const ownerBoard=owner===undefined?undefined:hub.boards.find(board=>board.id===owner.boardId);
   const sender={hubName:hub.name,boardName:ownerBoard?.name??plan.boardId,taskTitle:owner?.title??plan.ownerTaskId,taskId:plan.ownerTaskId};
   return {text:buildTaskMessageText(sender,body),summary:buildTaskMessageSummary(sender.taskTitle),senderSessionId:'coordination-plan:'+plan.id,senderTaskId:plan.ownerTaskId};
  }
  /** Deliver one committed wake once, then confirm its record. */
  private async deliverCoordinationWake(hubId:string,planId:string,activationId:string,taskId:string):Promise<boolean>{
   const read=()=>{
    const hub=this.hubs.viewHub(hubId);
    const plan=hub?.coordination?.plans.find(value=>value.id===planId);
    const activation=plan?.lastActive?.activation;
    const wake=activation?.id===activationId?plan?.lastActive?.wakes?.find(value=>value.taskId===taskId):undefined;
    return {hub,plan,activation,wake};
   };
   let state=read();
   if(state.hub===undefined||state.plan===undefined||state.activation===undefined||state.wake===undefined||state.wake.confirmed)return false;
   if(state.plan.finished?.[taskId]!==undefined){await this.hubs.hub(hubId).transact(d=>dropCoordinationWake(d,planId,activationId,taskId));return false;}
   if(await this.pendingUserBusy(taskId))return false;
   // Views are stale across an await: re-read before using the wake facts.
   state=read();
   if(state.hub===undefined||state.plan===undefined||state.activation===undefined||state.wake===undefined||state.wake.confirmed)return false;
   if(state.plan.finished?.[taskId]!==undefined){await this.hubs.hub(hubId).transact(d=>dropCoordinationWake(d,planId,activationId,taskId));return false;}
   const located=this.locator.viewByTask(taskId);
   if(located===undefined||located.hubId!==hubId)return false;
   const deliveryPort=this.options.taskMessageDelivery;
   invariant(deliveryPort!==undefined,'MESSAGE_DELIVERY_UNAVAILABLE','This host cannot deliver a coordination wake message.');
   const sessionId=await this.coordinationConversation(taskId);
   state=read();
   if(state.hub===undefined||state.plan===undefined||state.activation===undefined||state.wake===undefined||state.wake.confirmed)return false;
   if(state.plan.finished?.[taskId]!==undefined){await this.hubs.hub(hubId).transact(d=>dropCoordinationWake(d,planId,activationId,taskId));return false;}
   const {hub,plan,activation,wake}=state;
   const gates=plan.lastActive?.gates??plan.gates;
   const paragraphs=wake.gateIdsDelivered.map(id=>gates.find(gate=>gate.id===id)?.unlockContext).filter((value):value is string=>value!==undefined&&value.length>0);
   const body=[activation.message,...paragraphs].join('\n\n');
   const composed=this.coordinationMessage(plan,hub,body);
   const delivery:TaskMessageDelivery={requestId:'coordination-wake:'+plan.id+':'+activation.id+':'+taskId,senderSessionId:composed.senderSessionId,senderTaskId:composed.senderTaskId,senderKind:'card',text:composed.text,summary:composed.summary};
   await deliveryPort.deliver(sessionId,delivery);
   await this.hubs.hub(hubId).transact(d=>settleCoordinationWake(d,planId,activationId,taskId,sessionId));
   return true;
  }
  /** Deliver one committed Stop halt once, then confirm its record. */
  private async deliverCoordinationHalt(hubId:string,planId:string,stopId:string,taskId:string):Promise<boolean>{
   const read=()=>{
    const hub=this.hubs.viewHub(hubId);
    const plan=hub?.coordination?.plans.find(value=>value.id===planId);
    const halt=plan?.halts?.find(value=>value.stopId===stopId&&value.taskId===taskId);
    return {hub,plan,halt};
   };
   let state=read();
   if(state.hub===undefined||state.plan===undefined||state.halt===undefined||state.halt.confirmed)return false;
   if(state.plan.finished?.[taskId]!==undefined){await this.hubs.hub(hubId).transact(d=>dropCoordinationHalt(d,planId,stopId,taskId));return false;}
   const located=this.locator.viewByTask(taskId);
   if(located===undefined||located.hubId!==hubId)return false;
   const deliveryPort=this.options.taskMessageDelivery;
   invariant(deliveryPort!==undefined,'MESSAGE_DELIVERY_UNAVAILABLE','This host cannot deliver a coordination halt message.');
   const sessionId=await this.coordinationConversation(taskId);
   // Views are stale across an await: re-read before using the halt facts.
   state=read();
   if(state.hub===undefined||state.plan===undefined||state.halt===undefined||state.halt.confirmed)return false;
   if(state.plan.finished?.[taskId]!==undefined){await this.hubs.hub(hubId).transact(d=>dropCoordinationHalt(d,planId,stopId,taskId));return false;}
   const {hub,plan,halt}=state;
   const composed=this.coordinationMessage(plan,hub,halt.message);
   const delivery:TaskMessageDelivery={requestId:'coordination-halt:'+plan.id+':'+stopId+':'+taskId,senderSessionId:composed.senderSessionId,senderTaskId:composed.senderTaskId,senderKind:'card',text:composed.text,summary:composed.summary};
   await deliveryPort.deliver(sessionId,delivery);
   await this.hubs.hub(hubId).transact(d=>settleCoordinationHalt(d,planId,stopId,taskId,sessionId));
   return true;
  }
  /** Deliver committed wakes and halts and commit any wake the active activation now allows. */
  private async runCoordinationPlan(hubId:string,planId:string):Promise<void>{
   const attempted=new Set<string>();
   for(let attempt=0;attempt<1000;attempt++){
    if(this.disposed)return;
    const hub=this.hubs.viewHub(hubId);if(hub===undefined)return;
    const plan=(hub.coordination?.plans??[]).find(value=>value.id===planId);if(plan===undefined)return;
    let progress=false;
    const activation=plan.lastActive?.activation;
    if(activation!==undefined){
     for(const wake of [...(plan.lastActive?.wakes??[])]){
      if(wake.confirmed)continue;
      const key='wake:'+activation.id+':'+wake.taskId;
      if(attempted.has(key))continue;
      attempted.add(key);
      try{if(await this.deliverCoordinationWake(hubId,planId,activation.id,wake.taskId))progress=true;}
      catch(error){this.options.report?.(error);}
     }
    }
    for(const halt of [...(plan.halts??[])]){
     if(halt.confirmed)continue;
     const key='halt:'+halt.stopId+':'+halt.taskId;
     if(attempted.has(key))continue;
     attempted.add(key);
     try{if(await this.deliverCoordinationHalt(hubId,planId,halt.stopId,halt.taskId))progress=true;}
     catch(error){this.options.report?.(error);}
    }
    if(plan.state==='active'&&activation!==undefined){
     const fresh=this.hubs.viewHub(hubId);
     const current=fresh?.coordination?.plans.find(value=>value.id===planId);
     if(fresh!==undefined&&current?.lastActive?.activation?.id===activation.id){
      const busy=new Set<string>();
      for(const member of [...current.members]){if(await this.pendingUserBusy(member))busy.add(member);}
      // Views are stale across the pending-work awaits: wake from the current snapshot.
      const latest=this.hubs.viewHub(hubId);
      const currentPlan=latest?.coordination?.plans.find(value=>value.id===planId);
      if(latest!==undefined&&currentPlan?.lastActive?.activation?.id===activation.id){
       const preliminary=wakeAnalysis(latest,currentPlan,{maxParallel:activation.maxParallel,activationId:activation.id,nativeBusy:id=>busy.has(id)});
       if(preliminary.wakeable.length>0){
        const added=await this.hubs.hub(hubId).transact(draft=>recordCoordinationWakes(draft,planId,{nativeBusy:id=>busy.has(id)},this.hubs.operationDeps()));
        if(added.length>0)progress=true;
       }
      }
     }
    }
    if(!progress)return;
   }
  }
 private async move(command:Extract<Command,{type:'task.move'}>):Promise<void>{
  this.assertContext(command.taskId);this.assertNoHandoffAdmission(command.taskId);const located=this.locatedTask(command.taskId);const store=this.hubs.hub(located.hubId);const state=store.snapshot();const task=located.task;const board=state.boards.find(b=>b.id===task.boardId);invariant(board,'BOARD_NOT_FOUND','The task board does not exist.');const column=board.workflow.columns.find(c=>c.id===command.columnId);
  const sameColumn=task.columnId===column?.id;
  invariant(!task.pendingTransition,'TASK_BUSY','Resolve the already confirmed transition first.');
  invariant(column,'INVALID_TARGET','The destination stage does not exist.');
  const access=transitionAccess(board.workflow,task.columnId,column.id);
  if(!sameColumn)invariant(access==='allowed'||(access==='restricted'&&command.overrideTransition===true),'TRANSITION_NOT_ALLOWED',access==='restricted'?'This workflow transition requires explicit confirmation.':'This workflow transition is not allowed.');
  if(command.beforeTaskId!==undefined&&command.beforeTaskId!==null){
   const anchor=state.tasks.find(candidate=>candidate.id===command.beforeTaskId);
   invariant(anchor&&anchor.id!==task.id&&anchor.columnId===column.id&&anchor.boardId===board.id,'INVALID_TARGET','The placement anchor must be another task in the destination stage.');
  }
  await store.transact(d=>{
   this.admitEntryTransition(d,{taskId:task.id,expectedFromColumnId:task.columnId,expectedSourceEntryId:task.stageEntry?.id,destinationColumnId:column.id,mode:'move',...(access==='restricted'&&command.overrideTransition===true?{transitionOverride:true}:{}),...(command.beforeTaskId===undefined?{}:{beforeTaskId:command.beforeTaskId})});
  });
 }
 private async runInstruction(command:Extract<Command,{type:'task.runInstruction'}>):Promise<void>{
  this.assertContext(command.taskId);
  this.assertProjectRelocation(this.locatedTask(command.taskId).project,'running a stage instruction');
  const pending=this.locatedTask(command.taskId).task.pendingTransition;
  // A failed host advance — automatic or declared — is recovered by running the
  // entry it left unresolved, with the justification it kept and the delivery
  // identity it was admitted with: a replay then never sends the instruction twice,
  // and a delivery that never landed is still attempted.
  const recovering=pending!==undefined&&pending.origin!==undefined&&pending.status==='failed'?pending:undefined;
  invariant(pending===undefined||recovering!==undefined,'TASK_BUSY','Resolve the confirmed transition first.');
  const coordination=this.pendingCoordinationRelease(command.taskId);
  let destinationSession=coordination?.sessionId;
  if(coordination!==undefined){
   destinationSession=destinationSession??await this.ensureStageConversation(command.taskId,command.columnId);
   const hubId=this.locatedTask(command.taskId).hubId;
   await this.hubs.hub(hubId).transact(d=>{const release=(d.coordination?.releases??[]).find(value=>value.id===coordination.releaseId);if(release!==undefined&&release.sessionId===undefined)release.sessionId=destinationSession;});
  }
  await admitStageInstruction(this.stageInstructionDeps(),{
   taskId:command.taskId,columnId:command.columnId,instruction:command.expectedInstruction,reviewedInstruction:command.expectedInstruction,expectedEnteredAt:command.expectedEnteredAt,
   ...(destinationSession===undefined?{}:{sessionId:destinationSession}),
   ...(coordination?.requestId!==undefined?{requestId:coordination.requestId}:recovering===undefined?{}:{requestId:recovering.id}),
   ...(recovering===undefined||recovering.reason===undefined?{}:{transition:{fromColumnId:recovering.fromColumnId,reason:recovering.reason}}),
   ...(coordination===undefined?{}:{coordination}),
  });
 }
 private expireExceptionalTurn(taskId:string,id:string):Promise<void>{
  return this.serial(()=>this.expireExceptionalTurnNow(taskId,id));
 }
 private async expireExceptionalTurnNow(taskId:string,id:string):Promise<void>{
  if(this.exceptionalAdmissionTasks.has(taskId))return;
  const located=this.locator.viewByTask(taskId);if(!located)return;
  await this.hubs.hub(located.hubId).transact(draft=>{operations.clearExceptionalTransition(draft,taskId,id,this.hubs.operationDeps());});
 }
 /** Wait for the host activity projection, then re-read it in the command lane. */
 private async settleExceptionalTurn(taskId:string,identity:ExceptionalTransitionIdentity,isObserved:()=>boolean):Promise<void>{
  try{
   for(let attempt=0;attempt<TURN_ADVANCE_SETTLE_ATTEMPTS;attempt++){
    await new Promise<void>(resolve=>setTimeout(resolve,TURN_ADVANCE_SETTLE_MS));
    if(!isObserved())return;
    const located=this.locator.viewByTask(taskId);if(!located){return;}
    const facts=new Map(await Promise.all(located.task.sessionIds.map(async id=>[id,await this.factsSource.read(id)] as const)));
    const decision=resolveAdvanceDecision(located.task,facts);
    if(decision.kind==='running'&&decision.sessions.includes(identity.sessionId)&&attempt+1<TURN_ADVANCE_SETTLE_ATTEMPTS)continue;
    if(decision.kind!=='advance'){await this.expireExceptionalTurn(taskId,identity.id);return;}
    await this.serial(async()=>{
     if(!isObserved())return;
     const latest=this.locator.viewByTask(taskId);if(!latest)return;
     const currentFacts=new Map(await Promise.all(latest.task.sessionIds.map(async id=>[id,await this.factsSource.read(id)] as const)));
     if(resolveAdvanceDecision(latest.task,currentFacts).kind!=='advance'){await this.expireExceptionalTurnNow(taskId,identity.id);return;}
     this.exceptionalAdmissionTasks.add(taskId);
     let release=true;
     try{
      await admitExceptionalTurnAdvance({
       locate:id=>this.locatedTask(id),transact:(hubId,change)=>this.hubs.hub(hubId).transact(change),
       pending:task=>readPendingUserWork(this.factsSource,task.sessionIds),
       ready:async task=>{const withoutPrepared={...task};delete withoutPrepared.pendingTransition;const facts=new Map(await Promise.all(task.sessionIds.map(async id=>[id,await this.factsSource.read(id)] as const)));return resolveAdvanceDecision(withoutPrepared,facts).kind==='advance';},
       reconcileFinalization:(hubId,id,pendingId,exceptionId)=>this.hubs.reconcileExceptionalFinalization(hubId,id,pendingId,exceptionId),
       dispatch:async()=>{},report:error=>this.options.report?.(error),
      },taskId,identity,isObserved);
     }catch(error){if(error instanceof KanbanError&&error.code==='EXCEPTION_CLEANUP_FAILED')release=false;throw error;}
     finally{if(release){this.exceptionalAdmissionTasks.delete(taskId);await this.dispatchPending();}}
    });
    return;
   }
  }catch(error){this.options.report?.(error);if(!(error instanceof KanbanError&&error.code==='EXCEPTION_CLEANUP_FAILED'))await this.expireExceptionalTurn(taskId,identity.id);}
 }
 private admitTurnAdvance(taskId:string,plan:AutoAdvancePlan,origin:AdvanceOrigin,isCurrent:()=>boolean,ownerSessions:readonly string[]):Promise<void>{
  // The drain shares the command lane, so a pause or resume queued ahead of this
  // admission must still win: the settle's own generation decides.
  return this.serial(()=>isCurrent()?this.admitTurnAdvanceNow(taskId,plan,origin,isCurrent,ownerSessions):Promise.resolve());
 }
 /** The serialized adapter around the one turn-end advance admission path. */
 private admitTurnAdvanceNow(taskId:string,plan:AutoAdvancePlan,origin:AdvanceOrigin,isCurrent:()=>boolean,ownerSessions:readonly string[]):Promise<void>{
  return admitTurnAdvance({
   locate:taskId=>{const located=this.locator.viewByTask(taskId);invariant(located,'TASK_NOT_FOUND','Task does not exist.');return located;},
   transact:(hubId,change)=>this.hubs.hub(hubId).transact(change),
   pending:task=>readPendingUserWork(this.factsSource,task.sessionIds),
   dispatch:()=>this.dispatchPending(),
   report:error=>this.options.report?.(error),
   ownerWaiting:this.ownerWaiting,
  },taskId,plan,origin,isCurrent,ownerSessions);
 }
 private async dismissFailedAdvance(taskId:string):Promise<void>{
  const located=this.locatedTask(taskId);const pending=located.task.pendingTransition;
  invariant(!located.task.operation,'CONTEXT_OPERATION_PENDING','Resolve the context operation before dismissing an automatic advance.');
  invariant(pending?.origin!==undefined,'INVALID_TARGET','Only a host advance can be dismissed.');
  invariant(pending.status==='failed','TASK_BUSY','Only a failed host advance can be dismissed.');
  await this.hubs.hub(located.hubId).transact(d=>{const value=d.tasks.find(candidate=>candidate.id===taskId);if(value?.pendingTransition!==undefined&&value.pendingTransition.origin!==undefined&&value.pendingTransition.status==='failed')delete value.pendingTransition;});
 }
 private async pauseAutoMode(taskId:string,reason:AutoModePauseReason,message:string|undefined,expectedColumnId:string):Promise<void>{
  const located=this.locatedTask(taskId);
  await this.hubs.hub(located.hubId).pauseAutoMode(taskId,{reason,at:new Date().toISOString(),...(message!==undefined?{message}:{})},expectedColumnId);
 }
 private async failPending(hubId:string,taskId:string,id:string,error:unknown):Promise<void>{await this.hubs.hub(hubId).transact(d=>{const t=d.tasks.find(t=>t.id===taskId);if(t?.pendingTransition?.id===id){t.pendingTransition.status='failed';t.pendingTransition.error=problem(error);}});}
 private dispatchPending():Promise<void>{
  if(this.disposed)return Promise.resolve();
  this.pendingTransitions.refresh(this.locator.summaries());
  if(this.pendingTransitions.empty&&this.drivePromise===undefined)return Promise.resolve();
  if(this.drivePromise){this.driveAgain=true;return this.drivePromise;}
  const running=Promise.resolve().then(()=>this.drainPending());
  this.drivePromise=running.finally(()=>{this.drivePromise=undefined;});
  return this.drivePromise;
 }
 /** The frozen paragraph of the committed release this entry still owes, if any. */
 private pendingCoordinationRelease(taskId:string):{releaseId:string;paragraph?:string;requestId?:string;sessionId?:string}|undefined{
  const located=this.locator.viewByTask(taskId);if(located===undefined)return undefined;
  const entryId=located.task.stageEntry?.id;if(entryId===undefined)return undefined;
  const release=(located.hub.coordination?.releases??[]).find(value=>value.taskId===taskId&&value.entryId===entryId&&(value.outcome==='pending'||value.outcome==='unconfirmed'));
  return release===undefined?undefined:{releaseId:release.id,...(release.paragraphDelivered===undefined||release.paragraphDelivered==='entry'?{paragraph:release.paragraph}:{}),...(release.requestId===undefined?{}:{requestId:release.requestId})};
 }
 /** Entries a plan holds in a destination that are being released right now, one pass per card. */
 private readonly heldReleases=new Map<string,Promise<void>>();
 private readonly heldAgain=new Set<string>();
 /**
  * Release every held entry whose gate and slot now allow it. It runs on every Hub
  * change and at startup: a milestone, a freed slot, a Start, or a patch can each be
  * the edge that makes a held entry eligible. It reads Hub state only and never polls.
  */
 private heldEntryReleasePass():void{
  if(this.disposed)return;
  for(const hub of this.hubs.hubViews()){
   // A member that sits in a stage whose own gate still waits for a milestone gives its slot back:
   // it is marked as a resumed entry and returns through the queue once the milestone is proven.
   for(const blocked of blockedMembersToMark(hub as HubState)){
    if(this.heldReleases.has(blocked.taskId)){this.heldAgain.add(blocked.taskId);continue;}
    const hubId=hub.id;
    const mark=this.hubs.hub(hubId).transact(draft=>{markBlockedMember(draft,blocked.planId,blocked.taskId,this.hubs.operationDeps().now());}).then(()=>undefined).catch(error=>this.options.report?.(error)).finally(()=>{this.heldReleases.delete(blocked.taskId);if(this.heldAgain.delete(blocked.taskId))this.heldEntryReleasePass();});
    this.heldReleases.set(blocked.taskId,mark);
   }
   for(const task of hub.tasks){
    if(task.heldEntry===undefined)continue;
    if(this.heldReleases.has(task.id)){this.heldAgain.add(task.id);continue;}
    const board=hub.boards.find(value=>value.id===task.boardId);if(board===undefined)continue;
    const decision=evaluateCoordinationEntry(hub as HubState,board,task.id,task.heldEntry.columnId,{nativeBusy:this.ownerWaiting,placed:true});
    if(decision.kind==='hold'){
     // The marker states the facts the entry waits on: a Stop, a patch, or a proven
     // milestone changes them without releasing anything, so keep the record honest.
     if(!sameCoordinationHold(task.heldEntry.hold,decision.hold)){
      const taskId=task.id;const hubId=hub.id;const entryId=task.heldEntry.entryId;const next=decision.hold;
      if(!this.heldReleases.has(taskId)){
       const refresh=this.hubs.hub(hubId).transact(draft=>{const current=draft.tasks.find(value=>value.id===taskId);if(current?.heldEntry?.entryId===entryId&&!sameCoordinationHold(current.heldEntry.hold,next))current.heldEntry.hold={...next,at:this.hubs.operationDeps().now()};}).then(()=>undefined).catch(error=>this.options.report?.(error)).finally(()=>{this.heldReleases.delete(taskId);if(this.heldAgain.delete(taskId))this.heldEntryReleasePass();});
       this.heldReleases.set(taskId,refresh);
      }
     }
     continue;
    }
    // A card that is paused or waiting for the person is not released: it would not occupy
    // the slot it is given. The edge that clears the pause or the question re-enters this pass.
    if(task.autoMode?.hold!==undefined||task.autoMode?.pause!==undefined||this.ownerWaiting(task.id))continue;
    const taskId=task.id;
    const attempt=this.releaseHeldEntry(hub.id,taskId).catch(error=>this.options.report?.(error)).finally(()=>{this.heldReleases.delete(taskId);if(this.heldAgain.delete(taskId))this.heldEntryReleasePass();});
    this.heldReleases.set(taskId,attempt);
   }
  }
 }
 /**
  * Release one held entry: in a single transaction re-read the live plan and gate,
  * prove the milestone, commit the release with its frozen paragraph, and clear the
  * marker. Then deliver exactly what the marker owes, once, under the identity the
  * transition was admitted with, so a restart between the two never sends twice.
  */
 private async releaseHeldEntry(hubId:string,taskId:string):Promise<void>{
  // A release delivers into the card's conversations, so it waits for the same native
  // authority an advance would: no running turn, no question or approval for the person.
  const located=this.locator.viewByTask(taskId);
  if(located===undefined)return;
  let facts;
  try{facts=await Promise.all([...located.task.sessionIds].map(id=>this.factsSource.read(id)));}
  catch(error){this.options.report?.(error);return;}
  if(facts.some(value=>value.running))return;
  if(hasPendingUserWork(mergePendingUserWork(facts.map(value=>value.pending))))return;
  const commitment=await this.hubs.hub(hubId).transact(draft=>{
   const task=draft.tasks.find(value=>value.id===taskId);
   const board=task&&draft.boards.find(value=>value.id===task.boardId);
   const held=task?.heldEntry;
   if(!task||!board||held===undefined)return undefined;
   // A marker that does not name the card's current entry is stale and is dropped.
   if(task.stageEntry?.id!==held.entryId||task.columnId!==held.columnId){delete task.heldEntry;return undefined;}
   if(task.autoMode?.hold!==undefined||task.autoMode?.pause!==undefined)return undefined;
   const decision=evaluateCoordinationEntry(draft,board,task.id,held.columnId,{nativeBusy:this.ownerWaiting,placed:true});
   if(decision.kind==='hold')return undefined;
   const at=this.hubs.operationDeps().now();
   const column=board.workflow.columns.find(value=>value.id===held.columnId);
   const instructed=held.mode==='run'||entryInstruction(column)!==undefined;
   let release:{releaseId:string;paragraph?:string}|undefined;
   // A resumed card already had this entry released; it commits no second release.
   if(decision.kind==='release'&&held.mode!=='resume'){
    const stageIdentity=currentStageIdentity(board,held.columnId);
    if(stageIdentity===undefined)return undefined;
    const committed=commitCoordinationRelease(draft,{planId:decision.planId,gateId:decision.gateId,planRevision:decision.planRevision,taskId:task.id,columnId:held.columnId,stageIdentity,paragraph:decision.paragraph,paragraphDelivered:decision.paragraphDelivered,outcome:instructed?'pending':'no-turn',entryId:held.entryId,...(held.mode==='run'?{requestId:held.requestId??'stage-instruction:'+task.id+':'+held.entryId}:{requestId:'stage-instruction:'+task.id+':'+held.entryId})},this.hubs.operationDeps());
    release={releaseId:committed.id,...(decision.paragraphDelivered==='entry'?{paragraph:committed.paragraph}:{})};
   }
   // A saved script result routed into this entry owes its handoff to the release, with the
   // gate's paragraph once, exactly as an entry that was never held would have carried it.
   const handoff=task.scriptedHandoff;
   if(release?.paragraph!==undefined&&handoff!==undefined&&handoff.entryId===held.entryId&&handoff.instruction!==undefined&&!handoff.acceptedAt)handoff.instruction=handoff.instruction+'\n\n'+release.paragraph;
   // The milestone is proven now, not when the card arrived in the column.
   const snapshot={...held};
   // A resumed card keeps its marker until its "you may continue" message is delivered, so a
   // failed delivery is retried by the next pass instead of being lost with the marker.
   if(held.mode!=='resume')delete task.heldEntry;
   if(held.mode!=='resume')recordCoordinationEntry(draft,board,task,at);
   return {held:snapshot,release};
  });
  if(commitment===undefined)return;
  const {held,release}=commitment;
  if(held.mode==='resume'){
   await this.deliverResume(hubId,taskId,held);
   await this.hubs.hub(hubId).transact(draft=>{const current=draft.tasks.find(value=>value.id===taskId);if(current?.heldEntry?.entryId===held.entryId)delete current.heldEntry;});
   return;
  }
  // A scripted result routed into this entry owes its handoff to the release as well.
  void this.dispatchScriptedHandoffs().catch(error=>this.options.report?.(error));
  if(held.mode==='run'&&held.text!==undefined){
   const destinationSession=await this.ensureStageConversation(taskId,held.columnId);
   if(release!==undefined)await this.hubs.hub(hubId).transact(d=>{const record=(d.coordination?.releases??[]).find(value=>value.id===release.releaseId);if(record!==undefined&&record.sessionId===undefined)record.sessionId=destinationSession;});
   await admitStageInstruction(this.stageInstructionDeps(),{taskId,columnId:held.columnId,instruction:held.text,sessionId:destinationSession,...(held.requestId===undefined?{}:{requestId:held.requestId}),...(release===undefined?{}:{coordination:release}),...(held.reason===undefined||held.fromColumnId===undefined?{}:{transition:{fromColumnId:held.fromColumnId,reason:held.reason}})});
  }
  await this.onStagePlaced(taskId,held.columnId);
 }
 /** A resumed card that waited for a slot is told once that it may continue. */
 private async deliverResume(hubId:string,taskId:string,held:HeldEntry):Promise<void>{
  const hub=this.hubs.viewHub(hubId);
  const plan=(hub?.coordination?.plans??[]).find(value=>value.id===held.hold.planId);
  const activation=plan?.lastActive?.activation;
  const port=this.options.taskMessageDelivery;
  if(hub===undefined||plan===undefined||activation===undefined||port===undefined)return;
  const sessionId=await this.coordinationConversation(taskId);
  const composed=this.coordinationMessage(plan,hub as HubState,activation.message);
  await port.deliver(sessionId,{requestId:'coordination-resume:'+plan.id+':'+taskId+':'+held.entryId,senderSessionId:composed.senderSessionId,senderTaskId:composed.senderTaskId,senderKind:'card',text:composed.text,summary:composed.summary});
 }
 /**
  * Release every retained first execution whose reviewed plan now allows it. This
  * runs on repository changes and at startup: a milestone, a Start, or a patch that
  * removed a gate can all be the edge that makes a held creation eligible.
  */
 private deferredReleasePass():void{
  if(this.disposed)return;
  for(const taskId of this.hubs.coordinatedTaskIds()){
   if(this.deferredStarts.has(taskId)){this.deferredAgain.add(taskId);continue;}
   const located=this.locator.viewByTask(taskId);if(located===undefined)continue;
   const status=located.task.deferredFirstStart?.status;if(status!=='held'&&status!=='released')continue;
   const deferred=located.task.deferredFirstStart!;
   const plan=(located.hub.coordination?.plans??[]).find(value=>value.id===deferred.planId);
   if(status==='held'&&(plan===undefined||plan.state!=='active'))continue;
   if(status==='held'&&evaluateCoordinationEntry(located.hub,located.board,located.task.id,deferred.columnId).kind==='hold')continue;
   const attempt=this.releaseDeferredFirstStart(located).catch(error=>this.options.report?.(error)).finally(()=>{this.deferredStarts.delete(taskId);if(this.deferredAgain.delete(taskId))this.deferredReleasePass();});
   this.deferredStarts.set(taskId,attempt);
  }
 }
 /**
  * Decide and freeze one planned first start in a single transaction, so eligibility
  * is read against the live plan: a Stop or Start queued in between can never leave a
  * release behind a stopped plan or lose the one commitment this entry owns.
  */
 private async releaseDeferredFirstStart(located:LocatedTaskView):Promise<void>{
  const commitment=await this.hubs.hub(located.hubId).transact(draft=>{
   const task=draft.tasks.find(value=>value.id===located.task.id);
   const board=task&&draft.boards.find(value=>value.id===task.boardId);
   const deferred=task?.deferredFirstStart;
   if(!task||!board||deferred===undefined||(deferred.status!=='held'&&deferred.status!=='released'))return undefined;
   const mode=deferred.mode??'agent';
   // A released intent already owns its commitment: a later Stop does not cancel the
   // delivery, but a held one still needs the live plan and gate to decide.
   const alreadyCommitted=deferred.status==='released';
   const plan=(draft.coordination?.plans??[]).find(value=>value.id===deferred.planId);
   if(!alreadyCommitted&&(plan===undefined||plan.state!=='active'))return undefined;
   const decision=alreadyCommitted?{kind:'none' as const}:evaluateCoordinationEntry(draft,board,task.id,deferred.columnId);
   if(decision.kind==='hold')return undefined;
   const entryId=task.stageEntry?.id;
   // One release per entry: a retried admission reuses the release this entry already
   // owns, with its exact native identity, instead of entering the gate again.
   let release=(draft.coordination?.releases??[]).find(value=>value.taskId===task.id&&value.entryId===entryId&&(value.outcome==='pending'||value.outcome==='unconfirmed'));
   if(decision.kind==='release'&&release===undefined){
    const stageIdentity=currentStageIdentity(board,deferred.columnId);
    if(stageIdentity===undefined)return undefined;
    release=commitCoordinationRelease(draft,{planId:decision.planId,gateId:decision.gateId,planRevision:decision.planRevision,taskId:task.id,columnId:deferred.columnId,stageIdentity,paragraph:decision.paragraph,paragraphDelivered:decision.paragraphDelivered,outcome:mode==='scripted'?'no-turn':'pending',...(entryId===undefined?{}:{entryId}),...(mode==='scripted'?{}:{requestId:deferred.deliveryId})},this.hubs.operationDeps());
   }
   if(mode==='scripted'){
    // The plan authorized the scripted entry; the supervisor then captures, edits
    // trust, and resolves parameters exactly as it does for an ordinary entry.
    task.deferredFirstStart!.status='released';
    return {mode:'scripted' as const};
   }
   // The agent start carries the same durable commitment before the native admission.
   task.deferredFirstStart!.status='released';
   return {mode:'agent' as const,deliveryId:deferred.deliveryId,columnId:deferred.columnId,enteredAt:deferred.enteredAt,...(deferred.instruction===undefined?{}:{instruction:deferred.instruction}),...(release===undefined?{}:{releaseId:release.id,...(release.paragraphDelivered===undefined||release.paragraphDelivered==='entry'?{paragraph:release.paragraph}:{})})};
  });
  if(commitment===undefined)return;
  if(commitment.mode==='scripted'){this.scriptedRuntime?.sync();return;}
  try{
   const prepared=await this.startFirstExecutionNow(located.task.id,{send:true,columnId:commitment.columnId,expectedEnteredAt:commitment.enteredAt,...(commitment.instruction===undefined?{}:{expectedInstruction:commitment.instruction}),deferred:{deliveryId:commitment.deliveryId}});
   await this.finalizeDeferredStart(located.task.id,commitment.deliveryId,{status:'started',sessionId:prepared.sessionId});
  }catch(error){
   await this.finalizeDeferredStart(located.task.id,commitment.deliveryId,{status:'failed',error:recordedProblem(error)});
  }
 }
 private async finalizeDeferredStart(taskId:string,deliveryId:string,outcome:{status:'started'|'failed';sessionId?:string;error?:Problem}):Promise<void>{
  for(let attempt=0;attempt<3;attempt++){
   const located=this.locator.viewByTask(taskId);if(located===undefined)return;
   try{
    await this.hubs.hub(located.hubId).transact(draft=>{
     const task=draft.tasks.find(value=>value.id===taskId);if(task===undefined)return;
     if(!settleDeferredFirstStart(task,deliveryId,outcome,new Date().toISOString()))return;
     if(outcome.status==='started'&&task.instructionPending?.columnId===task.deferredFirstStart?.columnId&&task.instructionPending?.enteredAt===task.deferredFirstStart?.enteredAt)delete task.instructionPending;
    });
    return;
   }catch(error){if(attempt===2){this.options.report?.(error);return;}await new Promise<void>(resolve=>setTimeout(resolve,0));}
  }
 }
 private async drainPending():Promise<void>{
  if(this.disposed)return;if(this.driving){this.driveAgain=true;return;}this.driving=true;
  try{do{this.driveAgain=false;this.pendingTransitions.refresh(this.locator.summaries());for(const taskId of [...this.pendingTransitions.list()]){const located=this.locator.viewByTask(taskId);const task=located?.task;const pending=task?.pendingTransition;if(!located||!task||!pending||pending.status!=='waiting'||pending.exceptionUnfinalized!==undefined||task.operation||this.exceptionalAdmissionTasks.has(task.id)||this.scriptedSurface.isReserved(task.id)||(pending.worktreeRequest&&task.worktree?.status!=='ready'))continue;const store=this.hubs.hub(located.hubId);
   // A same-column request is a reorder, never an entry: it faces no gate, sends no
   // context, and releases nothing.
   const reorder=pending.fromColumnId===pending.columnId;
   // The gate and the guards are re-read on every change edge, never polled: a hold
   // that already states these facts writes nothing and waits for its milestone.
   const preview=reorder?{kind:'none' as const}:evaluateCoordinationEntry(located.hub,located.board,task.id,pending.columnId,{nativeBusy:this.ownerWaiting});
   if(preview.kind==='hold'&&sameCoordinationHold(pending.coordination,preview.hold))continue;
   // A retained request waits for the same authority the admission observed. A new
   // approval, question, queued prompt, or context operation holds it here; the
   // native event that clears the last one re-enters this drain.
   // Only a retained entry or a gate release re-reads native authority here. An
   // ordinary move already passed its admission check; re-reading an unreadable
   // conversation would stall it instead of letting the run action report the cause.
   const guarded=!reorder&&(pending.coordination!==undefined||preview.kind==='release');
   if(guarded){
    // Preserve the request until the same current native authority an advance would
    // require clears: a running turn is work in flight, not an idle conversation.
    let facts;
    try{facts=await Promise.all(task.sessionIds.map(id=>this.factsSource.read(id)));}
    catch(error){this.options.report?.(error);continue;}
    if(facts.some(value=>value.running))continue;
    if(hasPendingUserWork(mergePendingUserWork(facts.map(value=>value.pending))))continue;
   }
   // The pending transition distinguishes a declared transition from an automatic
   // advance; an absent origin is the operator's own move.
   const decision=pending.decision;const origin:StageEntryOrigin=decision!==undefined?('decision:'+decision.optionId) as StageEntryOrigin:pending.origin==='agent'?'agent':pending.origin==='auto'?'auto':'manual';
   try{
    const placement=await store.transact(d=>{
     const t=d.tasks.find(t=>t.id===task.id)!;
     invariant(t.pendingTransition?.id===pending.id&&!t.operation,'REVISION_CONFLICT','Task context changed during transition.');
     const state=d.boards.find(b=>b.id===t.boardId)!;
     // The saved request is bound to its exact source entry and stable destination:
     // a renamed stage is followed, a replaced one is refused, never retargeted.
     const destinationId=reorder?pending.columnId:resolvedDestinationId(state,pending);
     invariant(t.columnId===pending.fromColumnId||t.columnId===destinationId,'REVISION_CONFLICT','Task column changed during transition.');
     if(decision!==undefined&&t.columnId!==destinationId){const source=state.workflow.columns.find(column=>column.id===pending.fromColumnId);const option=source?.decision?.options.find(option=>option.id===decision.optionId);invariant(option!==undefined&&option.to===destinationId&&stageIdentityOf(state,destinationId)===decision.destinationIdentity,'STALE_DECISION','The option or its destination changed before the choice was applied.');}
     if(t.columnId!==destinationId)invariant(pending.transitionOverride===true||canTransition(state.workflow,t.columnId,destinationId),'TRANSITION_NOT_ALLOWED','The workflow no longer permits this transition.');
     if(pending.parameters!==undefined||(pending.origin==='agent'&&pending.transitionOverride===true)){const destination=state.workflow.columns.find(column=>column.id===destinationId);const names=declaredParameterNames(destination?.scripted?.params);if(names.length>0||pending.parameters!==undefined){const checked=validateParameterValues(names,pending.parameters);invariant(checked.ok,'INVALID_PARAMETERS',checked.ok?'':checked.message);}}
     // A retried delivery of an entry this request already placed reuses the release
     // it owns; it never re-enters the gate or commits a second record.
     const alreadyPlaced=!reorder&&t.columnId===destinationId;
     // The source entry binds a request that has not placed yet. Once placed, a retry
     // of the destination delivery owns only the destination entry.
     if(!alreadyPlaced&&pending.sourceEntryId!==undefined)invariant(t.stageEntry?.id===pending.sourceEntryId,'TRANSITION_STALE','The request was admitted for a different source entry.');
     let release:{releaseId:string;paragraph?:string}|undefined;
     if(!alreadyPlaced){
      const coordination=reorder?{kind:'none' as const}:evaluateCoordinationEntry(d,state,t.id,destinationId,{nativeBusy:this.ownerWaiting});
      // A request retained at its source before the upgrade keeps that behavior until it releases.
      const legacyRetained=t.pendingTransition?.coordination!==undefined;
      if(coordination.kind==='hold'&&legacyRetained){if(!sameCoordinationHold(t.pendingTransition?.coordination,coordination.hold))t.pendingTransition!.coordination={...coordination.hold,at:this.hubs.operationDeps().now()};return {kind:'held' as const};}
      if(coordination.kind==='hold'){
       // The card moves now; the destination instruction, held messages, plan context, and
       // script run wait for its turn. The marker keeps exactly what the release delivers.
       const heldAt=this.hubs.operationDeps().now();
       operations.placeTask(d,t.id,destinationId,placementFromAnchor(pending.beforeTaskId),nextEnteredAt(),{retainAgentPause:pending.origin!==undefined,origin,at:heldAt,...(pending.parameters===undefined?{}:{parameters:pending.parameters}),...(decision===undefined?{}:{decision})});
       if(t.stageEntry===undefined)return {kind:'held' as const};
       withholdEntryFact(d,t.stageEntry.id);
       t.heldEntry={entryId:t.stageEntry.id,columnId:destinationId,hold:{...coordination.hold,at:heldAt},mode:pending.mode,since:heldAt,...(pending.text===undefined?{}:{text:pending.text}),...(pending.mode==='run'?{requestId:pending.id}:{}),...(pending.reason===undefined?{}:{reason:pending.reason}),fromColumnId:pending.fromColumnId};
       delete t.pendingTransition;
       return {kind:'held' as const};
      }
      if(t.pendingTransition?.coordination!==undefined)delete t.pendingTransition.coordination;
      if(coordination.kind==='release'){const stageIdentity=currentStageIdentity(state,destinationId);invariant(stageIdentity!==undefined,'INVALID_TARGET','The destination stage identity is unavailable.');const destinationColumn=state.workflow.columns.find(column=>column.id===destinationId);const instructed=pending.mode==='run'||entryInstruction(destinationColumn)!==undefined;const committed=commitCoordinationRelease(d,{planId:coordination.planId,gateId:coordination.gateId,planRevision:coordination.planRevision,taskId:t.id,columnId:destinationId,stageIdentity,paragraph:coordination.paragraph,paragraphDelivered:coordination.paragraphDelivered,outcome:instructed?'pending':'no-turn',...(pending.mode==='run'?{requestId:pending.id}:{})},this.hubs.operationDeps());release={releaseId:committed.id,...(coordination.paragraphDelivered==='entry'?{paragraph:committed.paragraph}:{})};}
     }else{
      const existing=(d.coordination?.releases??[]).find(value=>value.taskId===t.id&&value.entryId===t.stageEntry?.id&&(value.outcome==='pending'||value.outcome==='unconfirmed'));
      if(existing!==undefined)release={releaseId:existing.id,...(existing.paragraphDelivered===undefined||existing.paragraphDelivered==='entry'?{paragraph:existing.paragraph}:{})};
     }
     if(!alreadyPlaced)operations.placeTask(d,t.id,destinationId,placementFromAnchor(pending.beforeTaskId),nextEnteredAt(),{retainAgentPause:pending.origin!==undefined,origin,at:this.hubs.operationDeps().now(),...(pending.parameters===undefined?{}:{parameters:pending.parameters}),...(decision===undefined?{}:{decision})});
     if(release!==undefined){const committed=(d.coordination?.releases??[]).find(value=>value.id===release!.releaseId);if(committed!==undefined){const record=committed as {entryId?:string;requestId?:string};record.entryId=record.entryId??t.stageEntry?.id;
       // A manual move has no native request id of its own; the later explicit run
       // admits exactly this entry, so pin the identity that admission will use.
       if(record.requestId===undefined&&t.stageEntry!==undefined)record.requestId='stage-instruction:'+t.id+':'+t.stageEntry.id;}}
     if(pending.mode==='run')t.pendingTransition.status='sending';else delete t.pendingTransition;
     return {kind:'placed' as const,release,destinationId};
    });
    if(placement.kind==='held')continue;
    const released=placement.release;
    // Pin the exact destination conversation on the release before transport, so a
    // restart can reconcile this attempt without borrowing an unrelated open tab.
    let destinationSession=pending.sessionId;
    if(pending.mode==='run'&&released!==undefined){
     try{destinationSession=destinationSession??await this.ensureStageConversation(task.id,placement.destinationId);}
     catch(error){await this.failPending(located.hubId,task.id,pending.id,error);this.options.report?.(error);continue;}
     await store.transact(d=>{const release=(d.coordination?.releases??[]).find(value=>value.id===released.releaseId);if(release!==undefined&&release.sessionId===undefined)release.sessionId=destinationSession;});
    }
    if(pending.origin===undefined)this.turnAdvance.forget(task.id);
    try{
     if(pending.mode==='run'){
      // The target is resolved when the instruction is delivered, after the placement:
      // a missing agent preset then holds the destination entry instead of failing the
      // advance while the card still sits in the source stage.
      invariant(pending.text!==undefined,'INVALID_TARGET','Confirmed execution is missing its instruction.');
      await admitStageInstruction(this.stageInstructionDeps(),{taskId:task.id,columnId:placement.destinationId,instruction:pending.text,...(destinationSession===undefined?{}:{sessionId:destinationSession}),requestId:pending.id,...(released===undefined?{}:{coordination:released}),...(pending.reason===undefined?{}:{transition:{fromColumnId:pending.fromColumnId,reason:pending.reason}})});
      await store.transact(d=>{const t=d.tasks.find(t=>t.id===task.id);if(t?.pendingTransition?.id===pending.id)delete t.pendingTransition;});
     }
    }catch(error){await this.failPending(located.hubId,task.id,pending.id,error);this.options.report?.(error);}
    // The entry's messages follow the stage's own path: an instructed stage releases
    // them with its instruction, and an uninstructed one releases them now. A
    // same-stage reorder is not an entry and never releases anything.
    if(!reorder)await this.onStagePlaced(task.id,placement.destinationId);
   }catch(error){await this.failPending(located.hubId,task.id,pending.id,error);this.options.report?.(error);}
  }}while(this.driveAgain&&!this.disposed);}finally{this.driving=false;}
 }

 async close():Promise<void>{
  if(this.disposed)return;
  this.closing=true;this.initialized=false;this.scriptedRuntime?.dispose();await this.scriptedRuntime?.settle();
  // Let the background reconciliation finish (or abort) before flushing question
  // persistence, so no replay can schedule a write after the final flush.
  this.startup.dispose();await this.startup.whenSettled();
  if(this.retainedPruneTimer!==undefined){clearTimeout(this.retainedPruneTimer);this.retainedPruneTimer=undefined;}
  await this.retainedPrune;
  // The settling prune re-arms while the host is still open; close clears that one too.
  if(this.retainedPruneTimer!==undefined){clearTimeout(this.retainedPruneTimer);this.retainedPruneTimer=undefined;}
  // Pending answered-draft prunes are required cleanup, not disposable timers: run
  // them in the session lane before the final flush instead of cancelling them.
  const pendingPrunes=[...this.draftPruneTimers.keys()];
  for(const timer of this.draftPruneTimers.values())clearTimeout(timer);
  this.draftPruneTimers.clear();
  await Promise.allSettled(pendingPrunes.map(sessionId=>this.enqueueDraftWrite(sessionId,()=>this.pruneAnsweredDrafts(sessionId))));
  await this.retentionPrune;
  await this.flushQuestions();await this.flushQuestionDrafts();await this.flushRevisionAttempts();this.publisher.flush();this.disposed=true;this.scriptedSurface.dispose();this.publisher.dispose();this.attention.dispose();this.turnAdvance.dispose();this.exceptionalTurn.dispose();for(const dispose of this.disposers)dispose();this.listeners.clear();this.conversationForgetListeners.clear();this.worktrees.dispose();this.relocations.dispose();this.operationQueue.dispose();
  // Disposing the worktree coordinator releases its waiters, so a queued start finishes
  // by recording its known result instead of writing after the host is gone.
  await this.whenFirstStartsSettled();
  await this.commandTail;await this.drivePromise?.catch(error=>this.options.report?.(error));
  // A held entry being released owns a delivery in flight; it settles before the host is gone.
  await Promise.allSettled([...this.heldReleases.values()]);this.eventLoopDelay.dispose();this.questions.dispose();await this.relocations.settle();}
}