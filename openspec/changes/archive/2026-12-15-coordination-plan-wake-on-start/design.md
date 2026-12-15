# Design

## Context

Measured on the live plan `6191a393` (revision 2, active, 44 members, 40 gates): 0 gates with `autoStart`, 0 releases, 5 ready gates, 5 members in progress against a limit of 4, a 31,662-byte whole-plan result from every write. The host today moves a card itself only for an opted-in gate (`autoStartPass` in `src/host/app.ts`); otherwise a plan only guards entries (`evaluateCoordinationEntry`). Board `Local Execution`: backlog (initial) → explore → propose → apply → review → archive → merge → done / merge_wait (scripted). 30 member cards have gates (10 have two), 14 have none, 31 are in backlog without a conversation.

The owner's model: the plan is the deterministic wake mechanism. The card, not the host, performs its transition.

## Goals / Non-Goals

**Goals**
- Start wakes every free card with the start message plus once-only gate context, and reports exactly who.
- Limit and queue are enforced by the harness at the exit from the initial stage.
- Small receipts; one filterable full read.
- Live edit of the not-yet-started part; a card-side "finished" signal.

**Non-Goals**
- The host never moves a card because of a plan; no interrupt of a running turn.
- Card event subscriptions (planner subscribes the Manager) — separate change. Wake records are its future source.
- No new screens; drawer state labels only.

## Decisions

1. **Wake is a message, not a move.** Start commits, in one Hub transaction, the activation (id, time, start message, `maxParallel`) and one wake record per woken member (`taskId`, `at`, `gateIdsDelivered`, `stageAtWake`). After the commit the host delivers each message through the existing inter-card delivery path (`InterCardMessaging` prepare + `TaskMessageDeliveryPort`) with identity `coordination-wake:<planId>:<activationId>:<taskId>`, so a replay never sends twice. Preparation creates the conversation and worktree for a backlog member exactly as a card message does. The sender is the plan's planning card. A failed delivery leaves the wake record marked unconfirmed and is retried by the same reconciliation that retries deferred releases; it is never reported as delivered.
2. **Eligibility is one pure function.** `wakeAnalysis(hub, plan, nativeBusy)` returns, per member, `wake` or a reason (`finished`, `terminal`, `scripted`, `busy`, `paused`, `pending-user`, `relocating`, `gate-pending`, `no-slot`, `no-route`). Start, `validate_coordination_plan`, and the later wake pass all call it, so they cannot disagree. Rules as in the spec; an initial-stage member is "gate-pending" when any gate of that card toward a stage reachable by one configured route from its stage has an unproven milestone. A member in progress is never gate-pending. `nativeBusy` reuses the running-turn and pending-user-work facts already read by the former auto-start pass; a running turn is not a reason to skip (the message lands at the next step), a pending question or approval is.
3. **Slots.** `inProgress` keeps the existing definition (non-initial, non-terminal, or pending transition toward one) minus finished members. A member woken in this activation and still in its initial stage reserves a slot. `wakeCap = max(0, maxParallel - inProgress - reserved)`. Waiting members are ordered by when their last milestone was proven, then member order (the ordering of the removed queue, reused).
4. **Slot hold.** `evaluateCoordinationEntry` adds a hold reason `waiting-for-slot` for an entry from the initial stage while no slot is free. It reuses the retained-request mechanism and the neutral hold marker with its own reason text. A reconciliation pass on every Hub change releases held exits and wakes waiting members in queue order while `wakeCap > 0`; each wake is once per activation (the wake record is the idempotency key). The pass replaces `autoStartPass`/`runAutoStartPlan`; `admitEntryTransition` loses its `autoStart` branch.
5. **Once-only context.** A gate's paragraph is included in a wake when the gate guards a stage reachable by one configured route from the member's initial stage and it is satisfied at wake time; the wake record stores the gate ids. The entry release for that gate commits as today (entry proof, frozen revision) but its delivery text omits the paragraph and records `paragraphDelivered: 'wake'`. In every other case the entry delivers the paragraph as today. A wake of an in-progress member carries no gate paragraph (its gates deliver on entry). A member without a gate receives only the start message.
6. **Start preconditions.** Refuse when the plan is active, when validation has blocking findings, or when `wakeAnalysis` yields no `wake`. Validation adds code `no-wakeable-member` carrying per-member reasons. The start message is required, 1 to 2000 characters. `max_parallel` is an integer 1 to 20, default 6.
7. **Stop.** `halt_in_flight` sends the stop message to members that are in progress and not finished, with identity `coordination-halt:<planId>:<stopId>:<taskId>`, and returns them. A running turn is never interrupted. A stopped plan still enforces its last active gates.
8. **Finished members.** `plan.finished: Record<taskId, at>`. The tool resolves the caller's task, finds its plan (one plan per member by the existing PLAN_CONFLICT rules for gates; if a card is a member of several plans, all record it). `reopen_members` in patch deletes the entry. Finished members are excluded by `wakeAnalysis`, `inProgress`, and halt.
9. **Live edit of an active plan.** Allowed operations: add or edit or remove a gate that has no release and whose card has no pending transition toward the gate's destination; add a member; remove a member that is not in progress and not woken in this activation; reopen. Each accepted patch writes revision + 1 to `plan.gates`/`members` and refreshes `lastActive.revision/gates/members` in the same transaction, keeping `activation` and wake records. A gate gains `updatedAt` for the changed-since filter. Members stay patchable by id because a member with no gate is wakeable; the owner's "gates only" applies to limit and message leaving the patch.
10. **Legacy plans.** The frozen `lastActive` gains an optional `activation`. Absent means legacy: it keeps guarding, `wakeAnalysis` is not run for it, and a stored `autoStart` or plan `maxInProgress` is read and dropped on the next write. The zod schema keeps these keys optional so an existing document loads.
11. **Receipts and reads.** `planResult` is replaced by per-tool receipts. `get_coordination_plan` accepts `task_id` and `updated_since` (ISO time; matches gate `updatedAt` and wake time) and returns only matching gates plus plan header, activation, and wake summary; with no filter it returns the whole plan. The `list` view loses `slots`'s auto-start meaning and reports woken, waiting, finished, held, and issue counts.
12. **Preset surface.** The finish tool is added to `PRODUCT_TOOL_NAMES` and to the card-working roles by default (the operator and architect declare no mask); the planner and manager allowlists are untouched. Plan tools stay planner-gated. `docs/development/presets.md` and the planning skill drop the `auto_start`/`max_in_progress` authoring text and describe Start's message and limit.

