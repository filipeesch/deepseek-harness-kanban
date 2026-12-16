# Proposal

## Why

The previous change made the Coordination Plan a deterministic dispatcher, but the planner still cannot predict what it will do. Four gaps remain, each reproduced on `main` 6699fdd with its own scenario:

- **Validate and Start disagree.** `validate_coordination_plan` runs the context check, the eligibility report, and the wake preview only when the plan is not active. A member added to an active plan with no gate context reads `ok: true` and carries no `members` report. After Stop, the same plan reports two `missing-context` findings and Start is refused with them.
- **A blocked member keeps a slot and deadlocks the plan.** With a limit of 1, a member that sits in a stage whose own gate waits for a milestone of another card occupies the only slot, and the member that would prove the milestone stays `no-slot`. Validate reports `ok: true`, Start accepts, and nothing ever moves. A held entry is not affected (it never occupies); this is a member placed in a gated stage without a held entry.
- **Stop halts members that hold no slot.** `halt_in_flight` also messages members whose entry is held, although occupancy does not count them.
- **The planner cannot see why a plan is slow or why a card waits.** A sequential chain of cards passes validation with no remark, and the summary of `get_coordination_plan` states each member's state but not whether it can be woken now or which milestone is missing.

## What Changes

- **One Start rule set.** A single function produces the findings that block Start (structure, unreachable milestones, missing context, no wakeable member) and the wake report. Validate calls it in every plan state; Start calls it for its refusal. On an active plan Validate evaluates the restart a Stop would allow, with the frozen limit and the members already woken. Validate never answers `ok: true` where the next Start would refuse.
- **Slots follow work.** A member whose current stage is guarded by a plan gate with an unproven milestone does not occupy a slot. When its milestones are proven it returns through the existing resumed-member hold and is admitted before members that never started, ordered by when it started first. A card resumed after a pause still goes to the end of the queue. Unknown native facts still never free a slot, and lowering the limit still changes admission only. Stop with `halt_in_flight` messages only members that occupy a slot.
- **Parallelism suggestions.** Validate returns `suggestions` beside `findings`: critical path in cards, width under the host slot rule, and up to three candidate links, each phrased as a question with the gate to change. A suggestion never blocks, never changes `ok`, and appears only for a plan of at least four members whose width is below the smaller of the limit and half the members.
- **Ready and blocked in the summary.** Each member line of `get_coordination_plan` states whether the member can be woken now and, when it cannot, the first missing milestone (card and stage) plus how many more are missing, inside the current summary budget.
- **Text.** Tool descriptions, the planner skill and its reference, `docs/user/coordination.md`, and `docs/user/agent-tools.md` state the rules in en-US imperatives without stage names.
- **Budget.** The responsiveness lane measures the critical-path computation on a 100-member plan with no Hub copy and under 50 ms of synchronous work.
- Version bump; one optional marker field (`heldEntry.cause`) so a milestone return can be told from a pause return; every stored Hub loads unchanged; no UI change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `coordination-plans`: Start-rule parity of validation in every state; slot occupancy for a member blocked by its own stage gate; slot queue priority for a member returning from such a block; Stop halts only occupying members; parallelism suggestions in validation.
- `product-tools`: validation result carries `suggestions` and the wake report in every state; summary member lines carry readiness and the first missing milestone.
- `host-responsiveness`: the large-plan lane covers the critical-path computation.

## Impact

- **Domain**: `src/domain/coordination-plan.ts` (shared Start findings, occupancy, queue key, halt selection), a new pure module for the parallelism analysis, `coordination-types.ts` (suggestion and member-readiness shapes), `coordination-view.ts` (member readiness).
- **Host**: `src/host/coordination.ts`, `src/host/tools/coordination-plans.ts` (validate result, summary lines, descriptions), `src/host/app.ts` (the held-entry pass writes the return marker for a member whose block cleared).
- **Docs and skill**: `docs/user/coordination.md`, `docs/user/agent-tools.md`, `presets/skills/kanban-project-planning/SKILL.md` and `references/coordination-plan.md`.
- **Tests**: domain (parity table over active and stopped plans; occupancy and queue across sequential, wide, ring, and mixed shapes; suggestion thresholds), host (tool results, halt receipt, restart-return flow, summary size), and the responsiveness lane.
- **Compatibility**: stored data loads unchanged. A downgrade is no worse than after the previous change, which already writes `plan.woken` and `heldEntry`.
- **Out of scope**: interrupting a running turn, changing the limit or message of an active plan, a persisted dependency model, any client or UI change, and deciding for the planner that a dependency is not real.
