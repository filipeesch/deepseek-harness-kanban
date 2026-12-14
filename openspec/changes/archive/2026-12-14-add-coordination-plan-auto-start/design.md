# Design

## Context

See proposal.md for motivation. Observed at revision e47b265 (filipeesch/main, 0 commits behind):

- `evaluateCoordinationEntry` (src/domain/coordination-plan.ts) is called only by admissions someone already authorized: turn-end advance (src/host/advance-admission.ts), manual move and decision (src/host/app.ts), scripted routing (src/host/scripted-routing.ts), exceptional admission. Nothing starts a card because a gate became satisfied.
- The only unattended release is `deferredReleasePass` in src/host/app.ts, limited to cards created with `coordination_plan_id`. The 44 members of the live plan were created without it.
- `hubs.subscribe` in the host constructor and `initialize()` already trigger `deferredReleasePass`; a start pass can reuse both edges.
- The manual move builds a `PendingTransition` (no `origin`, `sourceEntryId`, `destinationStageIdentity`) and calls `evaluateCoordinationEntry` inside the Hub transaction.
- The prior design (add-coordination-plan) says the plan "does not choose routes" and not to "turn mere membership or a future rule into a route choice". This change keeps that: only a gate the planner marked `autoStart`, in a revision the planner explicitly Started, may admit a route that the workflow already configures.
- The Local Execution board has backlog to explore authored as "the owner starts a standalone card, or the managed card verifies its manager's start, capacity and prerequisites". The Manager card (RD-MGR) may start the same cards.

## Goals / Non-Goals

**Goals:** an active plan starts opt-in members unattended when prerequisites are proven; bounded concurrency per plan; no duplicate entry or release; every existing guard unchanged.

**Non-Goals:** machine-load awareness; changing gates without `autoStart`; starting through a route the workflow does not configure; coordinating with the Manager beyond safe race handling; new screens.

## Decisions

### Data model: optional, frozen with the revision
`CoordinationGate.autoStart?: boolean` and `CoordinationPlan.maxInProgress?: number`; `CoordinationGateInput` and `CoordinationPlanPatch` carry them; `CoordinationPlanSnapshot` freezes `maxInProgress` and the gates (including the flag). The effective limit is the frozen value or 6. Limits go in `COORDINATION_LIMITS` (min 1, max 20, default 6). Absence means today's behavior, so no stored-Hub rewrite. Alternative: a plan-level boolean enabling all gates. Rejected: the owner chose opt-in per gate, and the live plan mixes merge gates that must not start a card.

### Pure candidate computation
`autoStartCandidates(hub, isBusy?)` in src/domain/coordination-plan.ts, pure and table-testable, reads the effective rules (`effectiveCoordinationRules`) of each active plan and returns an ordered list plus slot usage and, per skipped gate, a reason (`not-startable`, `busy`, `no-slot`, `invalid`). A gate is a candidate when: plan active; `autoStart`; no gate findings; the gate has no committed release for that member at any revision or outcome (a removed and re-authored gate has a new identity and may start); every prerequisite reached (`reachedCoordinationStage`); the member is not already past or in the destination (the current destination placement or a destination entry fact later than the milestones also suppresses a candidate); the member's current stage has a route to the destination (`transitionAccess` allowed, not restricted, source not a decision or scripted stage; a source stage that authors no transition list permits any other stage, so it counts as a configured route); and the member is idle (no `operation`, `pendingTransition`, unresolved stage entry, `autoMode.hold`, `autoMode.pause`, project operation, or host-reported pending user work or running turn). The durable release rule is what makes Stop/Start and milestone re-entry unable to re-arm a started member; timestamps never decide whether a gate already started. In progress = member whose stage is neither the board's initial stage nor terminal (no allowed exits), or whose pending transition targets such a stage. Order = timestamp of the last proven prerequisite (`CoordinationEntryFact.at`), then member order. Gates with no prerequisites order by Start time. Alternatives: priority field (more authoring surface, not requested) and LIFO (starves).

### Host start pass, same admission path
`autoStartPass()` mirrors `deferredReleasePass`: runs at the `hubs.subscribe` edge and in `initialize()`, serialized per plan, with a re-run flag if triggered during a run. For each candidate within the free slots it runs one Hub transaction that recomputes candidacy against the draft, rechecks slots, evaluates the gate with `evaluateCoordinationEntry`, then writes the `PendingTransition` and returns for the normal drain. The manual move's admission code is extracted to a shared function used by both so there is one place that builds the transition, checks `TASK_BUSY`, the source stage entry identity (`stageEntry.id` equality, so a replaced source entry is refused with `REVISION_CONFLICT`), and the route. Manual moves keep their behavior apart from that explicit source-entry refusal on a race. The transition has no `origin` (so it does not depend on auto mode), `reason` "Coordination Plan: gate satisfied (revision N)", and the gate's release is committed by the existing drain. When the destination authors an entry instruction the transition uses the instructed `run` mode with that instruction, so the destination instruction and paragraph deliver together through the same stage-instruction admission an auto-mode advance uses; a destination without an instruction uses `move` and starts no agent turn. Host-reported native busy facts (running turn, pending user work) are read fresh before the durable admission; the pure projection cannot read them. A failed admission leaves the gate pending and reports an Issue; there is never a substitute route. Concurrency: the transaction rechecks `columnId`, `stageEntry.id`, and `pendingTransition`; losing a race to a manual or Manager move is a silent drop (`TASK_MOVED` / `REVISION_CONFLICT`). One release per entry already exists; a retried pass reuses it.
Alternative: have the pass call the public task command bus. Rejected: it would add a second path with different guards.

