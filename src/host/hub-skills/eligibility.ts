/**
 * The durable Kanban state that decides which Hub a conversation's skills come
 * from: each Hub's project workspace identities, and each task's Hub and
 * session ownership.
 *
 * A fingerprint over exactly these facts lets the plugin invalidate the native
 * skill catalog when eligibility changes, without invalidating it for unrelated
 * card, board, or note edits.
 *
 * @module
 */

/** One Hub and the workspace identities its projects recorded. */
export interface HubSkillEligibilityHub {
  readonly id: string;
  readonly projects: ReadonlyArray<{ readonly workspaceId?: string }>;
}

/** One task and the conversations it owns. */
export interface HubSkillEligibilityTask {
  readonly hubId: string;
  readonly sessionIds: readonly string[];
}

/** The durable eligibility state the resolver reads. */
export interface HubSkillEligibilityFacts {
  readonly hubs: readonly HubSkillEligibilityHub[];
  readonly tasks: readonly HubSkillEligibilityTask[];
}

/**
 * A stable fingerprint of the facts that decide eligibility. Unrelated changes
 * — a rename, a description, a board edit, a position, a note — do not change it.
 * @param facts - the current Hubs and task ownership.
 * @returns a comparable fingerprint string.
 */
export function hubSkillEligibilityFingerprint(facts: HubSkillEligibilityFacts): string {
  const hubs = [...facts.hubs]
    .map(hub => hub.id + '=' + [...new Set(hub.projects.flatMap(project => project.workspaceId === undefined ? [] : [project.workspaceId]))].sort().join(','))
    .sort();
  const tasks = [...facts.tasks]
    .map(task => task.hubId + ':' + [...new Set(task.sessionIds)].sort().join(','))
    .sort();
  return 'hubs[' + hubs.join(';') + ']tasks[' + tasks.join(';') + ']';
}
