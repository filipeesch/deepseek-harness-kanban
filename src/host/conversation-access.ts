import {
  classifyHubSkillLineage,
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

/** One card conversation the caller is verified to reach. */
export interface AuthorizedTaskConversation {
  readonly hubId: string;
  readonly taskId: string;
}

/**
 * One conversation a caller is verified to reach for a passive read.
 * A card target names its Hub and task; a root standalone target carries only its kind.
 */
export type AuthorizedConversation =
  | { readonly kind: 'card'; readonly hubId: string; readonly taskId: string }
  | { readonly kind: 'standalone' };

/** The verified calling role in a passive read. */
type CallerKind =
  | { readonly kind: 'card'; readonly hubId: string }
  | { readonly kind: 'standalone' };

/**
 * Classify the actual calling conversation from its verified lineage: a card
 * conversation or its verified delegated descendant is Hub-bound, while a
 * lineage that is not card-owned is standalone. Anything unverifiable is refused.
 */
async function callerKind(ports: ConversationAccessPorts, sessionId: string): Promise<CallerKind | undefined> {
  const proof = await classifyHubSkillLineage({
    locator: { bySession: id => ports.bySession(id) },
    lineage: id => ports.lineage(id),
    workspaces: () => ports.workspaces(),
    hubs: () => ports.hubs(),
  }, sessionId);
  if (proof.kind === 'card') return { kind: 'card', hubId: proof.hubId };
  if (proof.kind === 'ordinary') return { kind: 'standalone' };
  return undefined;
}

/**
 * Authorize one passive transcript read.
 *
 * A card conversation, or its verified delegated descendant, reads only card
 * conversations of its own Hub. A caller whose verified lineage is not card-owned
 * (a standalone chat, or its delegated descendant) reads any card conversation of
 * any Hub and any other root standalone conversation, with no workspace or Hub
 * requirement. A delegated subagent of a card, a subagent chat, an unreadable
 * header, and an unknown target are refused before any history is read; an
 * unknown target answers exactly like an unauthorized one.
 */
export async function authorizeTranscript(
  ports: ConversationAccessPorts,
  callerSessionId: string,
  targetSessionId: string,
): Promise<AuthorizedConversation | undefined> {
  if (callerSessionId.length === 0 || targetSessionId.length === 0) return undefined;
  try {
    const caller = await callerKind(ports, callerSessionId);
    if (caller === undefined) return undefined;
    const target = ports.bySession(targetSessionId);
    if (target !== undefined) {
      if (caller.kind === 'card' && caller.hubId !== target.hubId) return undefined;
      return { kind: 'card', hubId: target.hubId, taskId: target.taskId };
    }
    if (caller.kind === 'card') return undefined;
    const facts = await ports.lineage(targetSessionId);
    if (facts === undefined || facts.origin === 'subagent') return undefined;
    return { kind: 'standalone' };
  } catch {
    return undefined;
  }
}

/** Check the mutable part of a standalone grant from facts read at admission.
 * The caller's immutable lineage must already have been verified separately.
 */
export function standaloneAffiliation(
  ports: Pick<ConversationAccessPorts, 'bySession' | 'byTask' | 'hubs'>,
  workspaces: readonly HubSkillWorkspaceFacts[],
  callerSessionId: string,
  targetTaskId: string,
): AuthorizedTaskConversation | undefined {
  const own = workspaces.filter(workspace => workspace.sessionIds.includes(callerSessionId));
  if (own.length !== 1 || ports.bySession(callerSessionId) !== undefined) return undefined;
  const target = ports.byTask?.(targetTaskId);
  const hubs = ports.hubs().filter(hub => hub.projects.some(project => project.workspaceId === own[0]!.id));
  if (target === undefined || hubs.length !== 1 || hubs[0]!.id !== target.hubId) return undefined;
  return { hubId: target.hubId, taskId: targetTaskId };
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
): Promise<AuthorizedTaskConversation | undefined> {
  if (callerSessionId.length === 0 || targetTaskId.length === 0) return undefined;
  // Workspace attachment is independent of origin: even an attached subagent is
  // not a standalone chat. Verify the actual caller, never an ancestor's scope.
  if (ports.bySession(callerSessionId) !== undefined || ports.byTask?.(targetTaskId) === undefined) return undefined;
  try {
    const origin = await ports.lineage(callerSessionId);
    if (origin === undefined || origin.origin === 'subagent') return undefined;
    const workspaces = await ports.workspaces();
    return standaloneAffiliation(ports, workspaces, callerSessionId, targetTaskId);
  } catch {
    return undefined;
  }
}