### Slots
The limit applies inside the admitting transaction against the draft state, so the committed in-progress count from automatic starts never exceeds the limit. Cards started by people, the Manager or agents are counted but never blocked. If the count is already above the limit, nothing starts and nothing moves back. When a member enters a terminal stage the existing subscribe edge re-runs the pass, so the next queued gate starts in the same reconciliation.

### Validation and tools
`validateCoordinationPlan` adds: limit range and integer; `autoStart` on a gate whose destination no configured route of any stage the member can reach leads to is an activation finding (blocks Start). A stage that authors no transition list permits any other stage and counts as a configured route, matching `transitionAccess`. `create_coordination_plan` and `patch_coordination_plan` accept `auto_start` on gates and `max_in_progress` on the plan; the gate edit rule "may change only unlock_context" is extended to also allow `auto_start`. Tool descriptions and the planner skill state that Start of the exact revision authorizes automatic starts. Only the planner preset receives these tools (no change to the role masks).

### Projection and UI
`coordinationGatesOfTask` and `coordinationPlanView` add a state derived from the candidate computation: `ready-waiting` and `auto-started` (a release that began with the automatic pass, recorded on the release as `origin: 'auto-start'`), plus `slots: { used, limit }`. `ready-waiting` covers every satisfied opted-in gate that is not yet committed to an entry: queued or not startable now (with its skip reason) and a ready candidate awaiting the host reconciliation (with the generic reason that the host will admit the start); the projection never sees native busy facts, so a card skipped only by a running turn or pending user work shows the same ready state with that generic reason. The client renders these as text labels inside the existing Held / Issues / All cards views and the member Entry gates section using Coordination Plan v3 components. They are not holds, so the workflow marker is unchanged. No design reference is recorded here; the owner chose to skip UX Designer.

### Documentation
docs/user/coordination.md gets an "Automatic start" section and loses the statement that a plan never starts work; the delta spec updates `coordination-plans`; the planner skill and docs/development/presets.md are checked for the old contract. The user guide states the durable one-start-per-gate rule, the source-stage route rule, the instructed-entry path, and the ready-waiting label semantics.

## Risks / Trade-offs

- [Auto start races the Manager (RD-MGR) that also starts cards] → transaction rechecks stage entry and pending state; the loser is dropped; one release per entry. Owners who want only the Manager can leave `autoStart` off.
- [The live plan has 8 members in progress, above the default limit 6, so nothing would start] → expected and documented; the planner chooses a limit when enabling. The limit counts all in-progress members, not only automatic ones, so it also bounds the whole plan.
- [Gate in a stage with no direct route, such as a merge gate on a backlog card] → stays a guard, reported as not startable now.
- [Active plan is immutable, so enabling needs Stop, patch, Start] → kept deliberately; Stop starts nothing and keeps admitted work.
- [Starting many cards exhausts the machine] → bounded by `maxInProgress`; no hardware metrics in scope.
- [Pass cost on large Hubs] → the pass runs only for Hubs with an active plan holding an `autoStart` gate and is O(gates), bounded by `COORDINATION_LIMITS`.

## Migration Plan

Optional fields; no rewrite of stored Hubs; an older host ignores them (older hosts do not start cards, which is the previous behavior). Downgrade after enabling `autoStart` follows the existing pre-upgrade snapshot rule. A card's release history is unaffected. Rollback of the feature is to turn `autoStart` off in a new revision; already admitted starts keep their delivery.

## Decisive acceptance (deterministic fixtures, no real model, no owner profile)

Baseline on the unchanged host, same fixture: one satisfied gate, card in backlog, plan active gives 0 destination entries and 0 sends indefinitely (the live Hub shows 3 satisfied gates and 0 starts, a scenario count, not a rate). Targets are the scenarios of the delta spec: exactly 1 entry, 1 release, 1 delivery per start; 0 without opt-in or when not active; never above `maxInProgress` at any committed state with FIFO order; no duplicate across restart or concurrent passes; no start for busy, paused, or not-startable members; no-turn outcome for a destination without agent.
