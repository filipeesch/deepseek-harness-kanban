/**
 * Resolve which Hub a conversation's Hub skills belong to.
 *
 * A card conversation and its verified delegated descendants belong to the
 * card's Hub whatever their working directory is. An ordinary chat belongs to a
 * Hub only when its lineage is verifiably not card-owned AND its native
 * workspace is the recorded workspace of that Hub's projects, with exactly one
 * Hub matching. A lineage that cannot be verified (a missing header, an unknown
 * parent, a cycle, or an exhausted traversal bound) contributes nothing instead
 * of falling back to a workspace guess. The Hub is never inferred from the UI
 * selection, the working directory, or path ancestry.
 *
 * @module
 */

import type { HubSkillScope } from './hub-skills/source.js';

/** The header facts that classify one session's lineage. */
export interface HubSkillLineageFacts {
  readonly parentSessionId?: string;
  readonly origin?: 'subagent';
}

/** One native workspace and the sessions it accounts for. */
export interface HubSkillWorkspaceFacts {
  readonly id: string;
  readonly sessionIds: readonly string[];
}

/** One Hub and the workspace identities its projects recorded. */
export interface HubSkillHubFacts {
  readonly id: string;
  readonly projects: ReadonlyArray<{ readonly workspaceId?: string }>;
}

/** The host adapters eligibility is read through. */
export interface HubSkillScopePorts {
  /** The task lookup: a session that belongs to a card resolves its Hub directly. */
  readonly locator: { bySession(sessionId: string): { readonly hubId: string } | undefined };
  /** One session's immutable header lineage facts, live or persisted; undefined when unreadable. */
  readonly lineage: (sessionId: string) => Promise<HubSkillLineageFacts | undefined>;
  /** Every native workspace with its accounted sessions. */
  readonly workspaces: () => Promise<readonly HubSkillWorkspaceFacts[]>;
  /** Every Hub with its projects' recorded workspace identities. */
  readonly hubs: () => readonly HubSkillHubFacts[];
}

/** How deep a delegation chain is followed before the lineage is treated as unverifiable. */
export const MAX_HUB_SKILL_LINEAGE_DEPTH = 8;

/**
 * What the lineage proves about one conversation.
 * - `card`: a task conversation owns it, directly or through explicit delegation.
 * - `ordinary`: every edge was read and the chain ends at a session that is not card-owned.
 * - `unverifiable`: something could not be read or the traversal bound was reached.
 */
export type HubSkillLineageProof =
  | { readonly kind: 'card'; readonly hubId: string }
  | { readonly kind: 'ordinary'; readonly sessionId: string }
  | { readonly kind: 'unverifiable' };

/**
 * Resolve one conversation's Hub.
 * @param ports - the host adapters.
 * @param sessionId - the conversation whose Hub is resolved.
 * @returns the resolved Hub and the evidence that named it, or undefined.
 */
export async function resolveHubSkillScope(
  ports: HubSkillScopePorts,
  sessionId: string,
): Promise<HubSkillScope | undefined> {
  const direct = ports.locator.bySession(sessionId);
  if (direct !== undefined) return { hubId: direct.hubId, via: 'card' };
  let proof: HubSkillLineageProof;
  try {
    proof = await lineageProof(ports, sessionId);
  } catch {
    // An unreadable header is not evidence that the conversation is ordinary.
    return undefined;
  }
  if (proof.kind === 'card') return { hubId: proof.hubId, via: 'lineage' };
  if (proof.kind === 'unverifiable') return undefined;
  try {
    return await workspaceHub(ports, proof.sessionId);
  } catch {
    return undefined;
  }
}

/**
 * Classify one conversation by its verified lineage alone, without a workspace.
 * A direct card session or a verified delegated descendant of one is `card`
 * with the Hub; a fully read non-card chain is `ordinary`; anything unreadable,
 * cyclic, or beyond the depth bound is `unverifiable`.
 * @param ports - the host adapters.
 * @param sessionId - the conversation to classify.
 * @returns the lineage proof of that conversation.
 */
export async function classifyHubSkillLineage(
  ports: HubSkillScopePorts,
  sessionId: string,
): Promise<HubSkillLineageProof> {
  try {
    return await lineageProof(ports, sessionId);
  } catch {
    // An unreadable header is not evidence that the conversation is ordinary.
    return { kind: 'unverifiable' };
  }
}

/**
 * Follow only explicit subagent edges toward a card conversation, recording
 * whether the chain was fully verified. A fork is a separate conversation and is
 * owned by becoming a task conversation root, so an unadopted fork never
 * inherits a Hub through traversal; its own workspace membership is used.
 */
async function lineageProof(ports: HubSkillScopePorts, sessionId: string): Promise<HubSkillLineageProof> {
  const visited = new Set<string>([sessionId]);
  let cursor = sessionId;
  let depth = 0;
  for (;;) {
    const owner = ports.locator.bySession(cursor);
    if (owner !== undefined) return { kind: 'card', hubId: owner.hubId };
    const facts = await ports.lineage(cursor);
    if (facts === undefined) return { kind: 'unverifiable' };
    if (facts.origin !== 'subagent') return { kind: 'ordinary', sessionId: cursor };
    const parent = facts.parentSessionId;
    if (parent === undefined || visited.has(parent)) return { kind: 'unverifiable' };
    depth += 1;
    if (depth > MAX_HUB_SKILL_LINEAGE_DEPTH) return { kind: 'unverifiable' };
    visited.add(parent);
    cursor = parent;
  }
}

/**
 * Match a verified non-card conversation's native workspace to the workspace
 * identities the Hubs recorded on their projects, and accept the answer only
 * when exactly one distinct Hub matches.
 */
async function workspaceHub(ports: HubSkillScopePorts, sessionId: string): Promise<HubSkillScope | undefined> {
  const workspaces = (await ports.workspaces()).filter(workspace => workspace.sessionIds.includes(sessionId));
  if (workspaces.length !== 1) return undefined;
  const workspace = workspaces[0];
  if (workspace === undefined) return undefined;
  const hubs = ports.hubs().filter(hub => hub.projects.some(project => project.workspaceId === workspace.id));
  if (hubs.length !== 1) return undefined;
  const hub = hubs[0];
  return hub === undefined ? undefined : { hubId: hub.id, via: 'workspace' };
}
