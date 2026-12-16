# Proposal

## Why

The Coordination Plan is meant to be the deterministic replacement of a human dispatcher: the planner pre-cooks, per card, what the card must do when its turn comes, and the harness delivers it and controls the flow. Running a 44-card plan showed that it is not there yet:

- A card woken from its initial stage received only the generic Start message, read "wait for the Manager", and stayed idle, because the per-card instruction lives only in gates of later stages and the initial stage is a special case in the wake, slot, and context rules.
- A declared transition that must wait is retained at the **source** stage, so a card in the initial stage and a card in a later stage behave differently, and the destination instruction and context are not tied to "its turn".
- Lowering the parallelism from 10 to 7 and then to 4 left up to 9 slots occupied for a limit of 4: paused cards and cards waiting for the person kept counting, the plan woke nobody, and only a manual Stop/Start plus removing a card unblocked it.
- Start accepts a card with no context at all, accepts a long Start message that carries card-specific rules, and the plan read has an ambiguous `members` field and a heavy default payload.

## What Changes

- **Held entry (uniform for every stage).** An authorized transition places the card in its destination at once. The destination instruction, the held messages of that stage, and the plan context stay held until every milestone of the gate is proven and a slot is free; then they are delivered once. No rule names or special-cases the initial stage; `initialColumnId` stays only a structural fact of the workflow. **BREAKING**: a milestone is proven when its entry is **released**, not when the card reaches the column.
- **Slots.** A member occupies a slot only while it has a released, non-terminal entry (a wake or a released stage entry) and is not paused, held, waiting for the person, finished, or held by a gate or slot. Lowering the limit changes admission only; nobody is interrupted. A member that stops occupying and is resumed with no free slot goes to the end of the queue.
- **Context per card and stage.** Every gate context is at most 300 characters. Start is refused when a member lacks a gate context for its current stage or for any agent stage it can reach, naming each missing card and stage. The Start message is at most 300 characters and is general ("start your work"); the per-card action lives in the gate context.
- **Wake.** Start wakes a free member with the short Start message plus the context of its current stage, once. A later Start does not re-wake a member already woken; reopening a member does.
- **Tool contract.** `get_coordination_plan` returns a summary by default (header, activation, counts, one line per member) and the gates only with a filter or `include: full`; the duplicated `members` key is fixed; the read reports how long a woken member has not moved. Tool descriptions and the planner skill state the rules above in imperative terms. `gatesPerPlan` rises so one gate per member and reachable stage fits.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `coordination-plans`: held entry replaces the retained request at the source stage; milestone proof moves to release; slot occupancy and queue; required per-stage context; Start message and context limits; wake once across activations; workflow and drawer indications for a held entry.
- `product-tools`: plan tool surface (summary read, Start refusal and receipt, limits, held-entry gate receipt on declaration).

## Impact

- **Domain**: `src/domain/coordination-plan.ts` (occupancy, queue, wake analysis, validation, entry evaluation), `coordination-types.ts`, `coordination-view.ts`, `schema-parts.ts`, `hub-operations.ts` (placement and entry facts), `src/shared/coordination.ts` (limits, hold reasons).
- **Host**: `src/host/app.ts` (drain, release pass, wake delivery, resume), `advance-admission.ts`, `exceptional-admission.ts`, `scripted-routing.ts`, `stage-instruction.ts`, `coordination.ts`, `tools/coordination-plans.ts`, `tools/transitions.ts`.
- **Client**: workflow marker and drawers show a held card in its destination column.
- **Docs and skills**: `docs/user/coordination.md`, `docs/user/agent-tools.md`, `docs/development/presets.md`, `presets/skills/kanban-project-planning/SKILL.md`.
- **Compatibility**: stored plans load as before; paragraphs above 300 characters stay readable and deliverable but cannot be written again; a retained request admitted before the upgrade keeps the old retained behavior until it releases. Forward compatibility holds because every new field is optional, so older stored data loads unchanged. A downgrade does not: a build older than this release rejects a Hub that holds `plan.woken` (written by every Start) or a task `heldEntry`, so going back needs the pre-upgrade snapshot, as the recovery guide states.
- **Out of scope**: a host-composed wake preamble, a wake re-send, editing the limit or message on an active plan, interrupting a turn, and migrating requests retained before the upgrade.
