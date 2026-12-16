# Design

## Context

See proposal.md for the motivation. Facts read from the code at `main` 6699fdd and reproduced with isolated scenarios:

- `validateCoordinationPlan` computes structural and reachability findings for every state, but runs `wakeAnalysis`, the no-wakeable-member finding, and `missingContextFindings` only in its `plan.state !== 'active'` branch. `startCoordinationPlan` refuses an active plan before it validates, so the Start that matters for an active plan is the one after Stop.
- Slot occupancy is `memberOccupiesSlot`: not idle (finished, paused, held, waiting for the person, `heldEntry`, retained request) and `memberInProgress` (a non-initial stage with an onward route, or a pending transition toward one). It never reads the gate of the member's own stage. A gate normally holds the entry into its stage, so a member rarely sits in a gated stage; it does when the gate was added after the member arrived, or when the plan was authored around members that were already working.
- Reproduced deadlock: limit 1, member C in `work`, gate of `work` waiting for a milestone of B, B in the first stage. C occupies the slot, B is `no-slot`, validate returns `ok: true`, Start wakes only C, nothing ever advances.
- `stopCoordinationPlan` picks halt targets with `memberInProgress`, not with the occupancy rule, so a member whose entry is held also receives the halt message.
- The queue key is the later of the last proven milestone and `heldEntry.since`, then member order. `wakeAnalysis` and `slotHoldForPlan` each build and sort the contenders; both must give the same head.
- The summary line of `get_coordination_plan` has no readiness and no missing milestone; 44 members read about 7 KB against an 8 KB test.
- AGENTS.md: 50 ms of synchronous work on the Host main thread, no Hub copy on hot read paths, a version bump for a change that alters the installed artifact.

## Goals / Non-Goals

**Goals**
- Validation and Start share one rule set, so validation never says valid where Start would refuse.
- Occupancy reflects work again for the one case still wrong, without making the queue less deterministic and without a deadlock.
- The planner learns, from validation, that a plan is probably more sequential than needed, and learns which cards wait and why, without a second call per card.

**Non-Goals**
- Interrupting a running turn, editing the limit of an active plan, a persisted dependency model, any UI change, and deciding for the planner that a dependency is not real.

## Decisions

### D1. One Start rule set, evaluated in every state

Extract `startFindings(hub, plan, options)` from the non-active branch: structural findings, reachability findings, the no-wakeable-member finding, `missing-context`, and the wake report. `validateCoordinationPlan` returns it for every state; `startCoordinationPlan` calls it for its refusal and then uses the same `wakeAnalysis` result for the wakes, so the two cannot diverge. The analysis is always run fresh, as a Start after Stop would run it: the state of an active plan changes nothing in it (the gates of an active plan equal its frozen gates because patches keep both in step).

The limit is part of the answer, so it is an input: `validate_coordination_plan` gains an optional `max_parallel`. Without it the host assumes the frozen limit for an active plan and the Start default otherwise, and the result always states the limit it used (`assumedMaxParallel`). The same rule applies to the validation that the summary read carries, so its wake report describes the plan as it runs.

The result for an active plan therefore answers "what would the next Start do", the question the planner has before it patches and restarts. Alternatives: (a) return `ok: true` plus a list of what was not checked — rejected, it keeps the planner blind exactly where it needs sight and still invites a contradiction; (b) refuse validation of an active plan — rejected, the summary read depends on it and an active plan is the one a planner patches.

### D2. Slot occupancy: a member blocked by its own stage gate does not occupy

Decision recorded for the owner's point 2, as an extension of the occupancy decision of the previous change (D3 there).

A member whose current stage is guarded by a gate of the plan, with a milestone not yet proven, is **blocked** and does not occupy a slot. The rule is evaluated by the one occupancy function, so Start, validation, the wake pass, the slot hold, and the drawers read it together. It is deliberately narrow:

- A member that is working in a stage and merely cannot *leave* it yet (the gate guards a later stage) keeps its slot. It is working, and freeing the slot would let more cards run than the limit allows.
- An unknown native fact never frees a slot; the blocked rule adds a reason to free one, it does not weaken that.
- Lowering the limit still changes admission only.

Coming back is the part that must not exceed the limit. A blocked member may be in the middle of a turn that the host cannot interrupt, so when its milestone is proven it cannot simply start occupying again. The host reuses the marker the previous change added for a resumed card: the held-entry pass writes `heldEntry` with `mode: 'resume'` on a blocked member of an active plan, so the card shows "waiting for a milestone" and is released, once, through the same evaluation as every held entry, when its milestones are proven and a slot is free. Release delivers the existing short "you may continue" message and never a new instruction. Nothing new is invented for the return path.

**Queue priority (owner decision).** A member returning because its blocking milestone was proven goes *before* members that never started; a card resumed after a pause still goes to the end, as delivered. The comparator is one function used by `wakeAnalysis` and `slotHoldForPlan`:

1. Returning members first (they started earlier), ordered by when they started — the first wake of the member in this plan, or the entry into the current stage when it was never woken — then by member order, then by identifier.
2. Everyone else by the existing key (the later of the last milestone proof and when the card started waiting), then member order, then identifier.

The comparator is total and reads only stored facts, so two evaluations of the same state name the same head. Starvation is bounded: the first group holds at most the number of blocked members of the plan.

