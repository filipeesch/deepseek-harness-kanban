import { missingContextFindings } from '../../src/domain/coordination-plan.js';
import { ensureLocalStageIdentity } from '../../src/domain/stage-identity.js';
import type { HubState } from '../../src/shared/types.js';

/**
 * Complete the gate context Start now requires, directly in the state and without a
 * revision bump, for tests whose subject is not the context rule. Each added gate has
 * no milestones, so it is the reviewed unconditional gate the planner would author.
 * Tests that exercise the rule itself author their own gates and never call this.
 */
export function fillMissingContext(hub: HubState, planId: string, context = 'Continue your work.'): number {
  const plan = hub.coordination?.plans.find(value => value.id === planId);
  if (plan === undefined) return 0;
  const findings = missingContextFindings(hub, plan).filter(finding => finding.taskId !== undefined && finding.columnId !== undefined);
  let added = 0;
  for (const finding of findings) {
    const task = hub.tasks.find(value => value.id === finding.taskId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    if (task === undefined || board === undefined) continue;
    // A stage the board never identified gets its local identity, as authoring a gate would.
    const stageIdentity = ensureLocalStageIdentity(board, finding.columnId!, () => 'stage-' + finding.columnId!);
    plan.gates.push({
      id: 'filled-' + plan.id + '-' + task.id + '-' + finding.columnId,
      taskId: task.id,
      stage: { columnId: finding.columnId!, stageIdentity },
      prerequisites: [],
      unlockContext: context,
      updatedAt: plan.updatedAt,
    });
    added += 1;
  }
  return added;
}
