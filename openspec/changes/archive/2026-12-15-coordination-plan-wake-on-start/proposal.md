# Proposal

## Why

A Coordination Plan is meant to be the deterministic mechanism that wakes its cards, but today it only guards stage entries. Measured on the owner's live plan (44 members, 40 gates, revision 2, active): zero gates carry `autoStart`, zero releases exist, and five gates are ready with five members already in progress against a limit of four. Stop, change the limit, and Start therefore moved nothing, and the Start receipt said "active" without saying what it did or why nothing happened. Every plan tool also returns the whole plan (31,662 bytes for this plan), even to change one number, and an active plan refuses every edit.

## What Changes

- **BREAKING**: remove the per-gate `autoStart` opt-in and the host-side automatic move of a card to a gate destination. The host never moves a card because of a plan.
- Start wakes cards: it activates the plan, sends one start message (plus each card's gate context, once) to every card that is free, and returns only the affected cards. The woken card decides and declares its own transition; the harness holds that transition until its gate and a free slot allow it.
- Start refuses an already active plan and refuses a plan with nothing to wake. Validation reports the same condition with a reason per card.
- Start takes the parallelism limit and the start message; both are frozen with the activation. The limit holds the exit from the initial stage in a first-in-first-out queue; the host wakes only as many initial-stage cards as there are free slots.
- Stop optionally delivers a message to in-flight cards (`halt_in_flight`); it never interrupts a running turn. It returns only the affected cards.
- Add a card-side tool for a member to declare its own work finished: it is no longer woken, no longer holds a slot, and only the planner can reopen it.
- `create_coordination_plan` creates an empty, inert plan. `patch_coordination_plan` edits gates only and may edit the not-yet-started part of an active plan without Stop and Start. Writes return small receipts; `get_coordination_plan` stays the one full read, with card and date filters.
- Plans already active before this change keep guarding until their next explicit Start.

## Capabilities

### New Capabilities

### Modified Capabilities
- `coordination-plans`: replace opt-in automatic start with wake-on-Start, wake eligibility, once-only gate context, the parallelism hold queue, Stop with halt, finished members, restricted live edits of an active plan, and legacy-plan behavior.
- `product-tools`: new plan tool contracts (empty create, gate-only patch, Start and Stop receipts, filtered get) and the card-side finish tool.

## Impact

- Code: `src/domain/coordination-plan.ts`, `src/domain/coordination-types.ts`, `src/domain/coordination-view.ts`, `src/shared/coordination.ts`, `src/domain/schema-parts.ts`, `src/host/coordination.ts`, `src/host/tools/coordination-plans.ts`, `src/host/tools/names.ts`, `src/host/tools/index.ts`, `src/host/app.ts` (replace the auto-start pass with the wake and slot passes), `src/client/coordination/*` (state labels only).
- Persisted Hub state gains optional fields (activation, start message, wake records, finished members, gate update time); an existing document stays readable and a stored `autoStart` is tolerated and dropped on the next write.
- Docs and role guidance: `docs/user/coordination.md`, `docs/user/agent-tools.md`, `docs/user/presets.md`, `docs/development/presets.md`, `presets/skills/kanban-project-planning/SKILL.md`, `presets/skills/kanban-workflow-design/references/coordination.md`.
- Out of scope: card event subscriptions (a planner subscribing the Manager to card events) become a separate change; the wake records here are their future event source.
