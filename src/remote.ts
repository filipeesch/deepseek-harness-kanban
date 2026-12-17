import { z } from 'zod';
import { createTypertContribution } from './sdk/typert.js';
import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol';
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry';
import { KanbanStateSchema } from './domain/hub-schema.js';
import { problem } from './domain/schema-parts.js';
import { newTaskSchema } from './shared/task-creation.js';
import type { Command, DriveBrowseView, DriveDiscoveryView, HostSnapshot, HubSharingView, LocalDriveRequest, LocalDriveResult, Outcome, ProjectLocation, QuestionDraftContent, QuestionFeedFrame, QuestionPageVersion, QuestionRound, ModelCatalog, SessionInspection, SessionRepairResult, SharingAuthView, SharingChangeSummary, SharingCommand, SnapshotRequest, StoredQuestionDraft, TransferPrepareRequest, TransferPrepareResult, TransferProgress, WorkflowImportPlan, WorkflowImportReadRequest, WorktreeDefaults } from './shared/types.js';
import type { RevisionReason } from './shared/question-revision.js';
import { SHARING_STORAGES } from './shared/types.js';
import type { ScriptedStageReview, ScriptedSummary, ScriptedVariablesView } from './shared/scripted.js';
import { SCRIPTED_HOLD_CODES, SCRIPTED_PHASES } from './shared/scripted.js';
import { PENDING_USER_WORK_KINDS } from './domain/pending-user-work.js';
import { scriptedDefinitionSchema } from './domain/scripted-definition.js';
import { DECISION_LIMITS, decisionDefinitionSchema } from './domain/decision-definition.js';
import { transferDiscardRequestSchema, workflowImportResultSchema, transferPrepareRequestSchema, transferPrepareResultSchema, transferProgressRequestSchema, transferProgressSchema, transferProjectDecisionSchema, workflowImportDecisionSchema, workflowImportPlanSchema, workflowImportReadRequestSchema } from './shared/workflow-transfer-wire.js';
export const PACKAGE_NAME = 'dsh-kanban';
const id=z.string().min(1).max(200);
const revision=z.number().int().nonnegative().optional();
const project=z.object({id:id.optional(),name:z.string().min(1),projectPath:z.string().min(1),gitRootPath:z.string().optional(),defaultBranch:z.string().optional(),projectKey:z.string().min(1).optional(),publishedKey:z.string().optional(),worktreePolicy:z.enum(['ask','always','never']).optional()}).strict();
const relocationProject=project.extend({id});
const hubId=id.optional();
const boardId=id.optional();
const projectLocation=z.discriminatedUnion('kind',[z.object({kind:z.literal('git'),projectPath:z.string(),gitRootPath:z.string(),defaultBranch:z.string().optional()}).strict(),z.object({kind:z.literal('folder'),projectPath:z.string()}).strict()]);
const tree={mode:z.enum(['new','existing']),path:z.string().min(1),branchName:z.string().min(1),sourceBranch:z.string().optional()};
// New-branch creation may omit the branch and destination; the host derives them.
const createTree={mode:z.enum(['new','existing']),path:z.string().min(1).optional(),branchName:z.string().min(1).optional(),sourceBranch:z.string().optional()};
const boardSettings=z.object({worktreeBasePath:z.string().optional()}).strict();
const modelSelection=z.object({provider:z.string().min(1),model:z.string().min(1),reasoningEffort:z.string().min(1).optional()}).strict();
const scheduleRunProblem=z.object({code:z.string().min(1),message:z.string(),details:z.record(z.string(),z.union([z.string(),z.number(),z.boolean()])).optional()}).strict();
const scheduleRunView=z.object({status:z.enum(['sent','failed']),at:z.string(),manual:z.boolean(),sessionId:id.optional(),error:scheduleRunProblem.optional(),archiveError:scheduleRunProblem.optional()}).strict();
const scheduleRuntimeView=z.object({running:z.boolean(),lastRun:scheduleRunView.optional()}).strict();
export const ModelCatalogSchema:z.ZodType<ModelCatalog>=z.object({
 default:modelSelection,
 providers:z.array(z.object({id:id,name:z.string().min(1),models:z.array(z.object({id:id,name:z.string().min(1),description:z.string().optional(),reasoning:z.object({efforts:z.array(z.object({id:id,name:z.string().min(1)}).strict()),defaultEffort:z.string().optional()}).strict().optional()}).strict())}).strict()),
 failures:z.array(z.object({id:id,name:z.string().min(1),message:z.string()}).strict()),
}).strict();
const worktreeDefault=z.discriminatedUnion('kind',[z.object({kind:z.literal('derived'),branchName:z.string().min(1),path:z.string().min(1),sourceBranch:z.string().optional()}).strict(),z.object({kind:z.literal('unavailable'),reason:problem}).strict()]);
const stagePatchSchema=z.object({
 name:z.string().optional(),
 description:z.string().nullable().optional(),
 onEnterPrompt:z.string().nullable().optional(),
 scripted:scriptedDefinitionSchema.nullable().optional(),
 decision:decisionDefinitionSchema.nullable().optional(),
 initial:z.literal(true).optional(),
 allowedTransitions:z.array(z.object({to:id,when:z.string().optional()}).strict()).nullable().optional(),
 transitionCondition:z.object({to:id,when:z.string().nullable()}).strict().optional(),
 id:id.optional(),
}).strict().refine(patch => !(patch.allowedTransitions !== undefined && patch.transitionCondition !== undefined), {
 message: 'A stage edit cannot change its destination list and one destination condition at the same time.',
});
export const CommandSchema:z.ZodType<Command>=z.discriminatedUnion('type',[
 z.object({type:z.literal('hub.create'),name:z.string().min(1)}).strict(),
 z.object({type:z.literal('hub.rename'),hubId:id,name:z.string().min(1),expectedRevision:revision}).strict(),
 z.object({type:z.literal('hub.delete'),hubId:id,confirmed:z.boolean()}).strict(),
 z.object({type:z.literal('board.create'),hubId:id,name:z.string().min(1)}).strict(),
 z.object({type:z.literal('board.rename'),hubId:id,boardId:id,name:z.string().min(1),expectedRevision:revision}).strict(),
 z.object({type:z.literal('board.delete'),hubId:id,boardId:id,confirmed:z.boolean(),expectedRevision:revision,sharing:z.enum(['local','team']).optional()}).strict(),
 z.object({type:z.literal('board.workflow.save'),hubId:id,boardId:id,yaml:z.string(),expectedRevision:revision,presetChoice:z.enum(['host','named']).optional()}).strict(),
 z.object({type:z.literal('board.stage.update'),hubId:id,boardId:id,stageId:id,patch:stagePatchSchema,expectedRevision:revision}).strict(),
 z.object({type:z.literal('board.projects.save'),hubId:id,boardId:id,projectKeys:z.array(z.string().min(1)).refine(keys=>new Set(keys).size===keys.length,'Project keys must be unique.').optional(),expectedRevision:revision}).strict(),
 z.object({type:z.literal('project.save'),hubId,project,expectedRevision:revision}).strict(),
 z.object({type:z.literal('project.relocate'),hubId,project:relocationProject,confirmed:z.boolean(),expectedRevision:revision}).strict(),
 z.object({type:z.literal('project.relocationRetry'),hubId,projectId:id}).strict(),
 z.object({type:z.literal('project.relocationCancel'),hubId,projectId:id}).strict(),
 z.object({type:z.literal('project.delete'),hubId,projectId:id,confirmed:z.boolean(),expectedRevision:revision}).strict(),
 z.object({type:z.literal('project.dismiss'),hubId,projectId:id,dismissed:z.boolean(),expectedRevision:revision}).strict(),
 z.object({type:z.literal('settings.save'),settings:boardSettings,expectedRevision:revision}).strict(),
 newTaskSchema.extend({type:z.literal('task.create'),hubId,attachmentUploads:z.array(z.object({name:z.string().min(1),origin:z.enum(['upload','clipboard']),data:z.string()}).strict()).optional()}).strict(),
 z.object({type:z.literal('task.edit'),hubId,taskId:id,title:z.string().optional(),description:z.string().optional(),attachmentPaths:z.array(z.string().min(1)).optional(),attachmentUploads:z.array(z.object({name:z.string().min(1),origin:z.enum(['upload','clipboard']),data:z.string()}).strict()).optional(),removeAttachmentIds:z.array(z.string().min(1)).optional(),confirmed:z.boolean().optional(),expectedRevision:revision}).strict(),
 z.object({type:z.literal('task.move'),hubId,taskId:id,columnId:id,beforeTaskId:id.nullable().optional(),overrideTransition:z.boolean().optional()}).strict(),
 z.object({type:z.literal('task.decide'),hubId,taskId:id,entryId:z.string().max(128),optionId:id,destinationIdentity:id,note:z.string().max(DECISION_LIMITS.noteLength).optional()}).strict(),
 z.object({type:z.literal('task.scriptedPlay'),taskId:id}).strict(),
 z.object({type:z.literal('task.scriptedRunAgain'),taskId:id,entryId:id}).strict(),
 z.object({type:z.literal('task.scriptedCancelJob'),taskId:id,jobId:id}).strict(),
 z.object({type:z.literal('task.scriptedStop'),taskId:id,executionId:id.optional()}).strict(),
 z.object({type:z.literal('board.scriptedApprove'),boardId:id,stageId:id,fingerprint:z.string().min(1).max(256),stageGeneration:z.string().min(1).max(256),taskId:id.optional()}).strict(),
 z.object({type:z.literal('task.scriptedVariable'),taskId:id,projectId:id,stageIdentity:id,name:z.string().min(1).max(200),value:z.string().max(65536).optional()}).strict(),
  z.object({type:z.literal('task.scriptedRetryDelivery'),taskId:id,entryId:id,executionId:id}).strict(),
  z.object({type:z.literal('task.scriptedParameters'),taskId:id,entryId:id,values:z.record(z.string().min(1).max(64),z.string().min(1).max(4096)).refine(values=>Object.keys(values).length<=32,'At most 32 parameters are supported.')}).strict(),
 z.object({type:z.literal('task.autoMode'),hubId,taskId:id,enabled:z.boolean()}).strict(),
 z.object({type:z.literal('task.pause'),hubId,taskId:id,reason:z.string()}).strict(),
 z.object({type:z.literal('task.resume'),hubId,taskId:id}).strict(),
 z.object({type:z.literal('task.runInstruction'),hubId,taskId:id,columnId:id,expectedEnteredAt:z.number().finite(),expectedInstruction:z.string()}).strict(),
 z.object({type:z.literal('conversation.create'),hubId,taskId:id,ensureFirst:z.boolean().optional(),columnId:id.optional()}).strict(),
 z.object({type:z.enum(['conversation.close','conversation.reopen']),hubId,taskId:id,sessionId:id}).strict(),
 z.object({type:z.literal('conversation.attach'),hubId,taskId:id,parentSessionId:id,sessionId:id}).strict(),
 z.object({type:z.literal('task.delete'),hubId,taskId:id,confirmed:z.boolean(),expectedWorktreePath:z.string().nullable(),discardChanges:z.boolean().optional(),force:z.boolean().optional()}).strict(),
 z.object({type:z.literal('worktree.create'),hubId,taskId:id,background:z.boolean().optional(),...createTree}).strict(),
 z.object({type:z.literal('worktree.attach'),hubId,taskId:id,path:z.string().min(1)}).strict(),
 z.object({type:z.literal('worktree.dismiss'),hubId,taskId:id}).strict(),
 z.object({type:z.literal('worktree.remove'),hubId,taskId:id,confirmed:z.boolean(),expectedWorktreePath:z.string().nullable(),discardChanges:z.boolean().optional(),force:z.boolean().optional()}).strict(),
 z.object({type:z.literal('worktree.discardCreate'),hubId,taskId:id,confirmed:z.boolean()}).strict(),
 z.object({type:z.literal('operation.retry'),hubId,taskId:id}).strict(),
 z.object({type:z.literal('operation.return'),hubId,taskId:id}).strict(),
 z.object({type:z.literal('operation.cancel'),hubId,taskId:id}).strict(),
 z.object({type:z.literal('operation.dismiss'),hubId,taskId:id}).strict(),
 z.object({type:z.literal('retainedCheckout.dismiss'),paths:z.array(z.string().min(1)).min(1).refine(paths=>new Set(paths).size===paths.length,'Paths must be unique.')}).strict(),
 z.object({type:z.literal('note.save'),hubId,taskId:id,noteId:id.optional(),content:z.string().optional(),tags:z.array(z.string()).optional()}).strict(),
  z.object({type:z.literal('note.delete'),hubId,taskId:id,noteId:id}).strict(),
  z.object({type:z.literal('schedule.save'),hubId:id,scheduleId:id.optional(),title:z.string().min(1),prompt:z.string().min(1),cron:z.string().min(1),timeZone:z.string().min(1),projectId:id,model:modelSelection.optional(),newConversation:z.boolean(),archiveWhenIdle:z.boolean(),expectedRevision:revision}).strict(),
  z.object({type:z.literal('schedule.delete'),hubId:id,scheduleId:id,confirmed:z.boolean(),expectedRevision:revision}).strict(),
  z.object({type:z.literal('schedule.setEnabled'),hubId:id,scheduleId:id,enabled:z.boolean(),expectedRevision:revision}).strict(),
  z.object({type:z.literal('schedule.runNow'),hubId:id,scheduleId:id}).strict(),
 z.object({type:z.literal('hub.transfer.import'),hubId:id,uploadId:id,decisions:z.array(workflowImportDecisionSchema).max(500),projects:z.array(transferProjectDecisionSchema).max(500)}).strict(),
]);
export const QuestionPageSchema=z.object({question:z.string(),type:z.enum(['exclusive','non_exclusive','freetext']),context:z.string().optional(),options:z.array(z.object({title:z.string(),description:z.string()}).strict()).optional(),weight:z.enum(['critical','medium','easy']).optional(),model_lean:z.string().optional(),model_lean_reason:z.string().optional(),answers_affect_followup:z.boolean().optional()}).strict();
const QuestionRevisionPageSchema=z.object({questionId:z.string().min(1),requiresNewAnswer:z.boolean()}).strict();
const QuestionRevisionStateSchema=z.object({status:z.enum(['pending','failed','updated']),requestId:z.string().min(1),questionId:z.string().min(1),responseTurn:z.number().int().nonnegative().optional(),changed:z.array(QuestionRevisionPageSchema).max(64)}).strict();
const RevisionReasonSchema=z.enum(['More context','Different options','Something else']);
export const QuestionRoundSchema=z.object({id:z.string(),sessionId:z.string(),turnId:z.string(),pages:z.array(z.object({callId:z.string(),sequence:z.number(),page:QuestionPageSchema,questionId:z.string().min(1),contentRevision:z.number().int().nonnegative()}).strict()),complete:z.boolean(),answered:z.boolean(),revision:QuestionRevisionStateSchema.optional()}).strict();
const questionAnswerSchema=z.object({choices:z.array(z.string().max(512)).max(64),text:z.string().max(65536),other:z.string().max(65536),notes:z.string().max(65536),revision:z.number().int().nonnegative().optional()}).strict();
/** One task attachment's bytes, base64-encoded for the wire. */
export const TaskAttachmentBytesSchema = z.object({ name: z.string().min(1), bytes: z.number().int().nonnegative(), origin: z.string().min(1), data: z.string() }).strict();
const questionDraftSlideSchema=z.discriminatedUnion('kind',[z.object({kind:z.literal('page'),callId:id}).strict(),z.object({kind:z.literal('notes')}).strict()]);
const questionAttachmentSchema=z.object({id:id,name:z.string().min(1).max(255),bytes:z.number().int().nonnegative()}).strict();
const questionDraftContentSchema=z.object({draftRevision:z.number().int().nonnegative().optional(),answers:z.record(id,questionAnswerSchema).refine(answers=>Object.keys(answers).length<=64,'A draft cannot hold more than 64 answers.'),generalNotes:z.string().max(65536),pageAttachments:z.record(id,z.array(questionAttachmentSchema)).optional(),roundAttachments:z.array(questionAttachmentSchema).optional(),attachmentOrder:z.array(id).optional(),active:questionDraftSlideSchema.nullable()}).strict();
export const QuestionDraftContentSchema:z.ZodType<QuestionDraftContent>=questionDraftContentSchema;
/** One part of a person-authored answer prompt: its text or an uploaded receipt. */
const humanPromptPartSchema=z.discriminatedUnion('type',[z.object({type:z.literal('text'),text:z.string().max(65536)}).strict(),z.object({type:z.literal('file'),receiptId:id}).strict()]);
export const QuestionAnswerContentSchema=z.array(humanPromptPartSchema).min(1).max(64);
export type QuestionAnswerContent=z.infer<typeof QuestionAnswerContentSchema>;
export const StoredQuestionDraftSchema:z.ZodType<StoredQuestionDraft>=questionDraftContentSchema.extend({updatedAt:z.string().min(1).max(64)}).strict();
export const QuestionFeedFrameSchema:z.ZodType<QuestionFeedFrame>=z.object({kind:z.enum(['baseline','update']),rounds:z.array(QuestionRoundSchema),drafts:z.record(id,StoredQuestionDraftSchema).optional()}).strict();
const SettledTurnSchema=z.object({seq:z.number().int().nonnegative(),outcome:z.enum(['ok','error'])}).strict();
const BackgroundActivitySchema=z.object({kind:z.enum(['job','schedule']),label:z.string()}).strict();
const PendingUserWorkSchema=z.object({kinds:z.array(z.enum(['decision-question','native-question','approval','queued-prompt'])),queuedPrompts:z.number().int().nonnegative()}).strict();
const ConversationFactsSchema=z.object({running:z.boolean(),background:z.array(BackgroundActivitySchema),pending:PendingUserWorkSchema,settledTurn:SettledTurnSchema.nullable()}).strict();
const SessionObservationSchema=z.object({state:z.enum(['unreadable','missing']),cause:z.string()}).strict();
const SessionArtifactLocationSchema=z.object({kind:z.string(),path:z.string(),revision:z.string()}).strict();
const SessionInspectionSchema=z.object({observation:SessionObservationSchema.nullable(),location:SessionArtifactLocationSchema.optional()}).strict();
const SessionRepairResultSchema=z.object({backupPath:z.string(),renamed:z.number().int().nonnegative()}).strict();
const ProblemSchema=z.object({code:z.string(),message:z.string(),details:z.record(z.string(),z.unknown()).optional()}).strict();
const sharingBoardState=z.enum(['in-sync','draft','updates-available','needs-review','update-required','orphan']);
const sharingHubStatus=z.enum(['not-published','preview','published','updates-available','needs-review','unavailable']);
const sharingStorage=z.enum(SHARING_STORAGES);
const sharingSyncMode=z.enum(['explicit','continuous']);
const sharingAuthStatus=z.enum(['not-connected','authorizing','connected','error','reconnect-required']);
const sharingBlocker=z.object({code:z.string(),message:z.string(),boardId:id.optional(),boardName:z.string().optional(),columnId:id.optional(),tasks:z.number().int().nonnegative().optional()}).strict();
const sharingChangeSummary=z.object({kind:z.string().min(1)}).passthrough() as unknown as z.ZodType<SharingChangeSummary>;
const sharingBoardView=z.object({boardId:id,key:id.optional(),name:z.string().min(1),state:sharingBoardState,bound:z.boolean(),draft:z.boolean(),updates:z.number().int().nonnegative().optional(),detail:z.object({changes:z.array(sharingChangeSummary),local:z.string().optional(),team:z.string().optional(),localName:z.string().optional(),teamName:z.string().optional()}).strict().optional()}).strict();
export const SharingAuthViewSchema:z.ZodType<SharingAuthView>=z.object({
 status:sharingAuthStatus,authorizationUrl:z.string().optional(),email:z.string().optional(),error:ProblemSchema.optional(),
 drives:z.array(z.object({id:id,name:z.string().min(1)}).strict()).optional(),
 folders:z.array(z.object({id:id,name:z.string().min(1)}).strict()).optional(),
}).strict();
export const HubSharingViewSchema:z.ZodType<HubSharingView>=z.object({
 status:sharingHubStatus,provider:sharingStorage,providerLabel:z.string().min(1),supportsFiles:z.boolean(),address:z.string(),
 notice:ProblemSchema.optional(),
 authorization:sharingAuthStatus.optional(),
 intervalMinutes:z.number().int().nonnegative(),lastCheckedAt:z.string().optional(),lastSyncedAt:z.string().optional(),error:ProblemSchema.optional(),
 drafts:z.number().int().nonnegative(),updates:z.number().int().nonnegative(),conflicts:z.number().int().nonnegative(),syncing:z.boolean(),
 boards:z.array(sharingBoardView),incoming:z.array(z.object({key:id,name:z.string().min(1)}).strict()),
 pendingRemovals:z.array(z.object({key:id,name:z.string().min(1)}).strict()),
 previewBoards:z.array(z.object({key:id,name:z.string().min(1)}).strict()).optional(),
 removed:z.array(z.object({boardId:id,key:id,name:z.string().min(1)}).strict()),blockers:z.array(sharingBlocker),
 preview:z.object({publishedBoards:z.number().int().nonnegative(),localBoards:z.number().int().nonnegative()}).strict().optional(),
}).strict();
const drivePath=z.string().min(1).max(4096);
export const DriveLocationViewSchema=z.object({id:drivePath,rootPath:drivePath,kind:z.enum(['account','legacy']),status:z.enum(['available','unavailable']),account:z.string().optional(),driveName:z.string().optional(),reason:z.string().optional()}).strict();
export const DriveDiscoveryViewSchema:z.ZodType<DriveDiscoveryView>=z.object({state:z.enum(['ready','empty','app-missing','unsupported','failed']),locations:z.array(DriveLocationViewSchema),sources:z.array(z.object({id:z.string().min(1).max(200),ok:z.boolean(),reason:z.string().max(500).optional()}).strict()).optional(),reason:ProblemSchema.optional()}).strict();
export const DriveBrowseViewSchema:z.ZodType<DriveBrowseView>=z.object({rootId:drivePath,path:drivePath,parent:drivePath.nullable(),entries:z.array(z.object({name:z.string().min(1),path:drivePath,group:z.object({id:z.enum(['my-drive','shared-drives']),label:z.string().min(1)}).strict().optional()}).strict()),hasDocument:z.boolean(),truncated:z.boolean(),shown:z.number().int().nonnegative()}).strict();
export const LocalDriveRequestSchema:z.ZodType<LocalDriveRequest>=z.discriminatedUnion('action',[
 z.object({action:z.literal('roots'),refresh:z.boolean().optional()}).strict(),
 z.object({action:z.literal('list'),path:z.string().min(1).max(4096)}).strict(),
]);
export const LocalDriveResultSchema:z.ZodType<LocalDriveResult>=z.discriminatedUnion('action',[
 z.object({action:z.literal('roots'),discovery:DriveDiscoveryViewSchema}).strict(),
 z.object({action:z.literal('list'),page:DriveBrowseViewSchema}).strict(),
]);
export const SnapshotRequestSchema:z.ZodType<SnapshotRequest>=z.object({refreshSessionIds:z.array(id).optional(),priorityTaskIds:z.array(id).optional(),refreshAuth:z.boolean().optional()}).strict();
const scriptedHoldSchema=z.object({code:z.enum(SCRIPTED_HOLD_CODES),at:z.string(),background:z.array(z.object({kind:z.enum(['job','schedule']),id:id.optional(),label:z.string().min(1).max(200)}).strict()).max(3).optional(),pending:z.array(z.enum(PENDING_USER_WORK_KINDS)).max(PENDING_USER_WORK_KINDS.length).optional()}).strict();
export const ScriptedSummarySchema:z.ZodType<ScriptedSummary>=z.object({entryId:id,executionId:id,phase:z.enum(SCRIPTED_PHASES),startedAt:z.string(),attempt:z.number().int().nonnegative(),restartCount:z.number().int().nonnegative(),deliveryStatus:z.enum(['pending','accepted','failed']).optional(),error:ProblemSchema.optional(),exit:z.string().optional(),message:z.string().optional(),savedVersionChanged:z.boolean().optional(),fingerprint:z.string().optional(),parameters:z.record(z.string().min(1).max(64),z.string().min(1).max(4096)).optional(),hold:scriptedHoldSchema.optional()}).strict();
export const ScriptedStageReviewSchema:z.ZodType<ScriptedStageReview>=z.object({stage:z.object({boardId:id,stageId:id,stageIdentity:id,name:z.string()}).strict(),version:z.object({fingerprint:z.string(),stageGeneration:z.string(),captured:z.boolean(),directoryDependent:z.boolean(),representative:z.object({projectId:id,projectName:z.string(),directory:z.string()}).strict().optional()}).strict(),code:z.string(),language:z.enum(['bash','typescript']),directory:z.enum(['task','project']),source:z.object({kind:z.enum(['inline','file']),reference:z.string().optional()}).strict(),exits:z.record(z.string(),id),env:z.array(z.string()),params:z.array(z.object({name:z.string(),description:z.string().optional()}).strict()),approval:z.enum(['approved','required']),waitingCards:z.number().int().nonnegative().optional(),captured:z.object({taskId:id,entryId:id,executionDirectory:z.string()}).strict().optional()}).strict();
export const ScriptedVariablesSchema:z.ZodType<ScriptedVariablesView>=z.object({env:z.array(z.string()),variables:z.array(z.object({name:z.string(),configured:z.boolean()}).strict())}).strict();
export const SnapshotSchema:z.ZodType<HostSnapshot>=z.object({commandReceipt:z.object({kind:z.enum(['hub','board','project','task','conversation','note','schedule']),id,model:z.object({requested:modelSelection,applied:z.boolean(),reason:z.enum(['unavailable','unsupported','failed']).optional(),inUse:modelSelection.optional()}).strict().optional(),preset:z.object({requested:id,applied:z.boolean(),reason:z.enum(['unavailable','unsupported','failed']).optional()}).strict().optional()}).strict().optional(),workflowImport:workflowImportResultSchema.optional(),state:KanbanStateSchema.optional(),stateRevision:z.number().int().nonnegative(),conversations:z.record(z.string(),ConversationFactsSchema),conversationObservations:z.record(z.string(),SessionObservationSchema).optional(),sharing:z.record(z.string(),HubSharingViewSchema),sharingAuth:SharingAuthViewSchema.optional(),scheduleRuntime:z.record(z.string(),z.record(z.string(),scheduleRuntimeView)).optional(),scripted:z.record(z.string(),ScriptedSummarySchema).optional(),retainedCheckouts:z.array(z.object({path:z.string(),projectId:id,taskTitle:z.string(),reason:z.enum(['folder','unresolved','external'])}).strict()).optional(),attachmentCleanupWarnings:z.array(z.object({taskId:id,taskTitle:z.string(),message:z.string()}).strict()).optional(),sequence:z.number().int().nonnegative()}).strict();
export const SharingCommandSchema:z.ZodType<SharingCommand>=z.discriminatedUnion('type',[
 z.object({type:z.literal('sharing.connect'),hubId:id,provider:sharingStorage.optional(),settings:z.record(z.string(),z.string()).optional(),repository:z.string().min(1).max(2048).optional(),intervalMinutes:z.number().int().min(0).max(1440).optional()}).strict(),
 z.object({type:z.literal('sharing.receive'),hubId:id}).strict(),
 z.object({type:z.literal('sharing.publishInitial'),hubId:id,confirmed:z.boolean()}).strict(),
 z.object({type:z.literal('sharing.check'),hubId:id}).strict(),
 z.object({type:z.literal('sharing.getUpdates'),hubId:id}).strict(),
 z.object({type:z.literal('sharing.updateBoard'),hubId:id,boardId:id}).strict(),
 z.object({type:z.literal('sharing.publishBoard'),hubId:id,boardId:id}).strict(),
 z.object({type:z.literal('sharing.resolve'),hubId:id,boardId:id,choice:z.enum(['local','team'])}).strict(),
 z.object({type:z.literal('sharing.publishAll'),hubId:id}).strict(),
 z.object({type:z.literal('sharing.setInterval'),hubId:id,intervalMinutes:z.number().int().min(0).max(1440)}).strict(),
 z.object({type:z.literal('sharing.disconnect'),hubId:id}).strict(),
 z.object({type:z.literal('sharing.restore'),hubId:id,boardId:id}).strict(),
 z.object({type:z.literal('sharing.publishOrphan'),hubId:id,boardId:id}).strict(),
 z.object({type:z.literal('sharing.auth.start')}).strict(),
 z.object({type:z.literal('sharing.auth.cancel')}).strict(),
 z.object({type:z.literal('sharing.auth.disconnect')}).strict(),
 z.object({type:z.literal('sharing.auth.switch')}).strict(),
 z.object({type:z.literal('sharing.drives')}).strict(),
 z.object({type:z.literal('sharing.folders'),driveId:id.optional(),parentId:id.optional()}).strict(),
 z.object({type:z.literal('sharing.changeLocation'),hubId:id,settings:z.record(z.string(),z.string()),confirmed:z.boolean()}).strict(),
]);
const outcome=<T extends z.ZodType>(value:T)=>z.discriminatedUnion('ok',[z.object({ok:z.literal(true),value}).strict(),z.object({ok:z.literal(false),error:ProblemSchema}).strict()]);
const codec=(name:string,create:()=>z.ZodType)=>({mode:'strict' as const,typeSymbol:PACKAGE_NAME+'#'+name,create});
const parameter=(name:string,schema:z.ZodType,typeName:string)=>({name,source:'json' as const,codec:codec(typeName,()=>schema),strictCodec:codec(typeName,()=>schema)});
const base={service:'kanbanController',invocation:{kind:'direct' as const}};
const contribution=createTypertContribution({package:PACKAGE_NAME,methods:{
 'kanban/snapshot':{...base,parameters:[parameter('request',SnapshotRequestSchema,'SnapshotRequest')],result:codec('SnapshotOutcome',()=>outcome(SnapshotSchema))},
 'kanban/command':{...base,parameters:[parameter('request',CommandSchema,'Command')],result:codec('CommandOutcome',()=>outcome(SnapshotSchema))},
 'kanban/sharing':{...base,parameters:[parameter('request',SharingCommandSchema,'SharingCommand')],result:codec('SharingOutcome',()=>outcome(SnapshotSchema))},
 'kanban/branches':{...base,parameters:[parameter('request',z.object({taskId:id}).strict(),'TaskLookup')],result:codec('BranchesOutcome',()=>outcome(z.array(z.string())))},
 'kanban/worktreeDefault':{...base,parameters:[parameter('request',z.object({taskId:id}).strict(),'TaskLookup')],result:codec('WorktreeDefaultOutcome',()=>outcome(worktreeDefault))},
 'kanban/detectProject':{...base,parameters:[parameter('request',z.object({path:z.string().min(1)}).strict(),'ProjectPathLookup')],result:codec('ProjectLocationOutcome',()=>outcome(projectLocation))},
 'kanban/sessionInspect':{...base,parameters:[parameter('request',z.object({sessionId:id}).strict(),'SessionLookup')],result:codec('SessionInspectionOutcome',()=>outcome(SessionInspectionSchema))},
 'kanban/sessionRepair':{...base,parameters:[parameter('request',z.object({sessionId:id}).strict(),'SessionLookup')],result:codec('SessionRepairOutcome',()=>outcome(SessionRepairResultSchema))},
 'kanban/localDrive':{...base,parameters:[parameter('request',LocalDriveRequestSchema,'LocalDriveRequest')],result:codec('LocalDriveOutcome',()=>outcome(LocalDriveResultSchema))},
 'kanban/dismissQuestions':{...base,parameters:[parameter('request',z.object({sessionId:id,roundId:id}).strict(),'QuestionDismissal')],result:codec('QuestionDismissalOutcome',()=>outcome(z.array(QuestionRoundSchema)))},
 'kanban/answerQuestionRound':{...base,parameters:[parameter('request',z.object({sessionId:id,roundId:id}).strict(),'QuestionRetirement')],result:codec('QuestionRetirementOutcome',()=>outcome(z.array(QuestionRoundSchema)))},
 'kanban/saveQuestionDraft':{...base,parameters:[parameter('request',z.object({sessionId:id,roundId:id,draft:QuestionDraftContentSchema.nullable()}).strict(),'QuestionDraftWrite')],result:codec('QuestionDraftOutcome',()=>outcome(StoredQuestionDraftSchema.nullable()))},
 'kanban/requestQuestionRevision':{...base,parameters:[parameter('request',z.object({sessionId:id,roundId:id,questionId:id,reason:RevisionReasonSchema,draft:QuestionDraftContentSchema}).strict(),'QuestionRevisionRequest')],result:codec('QuestionRevisionOutcome',()=>outcome(z.object({requestId:id}).strict()))},
 'kanban/admitQuestionAnswer':{...base,parameters:[parameter('request',z.object({sessionId:id,roundId:id,content:QuestionAnswerContentSchema,pageVersions:z.array(z.object({questionId:id,contentRevision:z.number().int().nonnegative()}).strict()).min(1)}).strict(),'QuestionAnswerAdmission')],result:codec('QuestionAnswerOutcome',()=>outcome(z.array(QuestionRoundSchema)))},
 'kanban/scriptedReview':{...base,parameters:[parameter('request',z.object({boardId:id.optional(),stageId:id.optional(),taskId:id.optional()}).strict(),'ScriptedReviewLookup')],result:codec('ScriptedReviewOutcome',()=>outcome(ScriptedStageReviewSchema))},
 'kanban/scriptedVariables':{...base,parameters:[parameter('request',z.object({taskId:id}).strict(),'TaskLookup')],result:codec('ScriptedVariablesOutcome',()=>outcome(ScriptedVariablesSchema))},
 'kanban/modelCatalog':{...base,parameters:[parameter('request',z.object({refresh:z.boolean().optional()}).strict(),'ModelCatalogLookup')],result:codec('ModelCatalogOutcome',()=>outcome(ModelCatalogSchema))},
 'kanban/mcpServers':{...base,parameters:[parameter('request',z.object({}).strict(),'McpServerLookup')],result:codec('McpServersOutcome',()=>outcome(z.array(z.string())))},
 'kanban/prepareTransfer':{...base,parameters:[parameter('request',transferPrepareRequestSchema,'TransferPrepareRequest')],result:codec('TransferPrepareOutcome',()=>outcome(transferPrepareResultSchema))},
 'kanban/readTransfer':{...base,parameters:[parameter('request',workflowImportReadRequestSchema,'WorkflowImportReadRequest')],result:codec('WorkflowImportPlanOutcome',()=>outcome(workflowImportPlanSchema))},
 'kanban/discardTransfer':{...base,parameters:[parameter('request',transferDiscardRequestSchema,'TransferDiscardRequest')],result:codec('TransferDiscarded',()=>outcome(z.void()))},
 'kanban/transferProgress':{...base,parameters:[parameter('request',transferProgressRequestSchema,'TransferProgressRequest')],result:codec('TransferProgressOutcome',()=>outcome(transferProgressSchema.nullable()))},
 'kanban/saveQuestionAttachment':{...base,parameters:[parameter('request',z.object({sessionId:id,name:z.string().min(1).max(255),data:z.string()}).strict(),'QuestionAttachmentWrite')],result:codec('QuestionAttachmentOutcome',()=>outcome(questionAttachmentSchema))},
 'kanban/readQuestionAttachment':{...base,parameters:[parameter('request',z.object({sessionId:id,id:id}).strict(),'QuestionAttachmentLookup')],result:codec('QuestionAttachmentBytes',()=>outcome(z.object({name:z.string().min(1),data:z.string()}).strict()))},
 'kanban/removeQuestionAttachment':{...base,parameters:[parameter('request',z.object({sessionId:id,id:id}).strict(),'QuestionAttachmentLookup')],result:codec('QuestionAttachmentRemoved',()=>outcome(z.void()))},
 'kanban/readTaskAttachment':{...base,parameters:[parameter('request',z.object({hubId:id.optional(),taskId:id,attachmentId:id}).strict(),'TaskAttachmentLookup')],result:codec('TaskAttachmentOutcome',()=>outcome(TaskAttachmentBytesSchema))},
 'kanban/questionsFollow':{...base,mode:'stream',parameters:[parameter('request',z.object({sessionId:id}).strict(),'SessionLookup')],cancellation:{parameter:'signal'},result:codec('QuestionFeedFrame',()=>QuestionFeedFrameSchema)},
 'kanban/follow':{...base,mode:'stream',parameters:[],cancellation:{parameter:'signal'},result:codec('Snapshot',()=>SnapshotSchema)},
}},z);
export const TYPERT_REMOTE=contribution.remote;
export const TYPERT_HOST:TypertContribution=contribution.host;
export interface KanbanRemote {
 snapshot(request:SnapshotRequest):Promise<RemoteResult<Outcome<HostSnapshot>>>;
 command(request:Command):Promise<RemoteResult<Outcome<HostSnapshot>>>;
 sharing(request:SharingCommand):Promise<RemoteResult<Outcome<HostSnapshot>>>;
 branches(request:{taskId:string}):Promise<RemoteResult<Outcome<string[]>>>;
 worktreeDefault(request:{taskId:string}):Promise<RemoteResult<Outcome<WorktreeDefaults>>>;
 detectProject(request:{path:string}):Promise<RemoteResult<Outcome<ProjectLocation>>>;
 sessionInspect(request:{sessionId:string}):Promise<RemoteResult<Outcome<SessionInspection>>>;
 sessionRepair(request:{sessionId:string}):Promise<RemoteResult<Outcome<SessionRepairResult>>>;
 localDrive(request:LocalDriveRequest):Promise<RemoteResult<Outcome<LocalDriveResult>>>;
 dismissQuestions(request:{sessionId:string;roundId:string}):Promise<RemoteResult<Outcome<QuestionRound[]>>>;
 answerQuestionRound(request:{sessionId:string;roundId:string}):Promise<RemoteResult<Outcome<QuestionRound[]>>>;
 saveQuestionDraft(request:{sessionId:string;roundId:string;draft:QuestionDraftContent|null}):Promise<RemoteResult<Outcome<StoredQuestionDraft|null>>>;
 /**
  * Admit one revision request for a question page.
  *
  * The host validates the open round and page, persists the latest draft and a durable
  * attempt, then admits the ordinary message. Reload and other views see the pending state
  * from the attempt before the transcript records the request.
  */
 requestQuestionRevision(request:{sessionId:string;roundId:string;questionId:string;reason:RevisionReason;draft:QuestionDraftContent}):Promise<RemoteResult<Outcome<{requestId:string}>>>;
 /**
  * Admit one structured answer for an open round.
  *
  * The host decides eligibility under the round boundary before admitting the native
  * prompt, then records the answer. A revision request and an answer cannot both win.
  */
 admitQuestionAnswer(request:{sessionId:string;roundId:string;content:QuestionAnswerContent;pageVersions:readonly QuestionPageVersion[]}):Promise<RemoteResult<Outcome<QuestionRound[]>>>;
 scriptedReview(request:{boardId?:string;stageId?:string;taskId?:string}):Promise<RemoteResult<Outcome<ScriptedStageReview>>>;
 scriptedVariables(request:{taskId:string}):Promise<RemoteResult<Outcome<ScriptedVariablesView>>>;
 modelCatalog(request:{refresh?:boolean}):Promise<RemoteResult<Outcome<ModelCatalog>>>;
 mcpServers(request:Record<string,never>):Promise<RemoteResult<Outcome<string[]>>>;
 /** Absent on a host that predates the transfer surface; the client then offers no action. */
 prepareTransfer?(request:TransferPrepareRequest):Promise<RemoteResult<Outcome<TransferPrepareResult>>>;
 readTransfer?(request:WorkflowImportReadRequest):Promise<RemoteResult<Outcome<WorkflowImportPlan>>>;
 discardTransfer?(request:{uploadId:string}):Promise<RemoteResult<Outcome<void>>>;
 transferProgress?(request:{id:string}):Promise<RemoteResult<Outcome<TransferProgress|null>>>;
 saveQuestionAttachment(request:{sessionId:string;name:string;data:string}):Promise<RemoteResult<Outcome<{id:string;name:string;bytes:number}>>>;
 readQuestionAttachment(request:{sessionId:string;id:string}):Promise<RemoteResult<Outcome<{name:string;data:string}>>>;
 removeQuestionAttachment(request:{sessionId:string;id:string}):Promise<RemoteResult<Outcome<void>>>;
 readTaskAttachment(request:{hubId?:string;taskId:string;attachmentId:string}):Promise<RemoteResult<Outcome<{name:string;bytes:number;origin:string;data:string}>>>;
 questionsFollow(request:{sessionId:string},signal?:AbortSignal):RemoteStreamHandle<QuestionFeedFrame,never>;
 follow(signal?:AbortSignal):RemoteStreamHandle<HostSnapshot, never>;
}
declare module '@deepseek-ai/dsh-typert-protocol' {
 interface TypertRemoteNamespaceMap {kanban:KanbanRemote}
 interface TypertRemoteMap {
  'kanban/scriptedReview':KanbanRemote['scriptedReview'];
  'kanban/scriptedVariables':KanbanRemote['scriptedVariables'];
  'kanban/snapshot':KanbanRemote['snapshot']; 'kanban/command':KanbanRemote['command']; 'kanban/sharing':KanbanRemote['sharing'];
  'kanban/branches':KanbanRemote['branches']; 'kanban/worktreeDefault':KanbanRemote['worktreeDefault']; 'kanban/detectProject':KanbanRemote['detectProject']; 'kanban/sessionInspect':KanbanRemote['sessionInspect']; 'kanban/sessionRepair':KanbanRemote['sessionRepair']; 'kanban/localDrive':KanbanRemote['localDrive']; 'kanban/dismissQuestions':KanbanRemote['dismissQuestions']; 'kanban/saveQuestionDraft':KanbanRemote['saveQuestionDraft']; 'kanban/requestQuestionRevision':KanbanRemote['requestQuestionRevision']; 'kanban/admitQuestionAnswer':KanbanRemote['admitQuestionAnswer']; 'kanban/modelCatalog':KanbanRemote['modelCatalog']; 'kanban/mcpServers':KanbanRemote['mcpServers']; 'kanban/prepareTransfer':KanbanRemote['prepareTransfer']; 'kanban/readTransfer':KanbanRemote['readTransfer']; 'kanban/discardTransfer':KanbanRemote['discardTransfer']; 'kanban/transferProgress':KanbanRemote['transferProgress']; 'kanban/questionsFollow':KanbanRemote['questionsFollow']; 'kanban/follow':KanbanRemote['follow']; 'kanban/readTaskAttachment':KanbanRemote['readTaskAttachment']; 'kanban/saveQuestionAttachment':KanbanRemote['saveQuestionAttachment']; 'kanban/readQuestionAttachment':KanbanRemote['readQuestionAttachment']; 'kanban/removeQuestionAttachment':KanbanRemote['removeQuestionAttachment'];
 }
}
export default TYPERT_REMOTE;