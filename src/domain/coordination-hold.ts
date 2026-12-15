import { z } from 'zod';
import { isDomainId } from './validation.js';

/**
 * The persisted facts of a retained coordination hold. This fragment lives apart
 * from the shared schema parts so the scripted control schema can reference it
 * without a module cycle through the aggregate schemas.
 */
const id = z.string().refine(isDomainId, 'Expected a safe identifier.');
const timestamp = z.string().datetime({ offset: true });
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const coordinationHold = z.strictObject({ planId: id, gateId: id.optional(), planRevision: revision, planState: z.enum(['active', 'stopped']), missing: z.array(z.strictObject({ prerequisiteId: id, taskId: id, stageIdentity: id })), reason: z.literal('waiting-for-slot').optional(), at: timestamp });