## Risks / Trade-offs

- **A card may ignore the wake.** The harness cannot force a transition. Mitigation: wake record plus "woken and not yet moved" state in the drawer and in `get`, so the planner sees and reinforces with `send_task_message`.
- **Waking creates conversations and worktrees.** Mitigation: wake only up to free slots; the slot hold is the safety net for a card that leaves the initial stage on its own.
- **Live edit races a transition.** Mitigation: the edit runs in the Hub transaction and re-checks "no release, no pending transition" there; a conflict refuses the whole patch.
- **Breaking removal of `autoStart`.** Mitigation: tolerant read, legacy guard-only behavior until the next Start, spec REMOVED entries with migration.
- **Delivery to a stage-owner conversation.** An in-progress card in an agent stage must receive the message in the conversation that owns its stage; reuse `addressedConversationId`/stage owner resolution used by `send_task_message`.

## Migration Plan

No data migration step. Documents load with optional new fields; the first write after upgrade drops `autoStart` and the plan `maxInProgress`. Rollback: the previous build ignores unknown optional keys only if its strict schema allows; the new fields are kept optional and the old build's strict schema would reject them, so release notes state that a downgrade requires the plan to be recreated. 

## Open Questions

None blocking. Names: `max_parallel`, `halt_in_flight`, `mark_coordination_work_done`, `reopen_members`, `updated_since` are the working names and may change in review without changing behavior.
