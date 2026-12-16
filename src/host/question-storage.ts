import type { Context } from '@deepseek-ai/cordis';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import type { QuestionSessionRecord } from '../questions/indexer.js';
import type { QuestionRevisionAttempt, StoredQuestionDraft } from '../shared/types.js';
import { QuestionPageSchema, StoredQuestionDraftSchema } from '../remote.js';

const seq = z.number().int().nonnegative();
const turn = z.number().int().nonnegative();
const callId = z.string().min(1);
const QuestionEventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), seq }).strict(),
  z.object({ kind: z.literal('turn-start'), seq, turn }).strict(),
  z.object({ kind: z.literal('end'), seq, turn, completed: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('call'), seq, turn, callId, name: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('native-page'), seq, turn, callId, page: QuestionPageSchema }).strict(),
  z.object({ kind: z.literal('ptc-start'), seq, callId, rootCallId: callId, parentCallId: callId }).strict(),
  z.object({ kind: z.literal('ptc-page'), seq, callId, rootCallId: callId, parentCallId: callId, page: QuestionPageSchema }).strict(),
  z.object({ kind: z.literal('revision-page'), seq, turn, callId, questionId: callId, page: QuestionPageSchema }).strict(),
  z.object({ kind: z.literal('revision-ptc-page'), seq, callId, rootCallId: callId, parentCallId: callId, questionId: callId, page: QuestionPageSchema }).strict(),
  z.object({ kind: z.literal('revision-request'), seq, roundId: z.string().min(1).max(300), questionId: callId, requestId: z.string().min(1).max(500) }).strict(),
]);

const questionSessionFields = {
  version: z.literal(1),
  events: z.array(QuestionEventSchema),
  dismissedTurns: z.array(turn).optional(),
};

/** Durable shape of one conversation's question projection. */
export const QuestionSessionRecordSchema = z.object({
  ...questionSessionFields,
  sessionId: z.string().min(1),
}).strict();

/**
 * Legacy projection records were written without their own session identity;
 * the table key already carries it, and the store restores the field on load.
 */
export const StoredQuestionSessionRecordSchema = z.object({
  ...questionSessionFields,
  sessionId: z.string().min(1).optional(),
}).strict();

interface StoredQuestionSessionRecord {
  version: 1;
  sessionId?: string;
  events: QuestionSessionRecord['events'];
  dismissedTurns?: number[];
}

/** Durable read/write surface owned by the host, never by a task record. */
export interface QuestionStore {
  load(sessionId: string): QuestionSessionRecord | undefined;
  save(sessionId: string, record: QuestionSessionRecord): Promise<void>;
  remove(sessionId: string): Promise<boolean>;
  /** Every stored conversation projection, for the background startup compaction. */
  ids(): string[];
}

const roundId = z.string().min(1).max(200);
const stamp = z.string().min(1).max(64);

/**
 * Durable shape of one conversation's question drafts. Drafts live in their own
 * domain because they hold user text that is not in the transcript yet, while the
 * question projection is deliberately transcript-free derived metadata.
 */
export const QuestionDraftSessionRecordSchema = z.object({
  version: z.literal(1),
  sessionId: z.string().min(1),
  drafts: z.record(roundId, StoredQuestionDraftSchema),
  updatedAt: stamp,
}).strict();

export interface QuestionDraftSessionRecord {
  version: 1;
  sessionId: string;
  drafts: Record<string, StoredQuestionDraft>;
  updatedAt: string;
}

/** Retention ordering data: one conversation's most recent draft write. */
export interface QuestionDraftRecordSummary { sessionId: string; updatedAt: string }

const revisionAttempt = z.object({
  roundId: z.string().min(1).max(300),
  questionId: z.string().min(1).max(500),
  requestId: z.string().min(1).max(500),
  /** False between the durable write and the native admission acknowledgment. */
  admitted: z.boolean(),
  createdAt: stamp,
}).strict();

/**
 * Durable shape of one conversation's revision attempts: the bridge between admitting a
 * revision prompt and the transcript recording it. Kept beside the drafts rather than
 * inside the question projection, which stays a pure derivation of canonical events.
 */
export const QuestionRevisionSessionRecordSchema = z.object({
  version: z.literal(1),
  sessionId: z.string().min(1),
  attempts: z.array(revisionAttempt).max(64),
  updatedAt: stamp,
}).strict();

