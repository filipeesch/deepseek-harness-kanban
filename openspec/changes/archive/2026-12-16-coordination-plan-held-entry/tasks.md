# Tasks

## 1. Limits, schema, and context validation

- [x] 1.1 Add the 300-character write limits for gate context and Start message, raise `gatesPerPlan` to 400, keep the read schema tolerant of stored longer text, and add the optional held-entry marker to the task schema; verify with `tests/domain/coordination-plan.test.ts` (oversized write refused, stored 4000-character paragraph still loads, 300 accepted)
- [x] 1.2 Add the `missing-context` validation finding (current agent stage plus every reachable agent stage per non-finished member; script and no-instruction stages exempt) and refuse Start with the member and stage list; verify with domain tests for refusal, exemption, and a finished member
- [x] 1.3 Update `validate_coordination_plan` and `start_coordination_plan` tool text and arguments for the 300-character message and the refusal; verify with `tests/host/coordination-plan-tools.test.ts` (receipt under 2 KB, refusal lists members)

## 2. One occupancy function and slot queue

- [x] 2.1 Implement `coordinationOccupied` (finished, paused, held, waiting for the person, held entry, and queue waiters do not count; unknown state counts) and rebuild `coordinationInProgress`, `coordinationReservedSet`, `coordinationPlanSlots`, and the slot hold on it; verify with `tests/domain/coordination-wake.test.ts` for pause, answer-pending, held, terminal, and the 9-occupied-for-limit-4 regression
- [x] 2.2 Make a resumed member that exceeds the limit join the queue end (queue key = the moment it was re-held), and make lowering the limit affect admission only; verify with a domain test that nothing is interrupted or moved and the earliest-proven member is admitted first
- [x] 2.3 Remove every use of the initial stage by position from wake, slot, and paragraph rules, keeping `initialColumnId` only as the baseline for cards the plan never touched; verify with a domain test using a board whose first stage has a non-default name and with `grep` showing no stage name literal in `src/domain/coordination*.ts`
- [x] 2.4 Document slot occupancy and the queue in `docs/user/coordination.md`; verify with `pnpm run check` documentation gate

## 3. Held entry in the destination

- [x] 3.1 Place the card and write the held-entry marker where `drainPending` and `admitEntryTransition` retain a request today; withhold the instruction, held messages, plan context, and script run for that entry; verify with `tests/host/coordination-gates.test.ts` (zero destination sends while held, card in destination column, two independent gates)
- [x] 3.2 Apply the same path to `advance-admission.ts`, `exceptional-admission.ts`, and `scripted-routing.ts`; verify that a declared, automatic, manual, decision, and scripted entry each hold and release through the one path
- [x] 3.3 Generalize `deferredReleasePass` to release held entries in one transaction (commit release, clear marker, then admit the instruction and held messages once with the frozen paragraph), reusing the idempotent identity after a restart; verify with a host test that a restart between release and delivery does not send twice and a Stop before release keeps the entry held
- [x] 3.4 Record the entry fact at release for a gated entry and keep placement recording for an ungated one; remove the current-stage fallback for a held entry in `reachedCoordinationStage`; verify with domain tests (arrival without release proves nothing, release proves it once, dependents open only then) and a validation case for an unreachable provider
- [x] 3.5 Keep a request retained before the upgrade on its old behavior until it releases; verify with a legacy fixture in `tests/domain/coordination-legacy.test.ts` and a host reload test
- [x] 3.6 Update `set_next_transition` and `list_allowed_transitions` receipts to say the entry will be held in the destination; verify with `tests/host/coordination-plan-tools.test.ts`

## 4. Wake, once per plan, and Start behavior

- [x] 4.1 Rewrite `wakeAnalysis` and Start so a free member is woken with the Start message plus the context of its current stage, once; a member with a wake record in any activation is not woken again unless reopened; verify with domain and host tests for wake body, Stop then Start re-sending nothing, and reopen
- [x] 4.2 Verify the full chain at host level: Start, wake, the card declares a transition, entry held on a milestone, milestone released, instruction delivered once; verify with an end-to-end host test using the scripted model adapter (no real model)

## 5. Summary read and tool contract

- [x] 5.1 Return the summary by default from `get_coordination_plan` with `members` as ids, `wakeReport` separated, per-member stage, wake state and stalled-since, and `include: "full"` or a filter for gates; verify with `tests/host/coordination-plan-tools.test.ts` (payload size bound for a 44-member plan, `members` always strings)
- [x] 5.2 Rewrite the plan tool descriptions and the `kanban-project-planning` skill to the imperative rules in design D7; verify by reading the tool declarations in a host test and `pnpm run check`
- [x] 5.3 Update `docs/user/coordination.md`, `docs/user/agent-tools.md`, and `docs/development/presets.md` and the product-tools spec text they quote; verify with the documentation gate (links, index, version claims)

## 6. Workflow and drawer states

- [x] 6.1 Show a held entry in its destination column with the neutral marker and the reason ("Waiting for milestone", "Waiting for a free slot") and add the same states and stalled-since to both drawers, without color alone and without expanding paragraphs; verify with `tests/client/coordination-view.test.ts` and `tests/client/coordination-panel.test.tsx`
- [x] 6.2 Capture current evidence at 390 and 1280 CSS pixels in light and dark themes, keyboard focus kept on live update, no horizontal drawer overflow; verify with `tests/browser/coordination.spec.ts` and screenshots under the ignored `.verification/` directory (never committed)

## 7. Performance and final checks

- [x] 7.1 Extend the deterministic budget lane to a 100-member active plan with 20 held entries and fail on a Hub copy or a run of 50 ms or more in the coordination pass; record durations with the host work metrics; verify with the lane and the host-responsiveness tests
- [x] 7.2 Run `pnpm run check` (typecheck, full tests, documentation gate, build) and `openspec validate coordination-plan-held-entry --strict`; verify both exit 0
- [x] 7.3 Bump `version` in `package.json` because the installed artifact changes (see `docs/development/releases.md`); verify the documentation gate version claim passes

## Workflow follow-up

- Review independently, archive the change after review, and sync the delta specs into `openspec/specs/coordination-plans` and `openspec/specs/product-tools`.
