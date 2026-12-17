import type { Project, TransferProjectCandidate, TransferProjectDecision } from '../../shared/types.js';
import { KanbanError } from '../../shared/errors.js';
import { isAbsolutePath } from '../validation.js';
import type { ManifestProject, ManifestTask } from './archive-format.js';

/**
 * Project mapping for an import: which archived project identity links to a
 * destination project, which needs the person's adopt-or-ignore choice, and the
 * check that every choice the apply receives is complete and consistent.
 *
 * Pure: a folder is never inspected here. Registering an adopted folder reuses the
 * existing project registration and Git-association validation at apply time.
 */

/** The identity a project answers to in boards and archives. */
const identityOf = (project: Project): string => project.publishedKey ?? project.projectKey;

type CountsByProject = ReadonlyMap<string, number> | Readonly<Record<string, number>>;
const countFor = (counts: CountsByProject, key: string): number => (counts instanceof Map ? counts.get(key) : (counts as Readonly<Record<string, number>>)[key]) ?? 0;

/**
 * Match every archived project against the destination Hub by identity.
 *
 * Only a registered project that has a directory can be a match: a published
 * placeholder holds an identity without a folder, so it is reported as unmatched and
 * the person still chooses a folder for it.
 */
export function planProjectMapping(
  manifestProjects: readonly ManifestProject[],
  manifestTasks: readonly Pick<ManifestTask, 'projectKey'>[],
  scheduleCountByProject: CountsByProject,
  hubProjects: readonly Project[],
): TransferProjectCandidate[] {
  const registered = new Map<string, Project>();
  for (const project of hubProjects) {
    if (project.origin === 'published' || project.projectPath === undefined) continue;
    registered.set(identityOf(project), project);
  }
  const taskCounts = new Map<string, number>();
  for (const task of manifestTasks) taskCounts.set(task.projectKey, (taskCounts.get(task.projectKey) ?? 0) + 1);
  return manifestProjects.map(project => {
    const found = registered.get(project.key);
    return {
      key: project.key, name: project.name,
      taskCount: taskCounts.get(project.key) ?? 0,
      scheduleCount: countFor(scheduleCountByProject, project.key),
      match: found === undefined ? null : { projectId: found.id, name: found.name },
    };
  });
}

/** One archived project as the apply resolves it. */
export type ResolvedProjectDecision =
  | { readonly key: string; readonly action: 'link'; readonly projectId: string }
  | { readonly key: string; readonly action: 'adopt'; readonly path: string }
  | { readonly key: string; readonly action: 'ignore' };

const invalid = (message: string, details?: Record<string, unknown>): never => { throw new KanbanError('TRANSFER_PROJECT_DECISION_INVALID', message, details); };

const folderKey = (path: string): string => (path.length > 1 ? path.replace(/[\\/]+$/, '') : path);

/**
 * Check the person's project decisions against the candidates and resolve every
 * candidate to one outcome, in the candidates' order.
 *
 * A matched candidate links without a decision (it may still be ignored on purpose,
 * never adopted: its identity is already held). An unmatched candidate that brings
 * tasks or schedules needs an explicit adopt or ignore; one that brings nothing is
 * ignored when no decision names it. A decision naming an unknown key, repeating a
 * key, adopting a relative path, or sending two identities to one folder is refused.
 */
export function validateProjectDecisions(candidates: readonly TransferProjectCandidate[], decisions: readonly TransferProjectDecision[]): ResolvedProjectDecision[] {
  const byKey = new Map(candidates.map(candidate => [candidate.key, candidate]));
  const chosen = new Map<string, TransferProjectDecision>();
  const folders = new Map<string, string>();
  for (const decision of decisions) {
    const candidate = byKey.get(decision.key);
    if (candidate === undefined) invalid('The project decision names "' + decision.key + '", which the archive does not carry.', { key: decision.key });
    if (chosen.has(decision.key)) invalid('The project "' + decision.key + '" has more than one decision.', { key: decision.key });
    if (decision.action === 'adopt') {
      if (typeof decision.path !== 'string' || decision.path.trim() === '' || !isAbsolutePath(decision.path)) invalid('The folder chosen for project "' + decision.key + '" is not an absolute path.', { key: decision.key });
      if (candidate!.match !== null) invalid('The project "' + decision.key + '" already links to "' + candidate!.match.name + '" and cannot be adopted again.', { key: decision.key });
      const folder = folderKey(decision.path);
      const holder = folders.get(folder);
      if (holder !== undefined) invalid('Projects "' + holder + '" and "' + decision.key + '" cannot share one folder.', { key: decision.key, other: holder });
      folders.set(folder, decision.key);
    } else if ((decision as { action: string }).action !== 'ignore') invalid('The decision for project "' + decision.key + '" is neither adopt nor ignore.', { key: decision.key });
    chosen.set(decision.key, decision);
  }
  const unmapped = candidates.filter(candidate => candidate.match === null && !chosen.has(candidate.key) && (candidate.taskCount > 0 || candidate.scheduleCount > 0));
  if (unmapped.length > 0) {
    throw new KanbanError('TRANSFER_PROJECT_UNMAPPED', 'Choose a folder or ignore each of these projects before importing: ' + unmapped.map(candidate => candidate.name).join(', ') + '.', { keys: unmapped.map(candidate => candidate.key) });
  }
  return candidates.map((candidate): ResolvedProjectDecision => {
    const decision = chosen.get(candidate.key);
    if (decision?.action === 'adopt') return { key: candidate.key, action: 'adopt', path: decision.path };
    if (decision?.action === 'ignore') return { key: candidate.key, action: 'ignore' };
    if (candidate.match !== null) return { key: candidate.key, action: 'link', projectId: candidate.match.projectId };
    return { key: candidate.key, action: 'ignore' };
  });
}

/** The identities whose tasks and schedules an import skips. */
export function ignoredProjectKeys(resolved: readonly ResolvedProjectDecision[]): Set<string> {
  return new Set(resolved.filter(decision => decision.action === 'ignore').map(decision => decision.key));
}
