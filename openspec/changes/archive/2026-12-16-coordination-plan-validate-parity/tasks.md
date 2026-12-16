# Tasks

## 1. One Start rule set

- [x] 1.1 Extract the Start findings (structural, unreachable milestone, no wakeable member, missing context) and the wake report into one function in `src/domain/coordination-plan.ts`, run it fresh in every plan state, and call it from both `validateCoordinationPlan` and `startCoordinationPlan`; verify with `tests/domain/coordination-plan.test.ts` that an active plan reports the same findings as the same plan after Stop
- [x] 1.2 Add the assumed limit to the validation result and an optional `max_parallel` to `validate_coordination_plan` (default: the frozen limit of an active plan, the Start default otherwise), and pass it through `src/host/coordination.ts` and `src/host/tools/coordination-plans.ts`; verify with `tests/host/coordination-plan-tools.test.ts` that validate and Start with the same limit agree and that the result names the limit
- [x] 1.3 Add a parity table test over plan shapes (missing context, nobody wakeable, unreachable milestone, deleted member, valid) and both states, asserting that validation is valid exactly when Start is not refused for a plan finding; verify the table passes for every row in the domain and the host suites

## 2. Slot occupancy and queue

- [x] 2.1 Make the occupancy function treat a member whose current stage has a plan gate with an unproven milestone as not occupying, keeping unknown native facts as occupying; verify with `tests/domain/coordination-occupancy.test.ts` for the limit-1 deadlock scenario (the second member is woken), a member that only cannot leave its stage (keeps its slot), and an unknown predicate (still counts)
- [x] 2.2 Add the optional `heldEntry.cause` to the types and the stored-state schema and write `mode: 'resume'` with `cause: 'milestone'` from the held-entry pass for a blocked member of an active plan, releasing it through the existing evaluation and message; verify with `tests/domain/schema.test.ts` (old state loads, new field accepted) and a host test that the return delivers one message, no new instruction, and interrupts no turn
- [x] 2.3 Implement the single queue comparator (milestone returns first by earliest start, then member order, then identifier; everyone else by the existing key) and use it in `wakeAnalysis` and `slotHoldForPlan`; verify with domain tests that a returning member goes before a never-started one, a resumed member still goes last, and a shuffle of member order names the same head
- [x] 2.4 Select Stop halt targets with the occupancy rule and the native predicate; verify with a domain and a host test that a working member is halted and a held or blocked member is not, and that the receipt lists only the first
- [x] 2.5 Add shape tests with no deadlock and a deterministic queue: sequential chain, wide plan, ring of gates, diamond, mixed limit 1/2/N, lowering the limit after a return, and a plan with every member blocked; verify each ends with progress or an explicit validation finding and never exceeds the limit at a committed state
- [x] 2.6 Record the decision in the design of this change and update `docs/user/coordination.md` slot and queue sections; verify with `pnpm run check` documentation gate

## 3. Parallelism suggestions

- [x] 3.1 Add the pure analysis module (start-edge graph, waves under the host rule, critical path, width, at most three candidate links) with no Hub copy; verify with domain tests on sequential, wide, small, ring, diamond, finished-member, and limit-1 plans
- [x] 3.2 Return `suggestions` from validation on request only, never in `findings`, never changing `ok`, only for at least four members and width below `min(limit, floor(members / 2))`, phrased as a question with gate, card, stage, and the change that lets the cards overlap; verify with host tests that `ok` and `findings` are identical with and without a suggestion and that a wide or small plan returns none
- [x] 3.3 Document the suggestion in the tool description and the planner skill; verify the description names the question form and the three-link bound

## 4. Ready and blocked in the summary

- [x] 4.1 Add readiness and the first missing milestone (card and stage, plus the count of the others) to each member line from the wake report; verify with `tests/host/coordination-plan-tools.test.ts` for ready, blocked by one milestone, blocked by several, waiting for a slot, paused, and finished members
- [x] 4.2 Keep the summary inside the budget: drop empty fields, truncate line titles, cap the lines past a fixed count with the counts; verify that 44 blocked members stay under 8 KB and 100 blocked members stay under the cap, and that the full read still lists every line

## 5. Budget lane

- [x] 5.1 Extend `tests/host/host-responsiveness-lane.test.ts` with a 100-member chained plan in a Hub of 250 tasks that computes validation, critical path, and width on frozen state; verify no Hub copy and under 50 ms of synchronous work, recording the duration with the existing host work metrics
- [x] 5.2 Update `docs/development/verification.md` for the new scenario; verify with `pnpm run check`

## 6. Text, version, and checks

- [x] 6.1 Update the descriptions of `validate_coordination_plan`, `get_coordination_plan`, and `stop_coordination_plan` in `src/host/tools/coordination-plans.ts`, in en-US imperatives with no stage name; verify with the tool-description tests
- [x] 6.2 Update `presets/skills/kanban-project-planning/SKILL.md` and `references/coordination-plan.md`, `docs/user/coordination.md`, `docs/user/agent-tools.md`, and `docs/development/presets.md` if it repeats the rules; verify with `pnpm run check` and a search that none names a default stage
- [x] 6.3 Bump the version in `package.json` as `docs/development/releases.md` requires; verify the documentation gate accepts every version claim
- [x] 6.4 Run `pnpm run typecheck`, `pnpm test`, and `pnpm run check`; verify all pass, and that no file under `.verification/` or any run report is staged

## Workflow follow-up

- Sync the delta specs, archive the change, and commit its reviewed content on the task branch (Archive stage).
- No client or UI file changes, so no screenshots at 390 and 1280 px are required; if a UI change appears during apply, capture them in `.verification/` only.