One optional field is needed: the marker cannot say today whether a resume marker is a pause return or a milestone return, and deriving it from the stage gate would misread a card resumed after a pause in a gated stage. `heldEntry.cause` is optional, `'milestone'` when the pass wrote the marker and absent otherwise, so every stored Hub loads unchanged. This is the one persisted addition and it is justified by the owner's priority rule.

Why not release a slot for any member whose exits are all blocked? It frees the slot of a card that is working, lets the plan run more cards than its limit, and needs a rule for returning mid-turn. Why not only detect the deadlock in validation? It leaves the occupancy wrong in the running plan and relies on the planner noticing; the host can fix it with a rule it already has.

**Stop.** Halt targets become the members for which `memberOccupiesSlot` holds, with the same native predicate as Start: the host reads pending user work for the members when Stop carries a halt message and passes it in, so a member waiting for the person is not halted and an unreadable fact still counts as occupying.

**Review corrections.** The queue reads one predicate, `slotHeldWaiting`, for "waits for a slot": a member the plan marked for a milestone block counts as waiting for a slot as soon as its milestones are proven, without waiting for the marker's stored hold to be rewritten, so the wake pass and the slot hold name the same head whatever the order of the cards. A card the person resumes after a pause loses the milestone cause and its start-time claim, because a pause return is an ordinary resume and goes to the end. A draft or stopped plan reads its authored gates for occupancy, the way the Start that activates it will; a running plan reads its frozen rules. A member whose entry is held or blocked is not halted; it receives nothing because it holds no slot.

### D3. Parallelism suggestions: a pure analysis over the start graph

A new pure module computes, from the plan and the Hub read in place, a graph with one node per member that is not finished and an edge from card A to card B when a gate of A on the stage A starts working in has a milestone entered by B. Only these start edges serialize the work: a gate on a later stage delays the card but lets it overlap. Waves are then simulated with the host rule: each wave admits up to the limit of members that are ready, in the shared queue order, and a member leaves the plan graph when it completes. The critical path is the number of waves with no limit; the width is the most members admitted in one wave with the limit. Both come from one linear pass over members and gates.

A suggestion is returned only for at least four members and a width below `min(limit, floor(members / 2))`. It carries `criticalPath`, `width`, `limit`, a question (never an assertion), and at most three candidate links chosen from the critical path, preferring the edge whose milestone stage lies deepest in the milestone card's own flow, because "wait for the other card to finish" is the usual disguised false dependency. Each link names the gate, the waiting card, the milestone card and stage, and the change that lets them overlap: move the milestone to an earlier stage or remove the gate. A cycle is skipped, because validation already reports it as an unreachable milestone. Suggestions never enter `findings`, never change `ok`, and are computed on a request of validation only (not for the plan list or the board view).

Alternatives: (a) simulate on a copy of the Hub — rejected, copies break the budget; (b) pure width without links — rejected, it points at the problem and leaves the planner with no move.

### D4. Ready and blocked in the summary

The summary builds each member line from the wake report that already travels with it. A line states `ready` (the member is wakeable now, or already woken), and for a blocked member the first missing milestone as `blockedBy: { card, stage }` plus `moreMissing` when others remain; a member that waits for a slot, the person, a pause, or a finished state carries the existing reason instead. The first milestone is chosen by gate order and prerequisite order, so it is stable. The summary has no new section and no paragraph.

The size budget stays at the current limit of the summary test (8 KB for 44 members). The new keys are short, an empty `openGates` list is dropped, and titles in lines are truncated to a fixed length. A test with 44 and with 100 blocked members guards the limit; if a plan does not fit even so, lines past a fixed cap are replaced by the counts, and the full read remains the way to see them. Raising the limit is not part of this change.

### D5. Text

Tool descriptions, the planner skill (`SKILL.md` and `references/coordination-plan.md`), `docs/user/coordination.md`, and `docs/user/agent-tools.md` get the same sentences in imperative en-US: validate before asking to start and read what Start would refuse, treat suggestions as questions to answer, and read the summary lines for ready and blocked. They never name a stage by its default name.

## Risks / Trade-offs

- **A blocked member may be mid-turn.** It stays unmoved and uninterrupted, and when it returns it may wait for a slot while its turn runs. → The marker and message already exist for the resumed card; the spec says no running turn is interrupted.
- **Start edges versus real dependencies.** The analysis cannot know which gates are real. → It asks, lists at most three links, never blocks, and is silent for small or wide plans.
- **Synchronous cost.** Validation now computes the wake report for every state and the wave simulation. → One pass over members and gates indexed by identifier, no Hub copy, measured in the 100-member lane at the 50 ms budget with the existing metrics.
- **The queue now has two groups.** → One comparator, total order, shared by the wake pass and the slot hold, covered by a determinism test over shuffled member order.
- **A restart-oriented default limit.** Validation assumes a limit that Start may not be given. → The result states the limit it used; callers that pass the limit to Start pass it to validation.

## Migration Plan

No data migration. Stored Hubs load unchanged; `heldEntry.cause` is optional and written only by the new pass. An older build rejects a Hub that holds the marker, which a Hub started under the previous change already does with `plan.woken`. Rollback is the previous release plus the pre-upgrade snapshot, as the recovery guide states.

## Open Questions

None that change the specs or the task breakdown. The key names of the suggestion and the summary line may change in review without changing behavior.
