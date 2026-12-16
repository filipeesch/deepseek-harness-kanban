import { KanbanError } from '../shared/errors.js';
import type { HubState } from '../shared/types.js';
import type { CoordinationPlan, CoordinationPlanPatch, CoordinationRelease } from '../shared/coordination.js';
import type { CoordinationPlanView } from '../domain/coordination-types.js';
import {
  coordinationPlanView,
  createCoordinationPlan,
  finishCoordinationWork,
  normalizeMaxParallel,
  patchCoordinationPlan,
  startCoordinationPlan,
  stopCoordinationPlan,
  validateCoordinationPlan,
  type CoordinationFinishResult,
  type CoordinationPatchResult,
  type CoordinationPlanInput,
  type CoordinationStartInput,
  type CoordinationStopInput,
} from '../domain/coordination-plan.js';
import { memberBlocks, planCoordinationDetail, type CoordinationMemberBlock } from '../domain/coordination-view.js';
import type { HubRepository } from './hub-repository.js';

/** What one plan read reports: the record, its validation, and the expanded overview. */
export interface CoordinationPlanRead {
  readonly plan: CoordinationPlan;
  readonly validation: ReturnType<typeof validateCoordinationPlan>;
  readonly detail?: ReturnType<typeof planCoordinationDetail>;
  readonly releases: readonly CoordinationRelease[];
  /** The first milestone each waiting member still needs, read in place from the same Hub snapshot. */
  readonly blocks?: ReadonlyMap<string, CoordinationMemberBlock>;
}

/** One member named in a small Start, Stop, or finish receipt. */
export interface CoordinationStageReceipt {
  readonly id: string;
  readonly name?: string;
}

/** One member named in a small Start or Stop receipt: identifier, title, and stage. */
export interface CoordinationMemberReceipt {
  readonly taskId: string;
  readonly title: string;
  readonly stage: CoordinationStageReceipt;
}

/** What Start did: the plan record and only the woken members. */
export interface CoordinationStartResult {
  readonly plan: CoordinationPlan;
  readonly woken: readonly CoordinationMemberReceipt[];
}

/** What Stop did: the plan record and only the members it halted. */
export interface CoordinationStopResult {
  readonly plan: CoordinationPlan;
  readonly halted: readonly CoordinationMemberReceipt[];
}

/** The plan filter one list read accepts; every field narrows the result. */
export interface CoordinationPlanQuery {
  readonly hubId?: string;
  readonly boardId?: string;
  readonly projectId?: string;
  readonly ownerTaskId?: string;
}

/** The host services the plan tools may consult beside the Hub repository. */
export interface CoordinationPlansOptions {
  /** Whether a card currently has pending user work; absent reports none. */
  readonly nativeBusy?: (taskId: string) => Promise<boolean>;
}

/** The filters the get tool accepts: a card and/or a changed-since time. */
export interface CoordinationGetFilters {
  readonly taskId?: string;
  readonly updatedSince?: string;
}

/**
 * The host surface the coordination plan tools use. It owns no scheduling: writes
 * go through the repository transaction, and reads report persisted state only.
 */
export class CoordinationPlans {
  constructor(private readonly hubs: HubRepository, private readonly options: CoordinationPlansOptions = {}) {}

  private hubOfPlan(planId: string): Readonly<HubState> | undefined {
    const hubId = this.hubs.planOwnerHub(planId);
    if (hubId === undefined) return undefined;
    return this.hubs.viewHub(hubId);
  }

  private async busyPredicate(plan: CoordinationPlan): Promise<(taskId: string) => boolean> {
    const busy = new Set<string>();
    if (this.options.nativeBusy === undefined) return () => false;
    for (const member of plan.members) {
      try { if (await this.options.nativeBusy(member)) busy.add(member); } catch { busy.add(member); }
    }
    return taskId => busy.has(taskId);
  }

  private requiredPlan(planId: string): { hub: Readonly<HubState>; plan: CoordinationPlan; hubId: string } {
    const hubId = this.hubs.planOwnerHub(planId);
    if (hubId === undefined) throw new KanbanError('PLAN_NOT_FOUND', 'Coordination plan does not exist.');
    const hub = this.hubs.viewHub(hubId);
    const plan = hub?.coordination?.plans.find(value => value.id === planId);
    if (hub === undefined || plan === undefined) throw new KanbanError('PLAN_NOT_FOUND', 'Coordination plan does not exist.');
    return { hub, plan, hubId };
  }

  private memberReceipt(hub: HubState, taskId: string): CoordinationMemberReceipt {
    const task = hub.tasks.find(value => value.id === taskId);
    const board = task === undefined ? undefined : hub.boards.find(value => value.id === task.boardId);
    const stage = task === undefined || board === undefined ? undefined : board.workflow.columns.find(column => column.id === task.columnId);
    return {
      taskId,
      title: task?.title ?? taskId,
      stage: { id: task?.columnId ?? '', ...(stage === undefined ? {} : { name: stage.name }) },
    };
  }

  async create(input: CoordinationPlanInput): Promise<CoordinationPlan> {
    const located = this.hubs.findTaskView(input.ownerTaskId);
    if (located === undefined) throw new KanbanError('TASK_NOT_FOUND', 'Task does not exist.');
    return this.hubs.hub(located.hubId).createCoordinationPlan(input);
  }

  async patch(planId: string, patch: CoordinationPlanPatch): Promise<CoordinationPatchResult> {
    const { hubId } = this.requiredPlan(planId);
    return this.hubs.hub(hubId).patchCoordinationPlan(planId, patch);
  }

