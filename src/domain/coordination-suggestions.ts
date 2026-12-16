import type { Board, HubState, HubTask } from '../shared/types.js';
import type { CoordinationGate, CoordinationPlan } from '../shared/coordination.js';
import type { CoordinationSuggestion, CoordinationSuggestionLink } from './coordination-types.js';
import { ownedStageTargets } from './coordination-route.js';

/** A plan smaller than this never gets a parallelism suggestion. */
export const SUGGESTION_MIN_MEMBERS = 4;
/** The most candidate links one suggestion lists, so it never turns into noise. */
export const SUGGESTION_MAX_LINKS = 3;

/** The collaborators the analysis needs from the plan module; passed in so the two modules never import each other. */
export interface SuggestionFacts {
  readonly gates: readonly CoordinationGate[];
  /** The stable stage identity a column currently resolves to on one board. */
  readonly identityOf: (board: Board, columnId: string) => string | undefined;
  /** Whether a milestone is already proven, so it cannot hold anybody back. */
  readonly proven: (taskId: string, stageIdentity: string) => boolean;
}

interface Edge {
  /** The card that waits. */
  readonly from: string;
  /** The card whose milestone it waits for. */
  readonly to: string;
  readonly gate: CoordinationGate;
  readonly milestoneStageId: string;
  /** Position of the milestone stage in the milestone card's own flow; later means "wait for the other card to be nearly done". */
  readonly depth: number;
}

/** The stage identities a member can start working in: the next stages from its first stage, or the stage it already works in. */
function startIdentities(board: Board, task: Pick<HubTask, 'columnId'>, identityOf: SuggestionFacts['identityOf']): Set<string> {
  const identities = new Set<string>();
  if (task.columnId !== board.workflow.initialColumnId) {
    const own = identityOf(board, task.columnId);
    if (own !== undefined) identities.add(own);
    return identities;
  }
  for (const target of ownedStageTargets(board.workflow, task.columnId)) identities.add(identityOf(board, target) ?? target);
  return identities;
}

/**
 * The critical path and width of one plan under the host slot rule, as a suggestion when the
 * milestone graph holds parallelism below the limit. Pure: it reads the Hub in place, writes
 * nothing, and returns at most one suggestion. Only gates on the stage a card starts working in
 * serialize cards; a gate on a later stage delays a card without stopping it from overlapping.
 * Each card is assumed to hold its slot for one wave, which is the optimistic bound.
 */
export function parallelismSuggestions(hub: Pick<HubState, 'tasks' | 'boards'>, plan: CoordinationPlan, limit: number, facts: SuggestionFacts): CoordinationSuggestion[] {
  const members = plan.members.filter(id => plan.finished?.[id] === undefined && hub.tasks.some(task => task.id === id));
  if (members.length < SUGGESTION_MIN_MEMBERS) return [];
  const order = new Map(members.map((id, index) => [id, index]));
  const edges: Edge[] = [];
  const waitsFor = new Map<string, Set<string>>();
  for (const id of members) waitsFor.set(id, new Set());
  for (const id of members) {
    const task = hub.tasks.find(value => value.id === id)!;
    const board = hub.boards.find(value => value.id === task.boardId);
    if (board === undefined) continue;
    const starts = startIdentities(board, task, facts.identityOf);
    for (const gate of facts.gates) {
      if (gate.taskId !== id || !starts.has(gate.stage.stageIdentity)) continue;
      for (const prerequisite of gate.prerequisites) {
        if (prerequisite.taskId === id || !order.has(prerequisite.taskId)) continue;
        if (facts.proven(prerequisite.taskId, prerequisite.stage.stageIdentity)) continue;
        const other = hub.tasks.find(value => value.id === prerequisite.taskId)!;
        const otherBoard = hub.boards.find(value => value.id === other.boardId);
        const depth = otherBoard === undefined ? 0 : otherBoard.workflow.columns.findIndex(column => column.id === prerequisite.stage.columnId);
        waitsFor.get(id)!.add(prerequisite.taskId);
        edges.push({ from: id, to: prerequisite.taskId, gate, milestoneStageId: prerequisite.stage.columnId, depth });
      }
    }
  }

  // Waves under the host rule: each wave admits ready members in member order, up to the limit.
  const done = new Set<string>();
  let remaining = members.length;
  let width = 0;
  while (remaining > 0) {
    const ready = members.filter(id => !done.has(id) && [...waitsFor.get(id)!].every(other => done.has(other)));
    // A cycle never becomes ready: validation reports it as an unreachable milestone, so it ends here.
    if (ready.length === 0) break;
    const admitted = ready.slice(0, Math.max(1, limit));
    width = Math.max(width, admitted.length);
    for (const id of admitted) done.add(id);
    remaining -= admitted.length;
  }
  if (remaining > 0) return [];

  // Critical path in cards: the longest chain of waits, memoized, with a guard against a cycle.
  const depthOf = new Map<string, number>();
  const next = new Map<string, Edge | undefined>();
  const visiting = new Set<string>();
  const chain = (id: string): number => {
    const known = depthOf.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 1;
    visiting.add(id);
    let best = 1;
    let via: Edge | undefined;
    for (const edge of edges) {
      if (edge.from !== id) continue;
      const length = 1 + chain(edge.to);
      if (length > best) { best = length; via = edge; }
    }
    visiting.delete(id);
    depthOf.set(id, best);
    next.set(id, via);
    return best;
  };
  let criticalPath = 0;
  let head = members[0]!;
  for (const id of members) {
    const length = chain(id);
    if (length > criticalPath) { criticalPath = length; head = id; }
  }

  if (width >= Math.min(limit, Math.floor(members.length / 2))) return [];

  const onPath: Edge[] = [];
  for (let at: string | undefined = head; at !== undefined;) {
    const edge = next.get(at);
    if (edge === undefined) break;
    onPath.push(edge);
    at = edge.to;
  }
  const candidates = [...onPath].sort((left, right) => right.depth - left.depth || (order.get(left.from)! - order.get(right.from)!));
  const links: CoordinationSuggestionLink[] = candidates.slice(0, SUGGESTION_MAX_LINKS).map(edge => ({
    gateId: edge.gate.id,
    taskId: edge.from,
    milestoneTaskId: edge.to,
    milestoneStageId: edge.milestoneStageId,
    change: 'Edit gate ' + edge.gate.id + ': name an earlier milestone of the other card, or remove the milestone, so the two cards can overlap.',
  }));
  return [{
    code: 'limited-parallelism',
    criticalPath,
    width,
    limit,
    message: 'These cards wait for each other one after another: a chain of ' + criticalPath + ' cards, with at most ' + width + ' working at once under a limit of ' + limit + '. Does each card really need the other to reach that milestone before it can start, or can some of them overlap?',
    links,
  }];
}
