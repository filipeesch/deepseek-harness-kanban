/**
 * Resolve which Hub a conversation's Hub skills belong to.
 *
 * A card conversation and its delegated descendants belong to the card's Hub
 * whatever their working directory is. An ordinary chat belongs to a Hub only
 * when its native workspace is the recorded workspace of that Hub's projects
 * and exactly one Hub matches; an unlinked, ambiguous, or unverifiable session
 * belongs to none. The Hub is never inferred from the UI selection, the working
 * directory, or path ancestry.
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
  /** One session's immutable header lineage facts, live or persisted. */
  readonly lineage: (sessionId: string) => Promise<HubSkillLineageFacts | undefined>;
  /** Every native workspace with its accounted sessions. */
  readonly workspaces: () => Promise<readonly HubSkillWorkspaceFacts[]>;
  /** Every Hub with its projects' recorded workspace identities. */
  readonly hubs: () => readonly HubSkillHubFacts[];
}

/** How deep a delegation chain is followed before the lineage is treated as unverifiable. */
export const MAX_HUB_SKILL_LINEAGE_DEPTH = 8;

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
  const inherited = await delegatedHub(ports, sessionId);
  if (inherited !== undefined) return { hubId: inherited, via: 'lineage' };
  return await workspaceHub(ports, sessionId);
}

/**
 * Follow only explicit subagent edges toward a card conversation. A fork is a
 * separate conversation and is owned by becoming a task conversation root, so
 * an unadopted fork never inherits a Hub through traversal.
 */
async function delegatedHub(ports: HubSkillScopePorts, sessionId: string): Promise<string | undefined> {
  const visited = new Set<string>([sessionId]);
  let cursor = sessionId;
  for (let depth = 0; depth < MAX_HUB_SKILL_LINEAGE_DEPTH; depth += 1) {
    const facts = await ports.lineage(cursor);
    if (facts === undefined || facts.origin !== 'subagent' || facts.parentSessionId === undefined) return undefined;
    cursor = facts.parentSessionId;
    if (visited.has(cursor)) return undefined;
    visited.add(cursor);
    const owner = ports.locator.bySession(cursor);
    if (owner !== undefined) return owner.hubId;
  }
  return undefined;
}

/**
 * Match the session's native workspace to the workspace identities the Hubs
 * recorded on their projects, and accept the answer only when exactly one
 * distinct Hub matches.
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