export interface QuestionRevisionSessionRecord {
  version: 1;
  sessionId: string;
  attempts: QuestionRevisionAttempt[];
  updatedAt: string;
}

/** Host-owned durable surface for revision attempts; there is at most one per open round. */
export interface QuestionRevisionStore {
  load(sessionId: string): QuestionRevisionSessionRecord | undefined;
  save(sessionId: string, record: QuestionRevisionSessionRecord): Promise<void>;
  remove(sessionId: string): Promise<boolean>;
}

/** Narrow host-owned surface for form drafts; retention policy lives in the app. */
export interface QuestionDraftStore {
  load(sessionId: string): QuestionDraftSessionRecord | undefined;
  save(sessionId: string, record: QuestionDraftSessionRecord): Promise<void>;
  remove(sessionId: string): Promise<boolean>;
  records(): QuestionDraftRecordSummary[];
}

async function closeAll(domains: ReadonlyArray<{ close(): Promise<void> }>): Promise<void> {
  const settled = await Promise.allSettled(domains.map(domain => domain.close()));
  for (const result of settled) if (result.status === 'rejected') throw result.reason;
}

/**
 * Open the conversation-scoped question projection, draft, and revision-attempt domains;
 * the caller owns the returned close.
 */
export async function openQuestionStorage(ctx: Context): Promise<{ storage: QuestionStore; drafts: QuestionDraftStore; revisions: QuestionRevisionStore; close: () => Promise<void> }> {
  const projectionSpec = defineDomain({
    name: 'kanban_questions',
    version: 1,
    layout: 'per-record',
    tables: { sessions: domainTable<string, StoredQuestionSessionRecord>(StoredQuestionSessionRecordSchema as unknown as z.ZodType<StoredQuestionSessionRecord>) },
  });
  const draftSpec = defineDomain({
    name: 'kanban_question_drafts',
    version: 1,
    layout: 'per-record',
    tables: { sessions: domainTable<string, QuestionDraftSessionRecord>(QuestionDraftSessionRecordSchema as unknown as z.ZodType<QuestionDraftSessionRecord>) },
  });
  const revisionSpec = defineDomain({
    name: 'kanban_question_revisions',
    version: 1,
    layout: 'per-record',
    tables: { sessions: domainTable<string, QuestionRevisionSessionRecord>(QuestionRevisionSessionRecordSchema as unknown as z.ZodType<QuestionRevisionSessionRecord>) },
  });
  const projection = await ctx.storageDomain.open(projectionSpec);
  const draftDomain = await (async () => {
    try {
      return await ctx.storageDomain.open(draftSpec);
    } catch (error) {
      await projection.close();
      throw error;
    }
  })();
  const revisionDomain = await (async () => {
    try {
      return await ctx.storageDomain.open(revisionSpec);
    } catch (error) {
      await Promise.allSettled([projection.close(), draftDomain.close()]);
      throw error;
    }
  })();
  const opened: Array<{ close(): Promise<void> }> = [projection, draftDomain, revisionDomain];
  const sessions = projection.table('sessions');
  const drafts = draftDomain.table('sessions');
  const revisions = revisionDomain.table('sessions');
  return {
    storage: {
      load: sessionId => {
        const value = sessions.get(sessionId);
        return value === undefined ? undefined : structuredClone({ ...value, sessionId });
      },
      save: async (sessionId, record) => { await sessions.put(sessionId, structuredClone(record)); },
      remove: async sessionId => sessions.delete(sessionId),
      ids: () => [...sessions.keys()],
    },
    drafts: {
      load: sessionId => {
        const value = drafts.get(sessionId);
        return value === undefined ? undefined : structuredClone(value);
      },
      save: async (sessionId, record) => { await drafts.put(sessionId, structuredClone(record)); },
      remove: async sessionId => drafts.delete(sessionId),
      records: () => [...drafts.entries()].map(([sessionId, record]) => ({ sessionId, updatedAt: record.updatedAt })),
    },
    revisions: {
      load: sessionId => {
        const value = revisions.get(sessionId);
        return value === undefined ? undefined : structuredClone(value);
      },
      save: async (sessionId, record) => { await revisions.put(sessionId, structuredClone(record)); },
      remove: async sessionId => revisions.delete(sessionId),
    },
    close: () => closeAll(opened),
  };
}
