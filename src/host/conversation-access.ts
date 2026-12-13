import {
  resolveHubSkillScope,
  type HubSkillHubFacts,
  type HubSkillLineageFacts,
  type HubSkillWorkspaceFacts,
} from './hub-skill-scope.js';

/** The host facts conversation authorization reads; no caller identity is asserted by the model. */
export interface ConversationAccessPorts {
  /** The task lookup: a card conversation resolves its Hub directly. */
  readonly bySession: (sessionId: string) => { readonly hubId: string; readonly taskId: string } | undefined;
  /** The task lookup by task ID, for an explicitly addressed standalone target. */
  readonly byTask?: (taskId: string) => { readonly hubId: string } | undefined;
  /** One session's immutable header lineage facts, live or persisted. */
  readonly lineage: (sessionId: string) => Promise<HubSkillLineageFacts | undefined>;
  /** Every native workspace with its accounted sessions. */
  readonly workspaces: () => Promise<readonly HubSkillWorkspaceFacts[]>;
  /** Every Hub with its projects' recorded workspace identities. */
  readonly hubs: () => readonly HubSkillHubFacts[];
}

/** One conversation the caller is verified to reach. */
export interface AuthorizedConversation {
  readonly hubId: string;
  readonly taskId: string;
}

/**
 * The verified Hub of the actual calling conversation: a card conversation owns the
 * card's Hub, and an ordinary chat owns the one Hub whose projects recorded its
 * native workspace. An unverifiable lineage, an ambiguous workspace, or an absent
 * answer fails closed instead of guessing.
 */
export interface CallerHubScope {
  readonly hubId: string;
  /**
   * How the Hub was proven: card ownership, an explicit delegated lineage, or the
   * caller's own native workspace. Only `workspace` is standalone provenance.
   */
  readonly via: 'card' | 'lineage' | 'workspace';
}

/** The verified Hub of the actual calling conversation, with the evidence that named it. */
export async function callerScope(ports: ConversationAccessPorts, sessionId: string): Promise<CallerHubScope | undefined> {
  const scope = await resolveHubSkillScope({
    locator: { bySession: id => ports.bySession(id) },
    lineage: id => ports.lineage(id),
    workspaces: () => ports.workspaces(),
    hubs: () => ports.hubs(),
  }, sessionId);
  return scope === undefined ? undefined : { hubId: scope.hubId, via: scope.via };
}

/**
 * Authorize one passive transcript read of a card conversation.
 *
 * The caller must be the card conversation itself, a verified descendant of one, or a
 * standalone conversation whose workspace resolves to exactly one Hub. The target must
 * be a card conversation of that same Hub. Knowing either session ID grants nothing,
 * and an unknown target answers exactly like an unauthorized one.
 */
export async function authorizeTranscript(
  ports: ConversationAccessPorts,
  callerSessionId: string,
  targetSessionId: string,
): Promise<AuthorizedConversation | undefined> {
  if (callerSessionId.length === 0 || targetSessionId.length === 0) return undefined;
  const target = ports.bySession(targetSessionId);
  if (target === undefined) return undefined;
  const scope = await callerScope(ports, callerSessionId);
  if (scope === undefined || scope.hubId !== target.hubId) return undefined;
  return { hubId: target.hubId, taskId: target.taskId };
}

/**
 * Authorize one ordinary message sent from a standalone chat to a task.
 *
 * The caller must not be a card conversation: a card sender uses the existing card
 * path with its own access checks. The caller's verified Hub must be the target's Hub,
 * so a standalone chat in no Hub, in several Hubs, or in another Hub is refused before
 * the target is prepared.
 */
export async function authorizeStandaloneSend(
  ports: ConversationAccessPorts,
  callerSessionId: string,
  targetTaskId: string,
): Promise<AuthorizedConversation | undefined> {
  if (callerSessionId.length === 0 || targetTaskId.length === 0) return undefined;
  // A card conversation, and every verified descendant of one, keeps the card route.
  if (ports.bySession(callerSessionId) !== undefined) return undefined;
  const resolved = ports.byTask?.(targetTaskId);
  if (resolved === undefined) return undefined;
  // Standalone provenance is the caller's own native workspace membership. A delegated
  // lineage, even one that climbs to an ordinary chat with a workspace, is not the
  // caller's membership and is refused here, keeping the card route for descendants.
  const own = (await ports.workspaces()).filter(workspace => workspace.sessionIds.includes(callerSessionId)).map(workspace => workspace.id);
  if (own.length === 0) return undefined;
  const owned = new Set(own);
  const hubs = ports.hubs().filter(hub => hub.projects.some(project => project.workspaceId !== undefined && owned.has(project.workspaceId)));
  // An ambiguous or absent Hub fails closed instead of guessing.
  if (hubs.length !== 1 || hubs[0]!.id !== resolved.hubId) return undefined;
  return { hubId: resolved.hubId, taskId: targetTaskId };
}
