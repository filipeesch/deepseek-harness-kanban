# Design

## Context

See proposal.md for the motivation. Facts read from the code at `main` 7a2ae450:

- A declared, automatic, manual, decision, or scripted entry goes through `evaluateCoordinationEntry`. On a hold the request stays in `task.pendingTransition.coordination` (or `task.scripted.hold`) and the card **stays in the source stage**; `placeTask` runs only after the gate releases (`drainPending` in `src/host/app.ts`).
- `recordCoordinationEntry` writes the entry fact (`hub.coordination.entries`) inside `placeTask`. `reachedCoordinationStage` reads those facts and, as a fallback, the card's current stage. That is the milestone.
- The planned first execution (`task.deferredFirstStart`, `deferredReleasePass`) already places a card and withholds its first execution until a plan releases it. It is the only existing "placed but held" mechanism and is limited to creation.
- Slot occupancy is `memberInProgress`: current stage is not the initial stage and has an onward route, or a pending transition toward such a stage. Pause, hold, and pending user work are not considered. The initial stage is special-cased in `wakeAnalysis`, `slotHoldForPlan`, `coordinationReservedSet`, and the wake paragraph rule.
- `planReadResult` spreads `members` twice; the second (wake eligibility objects) overwrites the plan's id list. `get_coordination_plan` without a filter returns every gate, paragraph, and release.
- AGENTS.md: no synchronous I/O or long synchronous work on the Host main thread; each synchronous unit stays under 50 ms and is recorded with the host work metrics.

## Goals / Non-Goals

**Goals**
- One entry model for every stage: the card moves, the instruction and context wait for their turn.
- Occupancy that reflects who is actually working, so lowering the limit takes effect without Stop/Start.
- Start fails early when a card would be woken without its instruction.

**Non-Goals**
- A host-composed wake preamble, a wake re-send tool, editing the limit or message of an active plan, or interrupting a running turn.
- Migrating a request retained before the upgrade; it keeps the old behavior until it releases.
- Any change to what a gate can authorize (no routes, decisions, approvals, script input).

## Decisions

### D1. A held entry is a placed entry with a withheld delivery

Generalize `deferredFirstStart` into a task-level `heldEntry` marker: `{ entryId, columnId, stageIdentity, planId, gateId?, reason, missing, at }`, optional in the schema. The drain keeps its admission guards, but where it now stores `pendingTransition.coordination` and returns `held`, it places the card (`placeTask`), writes `heldEntry`, and skips `admitStageInstruction`, the held-message release (`onStagePlaced`), and the scripted run for that entry. A release pass (the generalized `deferredReleasePass`) re-evaluates each `heldEntry` on every Hub change, commits the release (`commitCoordinationRelease`) inside one transaction, clears the marker, and then runs the instruction admission and `onStagePlaced` with the frozen paragraph, exactly as the drain does today after a release. `deferredFirstStart` becomes one producer of the same marker; its stored shape stays readable.

Alternatives: (a) keep retaining at the source and only change what counts as a slot — rejected, it keeps two behaviors for the same transition and cannot satisfy the owner's rule that the card sits in its destination; (b) a new queue entity separate from the task — rejected, it duplicates the durable request and the restart reconciliation that the marker already gets from Hub state.

### D1a. The slot limit applies to the entry into any stage

Found while implementing group 3: `evaluateCoordinationEntry` applies the slot hold only when the card leaves its board's initial stage (`fromInitial`), and a later-stage move is never held by the limit. The approved scope makes the rule uniform, so the limit now applies to the entry into any stage that has an onward route, and `fromInitial` is removed from that function. A held entry never occupies a slot (D3), so a card held by a gate or the queue frees its slot at once and re-enters the queue by the time its last milestone was proven. The initial-stage baseline in D3 still exists only to tell a card the plan never touched from a started one.

### D1b. Held entry marker, resume hold, and queue key

The marker carries what a release delivers: `mode: 'run'` sends the destination instruction under the identity the transition admitted, `mode: 'move'` only releases the stage's messages (a manual move never sends, as today), and `mode: 'resume'` delivers no instruction. The drain places the card and writes the marker where it used to keep the request at the source; a request retained before the upgrade still carries `pendingTransition.coordination` and keeps its old branch. No admission path pre-writes a hold any more, so that field identifies only legacy requests.

Pausing a card sends nothing to the agent and resuming only clears the hold, so a resumed card is idle. When `task.resume` returns a plan member to a plan that is already at or over its limit, the host records a `resume` marker on its current entry. The card then does not occupy a slot, shows "Waiting for a free slot", and when its turn comes the host clears the marker and sends one short message (the activation message, "you may continue") under its own delivery identity. A running turn is never interrupted, because a paused card has none.

The queue key is the later of the moment the gate's last milestone was proven and the moment the card started waiting (`since`). A card held on milestones started waiting before they were proven, so it keeps the earlier-proven-first order; a card whose milestones were proven long ago but which asks to enter, or is resumed, now goes behind everyone already waiting.

### D4a. Restarting a plan whose members were all woken

Found while implementing group 4. With the once-per-plan rule, a Start after Stop finds every member already woken, so "no member can be woken" would refuse the very restart the owner chose for changing the limit (Stop + Start, without re-waking anybody). Start therefore refuses only when nobody was ever woken and nobody can be now: a plan with at least one already-woken member restarts, activates the new limit and message, and wakes only members that were never woken or were reopened. The refusal stays for a plan that has nobody to wake at all.

### D2. Milestones are proven at release

