# Tasks

## 1. Data model, validation, and snapshot

- [x] 1.1 Add `autoStart` to the gate, gate input and `maxInProgress` to the plan, patch and activation snapshot in src/shared/coordination.ts, with limits (1 to 20, default 6) in `COORDINATION_LIMITS`; update the Hub schema (src/domain/schema-parts.ts, src/domain/hub-schema.ts). Verify with a unit test that a stored Hub without the fields loads unchanged and a round trip keeps them.
- [x] 1.2 Implement create, patch, start, and stop handling in src/domain/coordination-plan.ts: the fields are frozen with the revision at Start, an active plan and a stale revision refuse edits, and the gate edit rule allows changing `autoStart` with `unlockContext`. Verify with tests in tests/host/coordination-gates.test.ts for refusal cases and the frozen snapshot.
- [x] 1.3 Add validation: integer limit within range, and an activation finding when an `autoStart` gate's destination is not reachable by a configured route from any stage the member can occupy. Verify with table tests covering valid, out-of-range, unreachable destination, and non-`autoStart` gates (unchanged).

## 2. Pure candidate computation

- [x] 2.1 Implement `autoStartCandidates` in src/domain/coordination-plan.ts: eligibility, in-progress count, FIFO ordering by the last proven prerequisite fact then member order, per-gate skip reasons (`not-startable`, `busy`, `no-slot`, `invalid`). Verify with table tests for acceptance checks (b) to (e): no opt-in, plan draft or stopped, busy or paused member, wrong source stage, limit 1 with three ready gates, count already above the limit.

## 3. Host start pass

- [x] 3.1 Extract the manual-move admission in src/host/app.ts into one shared function that builds the `PendingTransition`, rechecks source entry and busy state, and evaluates the gate inside the Hub transaction; keep the manual move behavior byte-identical apart from the recorded extra source `stageEntry.id` equality refusal on a race (R-4). Verify with the existing move and gate tests passing unchanged.
- [x] 3.2 Add `autoStartPass()` wired at the `hubs.subscribe` edge and in `initialize()`, serialized per plan with a re-run flag, admitting the candidate inside one transaction that rechecks candidacy and slots, with no `origin`, with the reason "Coordination Plan: gate satisfied (revision N)", and recording the release origin as auto-start. Verify with host fixtures: exactly 1 entry, 1 release, 1 delivery with the right revision and paragraph (check a), and a lost race with a manual move produces no second entry.
- [x] 3.3 Cover restart and concurrency: restart between decision and commit yields exactly one entry and one release; two concurrent passes yield one; Stop races release correctly; a destination without an agent records a no-turn outcome (checks f and g). Verify in tests/host and tests/lifecycle-uat-helper/native-coordination-lifecycle.test.ts.
- [x] 3.4 Verify the queue and slots (check c): limit 1 with three ready gates starts one, the next starts in the same pass after the first reaches a terminal stage, and the in-progress count is asserted after every transaction.

## 4. Planner tools, presets, and docs

- [x] 4.1 Add `auto_start` to gate arguments and `max_in_progress` to create and patch in src/host/tools/coordination-plans.ts, map them in the service in src/host/coordination.ts, and update tool descriptions and src/preset-tools.ts only if the surface changes. Verify with tests/host/coordination-plan-tools.test.ts: planner only, stale revision refused, active plan refused, out-of-range limit refused (check h), and the product tool name list tests still pass.
- [x] 4.2 Update docs/user/coordination.md with an "Automatic start" section, correct the statements that a plan never starts work, update the planner skill under presets/skills/ and docs/development/presets.md where they describe the old contract. Verify with `pnpm run check` (documentation gate) and the preset size ceilings in docs/development/presets.md.

## 5. Projection and drawers

- [x] 5.1 Extend the plan view and the gate view (src/domain/coordination-view.ts, src/shared/coordination.ts) with `ready-waiting`, `auto-started`, skip reasons, and `slots`, keeping Held and the workflow marker for real holds only. Verify with view unit tests including a draft that claims no hold.
- [x] 5.2 Render the labels and slot count in the planner drawer and the member Entry gates section under src/client/coordination/ using existing Coordination Plan v3 components, text-only meaning, no focus theft on live update. Verify with client tests and a browser fixture at 390 and 1280 CSS pixels, light and dark, with no horizontal drawer overflow (check i).

## 6. Integration and release

- [x] 6.1 Run `pnpm run check`, tests/host/coordination-*.test.ts, and tests/lifecycle-uat-helper/native-coordination-lifecycle.test.ts; confirm the baseline scenario now starts and the non-opt-in scenario does not. Verify by recording the pass counts in the review handoff, not in committed files.
- [x] 6.2 Bump `version` in package.json per docs/development/releases.md because the installed artifact changes, and verify the documentation gate accepts the version claims.

## Workflow follow-up

- Archive the change after review and sync the delta into openspec/specs/coordination-plans/spec.md.
- Optional post-merge: the owner enables `autoStart` on the live plan (Stop, patch with the chosen `maxInProgress`, Start of the exact revision); this is an operational action, not part of this change.
