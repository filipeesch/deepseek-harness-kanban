import type { Workflow } from '../shared/types.js';
import { authoredStageTargets, defaultDestination } from './transitions.js';

/**
 * The stages one workflow stage can still route into, in authored order.
 *
 * This is the optimistic reachability a plan validation uses: every route the
 * workflow declares counts, including a script's named exits and a decision
 * gate's options, while a stage that authors no destination permits none.
 */
export function ownedStageTargets(workflow: Workflow, columnId: string): string[] {
  const column = workflow.columns.find(value => value.id === columnId);
  if (column === undefined) return [];
  const targets: string[] = [];
  const authored = authoredStageTargets(column);
  if (authored === null) {
    // A stage that authors no list permits any other stage.
    return workflow.columns.map(value => value.id).filter(value => value !== columnId);
  }
  for (const rule of authored) {
    if (rule.to === columnId) continue;
    if (!workflow.columns.some(value => value.id === rule.to)) continue;
    if (!targets.includes(rule.to)) targets.push(rule.to);
  }
  // An instructed, non-deterministic stage with an empty authored list is terminal,
  // while a plain stage that authors nothing still advances to the next stage.
  if (column.scripted === undefined && column.decision === undefined && column.allowedTransitions === undefined) {
    const next = defaultDestination(workflow, columnId);
    if (next !== undefined && !targets.includes(next.id)) targets.push(next.id);
  }
  return targets;
}