`recordCoordinationEntry` moves from placement to release for a card that has a governing gate or slot hold; an ungated entry still records at placement (nothing held it). `reachedCoordinationStage` drops the "current stage" fallback when the card's current entry is held. Gates of dependents therefore open only when the work of the earlier card was actually released. Existing entry facts stay valid. A held entry released later records one fact at release with the original entry identity, so no duplicate fact appears on repeat.

### D3. One occupancy function

`coordinationOccupied(hub, plan)` returns the members counting a slot. A member counts when it is not finished, not paused or held (`autoMode.hold/pause`), not waiting for the person (the `nativeBusy` predicate), has no `heldEntry`, is not waiting in the slot queue, sits in a stage with an onward route, and is "started": its current entry was released by the plan, or it was woken for the current entry, or it entered outside its board's initial stage. `initialColumnId` is used only as that baseline for cards the plan never touched, never by name and never in a wake, hold, or context rule. `coordinationInProgress` and `coordinationReservedSet` are rewritten on top of it, so Start, validation, the wake pass, the slot hold, and the drawers read one number. Lowering the limit needs no special code: the free-slot arithmetic already yields zero and nothing is released or woken until occupancy drops. A resumed member reappears in the occupancy computation; if that exceeds the limit it is held by D1 with reason `waiting-for-slot` and takes the last queue position (the queue key becomes the moment it was re-held).

Pause and resume are observed from Hub state (`autoMode`) and from the native pending-work predicate the pass already reads; no polling is added. The pass runs on every Hub change.

Alternative: keep counting every non-initial card and add a "release slot" command — rejected, it relies on the planner to notice stale slots, which is the failure that stalled the plan.

### D4. Wake and context

The wake body is the Start message plus the gate context of the card's **current stage** when a gate exists for it. `wakeAnalysis` no longer branches on the initial stage: a free member is a member that is not finished, busy, paused, relocating, waiting for the person, in a scripted or terminal stage, behind an unproven gate for its next stage, and has a slot. A member holding a released entry is always free; a member with no released entry needs a slot. The ledger `plan.delivered` and the wake records already prevent a repeat; the new rule adds "a member with a wake record in any past activation of this plan is not woken again unless reopened", and Stop followed by Start only wakes members with no record.

### D5. Context limits and the Start refusal

`COORDINATION_LIMITS.paragraphLength` becomes 300 for writes and `messageLength` becomes 300; the read path keeps accepting longer stored text (schema `max` stays at 4000/2000 for reading, a separate write limit is added) so no document stops loading. `gatesPerPlan` rises to 400 and `membersPerPlan` stays 100. Validation gains finding `missing-context` per member and stage: for each non-finished member, the current stage when it is an agent stage with an instruction, plus every stage reachable through `reachableStageIdentities` that is an agent stage; scripted stages and stages with no instruction are exempt. A member with no routes beyond a terminal stage needs nothing. `startCoordinationPlan` refuses with the finding list; `validate_coordination_plan` reports the same list.

### D6. Summary read

`planReadResult` returns `{ header, activation, counts, members: string[], memberLines: [...], wakeReport }` by default; each member line carries stage, wake state (`woken`, `stalled since <time>`, `waiting-for-slot`, `held`, `finished`), and open gate ids. `include: "full"` or a filter returns gates as today. The `members` key is always the id list; the eligibility report is `wakeReport`. The stalled time is derived from the wake time and the card's `stageEntry.enteredAt`; no timer is added.

### D7. Tool and skill text

`start_coordination_plan`, `patch_coordination_plan`, `get_coordination_plan`, and `validate_coordination_plan` descriptions say, imperatively: the Start message is a short general line; the per-card action goes in the gate context for the stage the card will be woken in; every reachable agent stage needs one; a gate with no milestones is a release. The `kanban-project-planning` skill, `docs/user/coordination.md`, `docs/user/agent-tools.md`, and `docs/development/presets.md` get the same text. `docs` and the skill never name a stage by its default name.

## Risks / Trade-offs

- **Milestone meaning changes** (D2). A plan authored for "card arrived" now waits for "released". → The common case is unaffected (an ungated entry records at placement); validation reports a gate whose only provider is a stage the provider can reach only through a held entry; release notes call it out.
- **Parked cards in destination columns.** A card can sit in a later column doing nothing visible. → The workflow marker and both drawers state "Waiting for milestone" or "Waiting for a free slot" in the destination, with the reason, and the card never counts a slot.
- **Occupancy depends on pause and pending-work facts.** → Read from Hub state and the existing native predicate; unknown state counts as occupying, never as free, so the limit can only be exceeded by a failed read, not by a guess.
- **Long synchronous pass.** The pass runs on every change over up to 100 members. → Keep it a single linear walk with one pass over `hub.tasks` indexed by id, record its duration with the host work metrics, and extend the 45-member budget scenario to a 100-member plan with 20 held entries.
- **Stored data.** The new marker and fields are optional; a paragraph above 300 characters still loads. An older build's strict schema rejects `heldEntry` and `plan.woken`, and `plan.woken` exists on every plan that was ever started, so a downgrade cannot be prepared by releasing held entries. It needs the pre-upgrade snapshot; `docs/operations/recovery.md` says so.

## Migration Plan

No data migration step. On upgrade, a request retained at its source stage keeps the old behavior until it releases (the drain keeps the old branch for a `pendingTransition.coordination` that already exists); only new holds use the marker. An active plan keeps its frozen rules; the next Start applies the new limits and refusal.

## Open Questions

None that change the specs or the task breakdown. The exact marker field names and the `include` argument spelling may change in review without changing behavior.
