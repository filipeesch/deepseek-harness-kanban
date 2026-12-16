# Tasks

## 1. Read-only Hub views

- [x] 1.1 Add `viewHub(hubId)` and `hubViews()` (sorted as `list()`, rebuilt when the repository changes, typed `Readonly`) to `HubRepository`, and `viewHubs()`/`viewHub()` passthroughs to `TaskLocator`; verify with a unit test that the views are the stored objects, that a commit replaces them, and that `list()`/`get()` still return detached copies.
- [x] 1.2 Add a tracked-clone test in `tests/host` (next to `snapshot-clone-cost.test.ts`, using `freezeStoredState`, `countStructuredClones`, `isHubClone`) over a 150-task Hub proving the new views make zero copies.

## 2. Agent step, model request, and context paths

- [x] 2.1 Change `registerTaskExecutionGuards` to read `locator.viewBySession(id)?.task` (`Pick<TaskLocator,'viewBySession'>`) in `agent/pre-step` and `llm/stream`; verify with a test that a task with a directory operation in progress is still rejected and that the frozen 150-task Hub produces zero Hub copies on both handlers.
- [x] 2.2 Switch the read-only per-step consumers to `LocatedTaskView` ports: task-context injection and `resolveContext`/`refreshContext`, stage notice, scripted handoff injection, held-message batch (`classify`, `prepare`, `rebuild`, pre-step), `hub-skill-scope`, `conversation-access`, `stage-instruction-update`, and the wiring in `src/index.ts` (`locateBySession`); keep every copy that a caller retains or mutates with a comment naming why; verify with the frozen-state test running a full pre-step through all of them with zero Hub copies and unchanged messages.
- [x] 2.3 Audit `tools/scope.ts`, `tools/plan-files.ts`, `inter-card-messaging.ts`, and `advance-admission.ts`: migrate a site only when it never mutates or retains the value and runs per step or per event; record each decision in a short comment or in the test name; verify the tool and messaging suites still pass.

## 3. Coordination and Hub lists

- [x] 3.1 Make `App.pendingUserBusy` read `task.sessionIds` from `viewByTask`, and make `coordinationPass`, `runCoordinationPlan`, `deliverCoordinationWake`, `deliverCoordinationHalt`, and the read helpers of `CoordinationPlans` (`hubOfPlan`, `requiredPlan`) read Hub views (re-read after each `await`); keep fact reads, the per-wake re-check, and the slot semantics unchanged; verify with a test of an active 45-member plan in a frozen 150-task Hub: zero Hub copies in `pendingUserBusy` and `coordinationPass`, and identical wake/halt outcomes to the copy-based path on the existing coordination suites.
- [x] 3.2 Replace the read-only `hubs.list()`/`hubs.get()` uses in `src/index.ts` (schedule entries, Hub-skill eligibility facts, `pruneHubs`) and `app.ts` with views or `taskSummaries()`; list every remaining detached use with a reason; verify with a test that a repository change makes zero Hub copies in the subscribers and that eligibility fingerprints are unchanged.

## 4. Hub-skill service release

- [x] 4.1 In `HubTeamSkills`, delete `resolvedHubs` and `mounted` before the early return in `release()`, in the mount cleanup effect, and in `dispose()`; add `resolvedCount()`; verify with tests for release then scope disposal, scope disposal then release, double release, release before mount completes, and a dispose after many attach/release cycles, all ending at count 0 (extend `hub-team-skills-eligibility.test.ts`).

## 5. Question projection compaction

- [x] 5.1 Implement the pure compaction function and use it from `QuestionIndex.serializeEvents`/`serializeSession`; remove the record (`QuestionStore.remove`) when it would be empty; verify with an equivalence test over the existing oracle and `indexer-equivalence` logs plus new cases (revision request, PTC nested page, dismissed turn, call in flight, legacy record without turn starts) comparing rounds, revision states, completeness, and dismissals of the full and the compacted record, and a test that a replay of the history reconstructs the dropped events.
- [x] 5.2 Add the startup compaction: list stored ids (add `ids()` to `QuestionStore`), run one job per record on the per-conversation persist lane, write only when smaller, never delete before a successful write, yield between records, stop on abort, report and continue on error; verify with a test using a fake store that records are rewritten, that a failed write keeps the original, that a live conversation's later persist is not overwritten by an older record, and that the largest measured record (about 1.9 MB, 7,864 events) compacts within the 50 ms budget.
- [x] 5.3 Document the stored-state behavior in `docs/development/verification.md` (compaction rule and its recoverability) and confirm the structured-questions suites still pass.

## 6. Budget lane, specs, and release

- [x] 6.1 Extend `tests/host/host-responsiveness-lane.test.ts` with the 45-member coordination scenario (no Hub copy and no run of 50 ms or more in the pass) and verify it fails when a Hub copy is reintroduced in `pendingUserBusy`.
- [x] 6.2 Update `docs/development/verification.md` with the acceptance method and thresholds (profile at 1 ms for 120 s with a plan of at least 40 members, exclusions, event-loop p99, the heap snapshot targets, recording of load, agents, and date) and bump `version` in `package.json` to `0.57.0`; verify with `pnpm run check` (documentation gate included).

## 7. Integration and Host evidence

- [x] 7.1 Run `pnpm run typecheck`, `pnpm test`, and `pnpm run check`; verify all pass and that no test count or run timestamp was added to a tracked document.
- [ ] 7.2 With the owner's authorization at that moment, restart the Host on the new build and repeat the 120 s profile (same method; record agents, load, plan size); verify the thresholds in `design.md` D6 and save the evidence under the ignored `.verification/` directory. Owner deferred this Host evidence to after merge.
- [ ] 7.3 With the owner's authorization at that moment, repeat the full heap snapshot with comparable load; verify `HubTeamSkills` below 50 MB and the question `sessions` table below 40 MB, and record the date and load under `.verification/`. Owner deferred this Host evidence to after merge.

## Workflow follow-up

- Archive the change and open the pull request after Code Review approves the implementation.