  async start(planId: string, input: CoordinationStartInput): Promise<CoordinationStartResult> {
    const { plan, hubId } = this.requiredPlan(planId);
    const nativeBusy = await this.busyPredicate(plan);
    const started = await this.hubs.hub(hubId).startCoordinationPlan(planId, { ...input, nativeBusy });
    const hub = this.hubs.requireHub(hubId);
    const wakes = started.lastActive?.wakes ?? [];
    return { plan: started, woken: wakes.map(wake => this.memberReceipt(hub, wake.taskId)) };
  }

  async stop(planId: string, input: CoordinationStopInput = {}): Promise<CoordinationStopResult> {
    const { hubId, plan } = this.requiredPlan(planId);
    // A halt message reaches only members that occupy a slot, read with the pending-work facts Start reads.
    const nativeBusy = input.haltInFlight === true ? await this.busyPredicate(plan) : undefined;
    const stopped = await this.hubs.hub(hubId).stopCoordinationPlan(planId, { ...input, ...(nativeBusy === undefined ? {} : { nativeBusy }) });
    const hub = this.hubs.requireHub(hubId);
    return { plan: stopped.plan, halted: stopped.affected.map(taskId => this.memberReceipt(hub, taskId)) };
  }

  list(query: CoordinationPlanQuery = {}): CoordinationPlanView[] {
    const views: CoordinationPlanView[] = [];
    const hubs = query.hubId === undefined ? this.hubs.hubViews() : [this.hubs.requireHub(query.hubId)];
    for (const hub of hubs) {
      for (const plan of hub.coordination?.plans ?? []) {
        // board_id and project_id narrow to plans whose owner card lives there; plans
        // themselves span the Hub, so membership is never filtered by them.
        if (query.boardId !== undefined && plan.boardId !== query.boardId) continue;
        if (query.projectId !== undefined && plan.projectId !== query.projectId) continue;
        if (query.ownerTaskId !== undefined && plan.ownerTaskId !== query.ownerTaskId) continue;
        const board = hub.boards.find(value => value.id === plan.boardId);
        if (board === undefined) continue;
        views.push(coordinationPlanView(hub, plan));
      }
    }
    return views;
  }

  get(planId: string): CoordinationPlanRead | undefined {
    const hub = this.hubOfPlan(planId);
    if (hub === undefined) return undefined;
    const plan = (hub.coordination?.plans ?? []).find(value => value.id === planId);
    if (plan === undefined) return undefined;
    return {
      plan,
      validation: validateCoordinationPlan(hub, plan, { activationAt: this.hubs.operationDeps().now() }),
      detail: planCoordinationDetail(hub, plan),
      releases: hub.coordination?.releases ?? [],
      blocks: memberBlocks(hub, plan),
    };
  }

  /** The tool read: the same plan with validation that knows pending user work. */
  async read(planId: string): Promise<CoordinationPlanRead | undefined> {
    const initial = this.hubOfPlan(planId);
    if (initial === undefined) return undefined;
    const plan = (initial.coordination?.plans ?? []).find(value => value.id === planId);
    if (plan === undefined) return undefined;
    const nativeBusy = await this.busyPredicate(plan);
    // Views are stale across the pending-work awaits: validate the current snapshot.
    const hub = this.hubOfPlan(planId);
    if (hub === undefined) return undefined;
    const current = (hub.coordination?.plans ?? []).find(value => value.id === planId);
    if (current === undefined) return undefined;
    return {
      plan: current,
      validation: validateCoordinationPlan(hub, current, { nativeBusy, activationAt: this.hubs.operationDeps().now() }),
      detail: planCoordinationDetail(hub, current),
      releases: hub.coordination?.releases ?? [],
      blocks: memberBlocks(hub, current),
    };
  }

  /** Validate the way the next Start would, optionally at the limit the caller will pass to Start. */
  async validate(planId: string, options: { readonly maxParallel?: number; readonly suggestions?: boolean } = {}): Promise<ReturnType<typeof validateCoordinationPlan> | undefined> {
    const initial = this.hubOfPlan(planId);
    if (initial === undefined) return undefined;
    const plan = (initial.coordination?.plans ?? []).find(value => value.id === planId);
    if (plan === undefined) return undefined;
    const nativeBusy = await this.busyPredicate(plan);
    // Views are stale across the pending-work awaits: validate the current snapshot.
    const hub = this.hubOfPlan(planId);
    if (hub === undefined) return undefined;
    const current = (hub.coordination?.plans ?? []).find(value => value.id === planId);
    if (current === undefined) return undefined;
    return validateCoordinationPlan(hub, current, {
      nativeBusy,
      activationAt: this.hubs.operationDeps().now(),
      ...(options.maxParallel === undefined ? {} : { maxParallel: normalizeMaxParallel(options.maxParallel) }),
      ...(options.suggestions === true ? { suggestions: true } : {}),
    });
  }

  async finish(taskId: string): Promise<CoordinationFinishResult> {
    const located = this.hubs.findTaskView(taskId);
    if (located === undefined) throw new KanbanError('TASK_NOT_FOUND', 'Task does not exist.');
    const hub = this.hubs.viewHub(located.hubId);
    const plans = (hub?.coordination?.plans ?? []).filter(plan => plan.members.includes(taskId));
    if (plans.length === 0) throw new KanbanError('NOT_A_PLAN_MEMBER', 'Card ' + taskId + ' is not a member of any coordination plan.');
    const entries = plans.map(plan => ({ planId: plan.id, finishedAt: plan.finished?.[taskId] ?? '' }));
    if (plans.every(plan => plan.finished?.[taskId] !== undefined)) {
      const first = entries[0]!;
      return { taskId, planId: first.planId, finishedAt: first.finishedAt, plans: entries };
    }
    return this.hubs.hub(located.hubId).finishCoordinationWork(taskId);
  }
}
