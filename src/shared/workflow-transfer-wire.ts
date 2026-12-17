import { z } from 'zod';
import type {
  TransferPrepareRequest, TransferPrepareResult, TransferProgress, TransferProjectDecision,
  WorkflowImportApplyRequest, WorkflowImportDecision, WorkflowImportEntry, WorkflowImportOutcome, WorkflowImportPlan, WorkflowImportReadRequest, WorkflowImportResult,
} from './types.js';

/**
 * The wire shapes of Hub transfer.
 *
 * The host validates every one of them before doing any work, and the client decodes
 * the same shapes, so an older peer cannot half-understand a message. The archive
 * itself never travels in these messages: it moves through the two streaming routes,
 * and these shapes carry only identifiers, selections, plans, and outcomes.
 */

const identifier = z.string().min(1).max(200);
const hubId = identifier.optional();
const level = z.enum(['config', 'tasks']);
const categories = z.object({ conversations: z.boolean(), attachments: z.boolean(), code: z.boolean() }).strict();
const advisory = z.object({ boardName: z.string().min(1), reason: z.literal('external-script-source'), detail: z.string().min(1) }).strict();
const omittedPlan = z.object({ planId: identifier, ownerTitle: z.string(), missingBoardName: z.string().min(1) }).strict();
const problem = z.object({ code: z.string().min(1), message: z.string(), details: z.record(z.string(), z.unknown()).optional() }).strict();

export const transferPrepareRequestSchema: z.ZodType<TransferPrepareRequest> = z.object({
  hubId,
  boards: z.array(z.object({ boardId: identifier, level }).strict()).min(1).max(500),
  categories,
}).strict();

const activeReason = z.enum(['turn', 'subagent', 'job', 'checkout-operation', 'pending-transition', 'scripted', 'first-start', 'held-message', 'held-entry']);
export const transferPrepareResultSchema: z.ZodType<TransferPrepareResult> = z.object({
  hubId: identifier,
  boards: z.array(z.object({ boardId: identifier, name: z.string().min(1), level, taskCount: z.number().int().nonnegative() }).strict()),
  active: z.array(z.object({ taskId: identifier, title: z.string(), boardName: z.string(), reasons: z.array(activeReason).min(1) }).strict()),
  dirty: z.array(z.object({ taskId: identifier, title: z.string(), boardName: z.string() }).strict()),
  estimate: z.object({ configuration: z.number().nonnegative(), tasks: z.number().nonnegative(), conversations: z.number().nonnegative(), attachments: z.number().nonnegative(), code: z.number().nonnegative() }).strict(),
  omittedPlans: z.array(omittedPlan),
  advisories: z.array(advisory),
  fileName: z.string().min(1),
}).strict();

const destination = z.enum(['create', 'replace', 'copy', 'skip', 'blocked']);
const blockReason = z.enum(['invalid-workflow', 'name-conflict', 'stale-plan']).nullable();
const orphanSchema = z.object({ columnId: identifier, stageIdentity: identifier, cards: z.number().int().nonnegative() }).strict();
const realignmentSchema = z.object({ from: identifier, to: identifier, cards: z.number().int().nonnegative() }).strict();

export const workflowImportEntrySchema: z.ZodType<WorkflowImportEntry> = z.object({
  name: z.string().min(1),
  destination,
  targetBoardId: identifier.nullable(),
  copyName: z.string().min(1).nullable(),
  orphaned: z.array(orphanSchema),
  realigned: z.array(realignmentSchema),
  awaitingProjectKeys: z.array(z.string().min(1)),
  blockReason,
  detail: z.string().nullable(),
  externalScriptSources: z.array(z.string().min(1)),
  level,
  taskCount: z.number().int().nonnegative(),
  conversationCount: z.number().int().nonnegative(),
  branchCount: z.number().int().nonnegative(),
}).strict();

const projectCandidate = z.object({
  key: z.string().min(1), name: z.string().min(1), taskCount: z.number().int().nonnegative(), scheduleCount: z.number().int().nonnegative(),
  match: z.object({ projectId: identifier, name: z.string().min(1) }).strict().nullable(),
}).strict();

export const workflowImportPlanSchema: z.ZodType<WorkflowImportPlan> = z.object({
  hubId: identifier, origin: z.string(), uploadId: identifier,
  entries: z.array(workflowImportEntrySchema).min(1),
  projects: z.array(projectCandidate),
  scheduleCount: z.number().int().nonnegative(),
  planCount: z.number().int().nonnegative(),
  omittedPlans: z.array(omittedPlan),
}).strict();

export const workflowImportReadRequestSchema: z.ZodType<WorkflowImportReadRequest> = z.object({ hubId, uploadId: identifier }).strict();

export const workflowImportDecisionSchema: z.ZodType<WorkflowImportDecision> = z.object({
  name: z.string().min(1), settlement: z.enum(['replace', 'copy', 'skip']), copyName: z.string().min(1).max(200).optional(), targetBoardId: identifier.nullable().optional(),
}).strict();

export const transferProjectDecisionSchema: z.ZodType<TransferProjectDecision> = z.discriminatedUnion('action', [
  z.object({ key: z.string().min(1), action: z.literal('adopt'), path: z.string().min(1).max(4096) }).strict(),
  z.object({ key: z.string().min(1), action: z.literal('ignore') }).strict(),
]);

export const workflowImportApplyRequestSchema: z.ZodType<WorkflowImportApplyRequest> = z.object({
  hubId, uploadId: identifier, decisions: z.array(workflowImportDecisionSchema).max(500), projects: z.array(transferProjectDecisionSchema).max(500),
}).strict();

export const workflowImportOutcomeSchema: z.ZodType<WorkflowImportOutcome> = z.object({
  name: z.string().min(1),
  status: z.enum(['created', 'replaced', 'skipped', 'failed']),
  boardId: identifier.optional(),
  reason: z.string().optional(),
  code: identifier.optional(),
}).strict();

const itemOutcome = z.object({ id: identifier, title: z.string(), status: z.enum(['imported', 'skipped', 'failed']), reason: z.string().optional() }).strict();
const taskOutcome = z.object({
  taskId: identifier, title: z.string(), boardName: z.string(), status: z.enum(['imported', 'skipped', 'failed']),
  reason: z.string().optional(), code: z.string().optional(), conversations: z.number().int().nonnegative(),
  branch: z.object({ status: z.enum(['created', 'reused', 'none', 'kept', 'failed']), name: z.string().optional(), reason: z.string().optional() }).strict().optional(),
  worktree: z.boolean(),
}).strict();

export const workflowImportResultSchema: z.ZodType<WorkflowImportResult> = z.object({
  hubId: identifier,
  outcomes: z.array(workflowImportOutcomeSchema),
  tasks: z.array(taskOutcome),
  schedules: z.array(itemOutcome),
  plans: z.array(itemOutcome),
  adoptedProjects: z.array(z.object({ key: z.string().min(1), projectId: identifier, name: z.string().min(1) }).strict()),
  cleanupFailure: problem.optional(),
}).strict();

export const transferProgressSchema: z.ZodType<TransferProgress> = z.object({
  phase: z.enum(['preparing', 'reading', 'writing', 'applying', 'finished', 'failed']),
  done: z.number().int().nonnegative(), total: z.number().int().nonnegative(), message: z.string().optional(),
}).strict();

export const transferDiscardRequestSchema = z.object({ uploadId: identifier }).strict();
export const transferProgressRequestSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/) }).strict();
