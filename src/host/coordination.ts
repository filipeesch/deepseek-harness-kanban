import type { HubState } from '../shared/types.js';
import type { CoordinationPlan, CoordinationPlanPatch } from '../shared/coordination.js';
import type { CoordinationPlanView } from '../domain/coordination-types.js';
import {
  coordinationPlanView,
  createCoordinationPlan,
  patchCoordinationPlan,
  startCoordinationPlan,
  stopCoordinationPlan,
  validateCoordinationPlan,
  type CoordinationPlanInput,
} from '../domain/coordination-plan.js';
import { planCoordinationDetail } from '../domain/coordination-view.js';
import type { HubRepository } from './hub-repository.js';

/** What one plan read reports: the record, its validation, and the expanded overview. */
export interface CoordinationPlanRead {
  readonly plan: CoordinationPlan;
  readonly validation: ReturnType<typeof validateCoordinationPlan>;
  readonly detail?: ReturnType<typeof planCoordinationDetail>;
}

/** The plan filter one list read accepts; every field narrows the result. */
export interface CoordinationPlanQuery {
  readonly hubId?: string;
  readonly boardId?: string;
  readonly projectId?: string;
  readonly ownerTaskId?: string;
}

/**
 * The host surface the coordination plan tools use. It owns no scheduling: writes
 * go through the repository transaction, and reads report persisted state only.
 */
export class CoordinationPlans {
  constructor(private readonly hubs: HubRepository) {}

  private hubOfPlan(planId: string): HubState | undefined {
    const hubId = this.hubs.planOwnerHub(planId);
    if (hubId === undefined) return undefined;
    return this.hubs.get(hubId);
  }

  async create(input: CoordinationPlanInput): Promise<CoordinationPlan> {
    const located = this.hubs.requireTask(input.ownerTaskId);
    return this.hubs.hub(located.hubId).createCoordinationPlan(input);
  }

  async patch(planId: string, patch: CoordinationPlanPatch): Promise<CoordinationPlan> {
    const hubId = this.hubs.planOwnerHub(planId);
    if (hubId === undefined) throw new Error('Coordination plan does not exist.');
    return this.hubs.hub(hubId).patchCoordinationPlan(planId, patch);
  }

  async start(planId: string, expectedRevision: number): Promise<CoordinationPlan> {
    const hubId = this.hubs.planOwnerHub(planId);
    if (hubId === undefined) throw new Error('Coordination plan does not exist.');
    return this.hubs.hub(hubId).startCoordinationPlan(planId, expectedRevision);
  }

  async stop(planId: string): Promise<CoordinationPlan> {
    const hubId = this.hubs.planOwnerHub(planId);
    if (hubId === undefined) throw new Error('Coordination plan does not exist.');
    return this.hubs.hub(hubId).stopCoordinationPlan(planId);
  }

  list(query: CoordinationPlanQuery = {}): CoordinationPlanView[] {
    const views: CoordinationPlanView[] = [];
    const hubs = query.hubId === undefined ? this.hubs.list() : [this.hubs.requireHub(query.hubId)];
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
    return { plan, validation: validateCoordinationPlan(hub, plan), detail: planCoordinationDetail(hub, plan) };
  }

  validate(planId: string): ReturnType<typeof validateCoordinationPlan> | undefined {
    const hub = this.hubOfPlan(planId);
    if (hub === undefined) return undefined;
    const plan = (hub.coordination?.plans ?? []).find(value => value.id === planId);
    return plan === undefined ? undefined : validateCoordinationPlan(hub, plan);
  }
}
