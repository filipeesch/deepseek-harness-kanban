# Tasks

## 1. Baseline probe and guards

- [x] 1.1 Write a probe (outside the repository, results in the ignored `.verification/reduce-hub-clones-and-parse-cost/`) that runs a fixed sequence on a 150-task Hub with 6 boards and some scripted tasks: worktree default, a transaction commit, a snapshot assembly, the sharing views, and a Hub parse; record clone count, parse count, and `process.cpuUsage()` microseconds per operation plus the load average, on the unchanged code; verify the baseline file exists and shows the clone and parse counts the design predicts (two parses per board per Hub parse, two copies per write). Done: baseline.json and after.json under .verification/reduce-hub-clones-and-parse-cost/.
- [x] 1.2 Add `tests/host/hub-copy-and-parse-cost.test.ts` (next to `snapshot-clone-cost.test.ts`, using `freezeStoredState`, `countStructuredClones`, `isHubClone`) with the assertions of groups 2 to 5 written first and failing on the current code; verify it fails for exactly those cases. Done: written first and failing on the baseline (three failing cases: worktree default, worktree store, snapshot).

## 2. Read-only task lookups

- [x] 2.1 Make `RepositoryWorktreeStore.locate` return views and `transactTask` resolve only the Hub id from a view; switch `worktreeDefaultsFor`, `worktreeBasePath`, and `TaskLocator` settings reads to `settingsView()`; verify with the group 1 test that the worktree default derives the same branch and path with zero Hub copies, and with the existing worktree suites.
- [x] 2.2 Migrate the read-only `app.ts` call sites named in D1 (`repairInterruptedTransition`, `reconcileTaskInstructionPending`, `reconcileFirstStart`, `readTaskAttachment`, the attachment reconcile, `retireInstructionEntry`, `finalizeHeldMessages`, the first-start settle loop, `existingConversation`, `exceptionalTransitionArmed`, the coordination release reads) to `viewByTask`, re-reading after any `await` that precedes a decision; keep and comment the copies at the supervisor and approval ports and at every site that keeps the value across an await; verify with a frozen-state test that runs these paths with zero Hub copies and with the existing app suites. Done for the sites that only read a card (listed in the commit); the supervisor and approval ports keep the copy.
- [x] 2.3 Switch the stage-instruction admission locate and `locatedTask` readers that only read to views, and make `createScriptedRouter` (`holdInput`, `sameContext`) take `LocatedTaskView`; verify with the existing scripted-routing and stage-instruction suites plus new cases proving a card whose context changed during an await is still refused and that the routed transaction still writes only through its draft. Done: stage-instruction admission re-reads through views after each await; the router takes views. Existing suites cover the refusals.
- [x] 2.4 Add a view variant of `requireTask` in `tools/scope.ts` for the read-only tools (`list_notes`, transition listing) and leave the copy-based helpers for write tools with a comment naming the reason; verify with the tool-scope and notes suites and a test that a write through the detached copy leaves the stored Hub unchanged.

## 3. Snapshot assembly and sharing views

- [x] 3.1 Replace `publicKanbanState(hubs.snapshot())` in the assembler with the shallow projection of D3; verify with a test that the published state deep-equals the previous output (including a task with scripted control, which must not appear in it), that no Hub copy occurs over the 150-task frozen Hub, and that stored tasks keep their scripted control.
- [x] 3.2 Use `viewHub` in `SharingService.views`, `view`, and `publishedHubs`, and type `buildSharingView` over the read-only Hub; verify with a test that the views equal the previous ones and that no Hub is copied.

## 4. Persistence and parse cost

- [x] 4.1 Remove the second copy in `DomainHubStorage.saveHub`, document on `HubStorage` that the storage owns the object it receives, and keep the copy in `persistHub`; verify that a commit makes exactly one Hub copy besides the transaction's working copy, that mutating the repository's state after the save leaves the saved record unchanged (fake storage and the storage-domain adapter), and that a failed save keeps the previous repository state.
- [x] 4.2 Add the parse-facts cache in `src/domain` (frozen canonical form, description map, or error message; bounded by entries and total text length) and use it in `restoreLegacyStageDescriptions` and in the `hub-schema.ts` and `schema.ts` invariant checks; verify with an equivalence test over every workflow fixture of the repository (valid and invalid) against the uncached path, a test that two parses of one Hub parse each distinct text at most once, a test that a changed text is reparsed, a test that mutating a parsed workflow does not alter a later result, and a test that exceeding the bound keeps the cache within it.

## 5. Facts projection count

- [x] 5.1 Add a deterministic test that counts `projections()` calls per reconcile tick for N active conversations with no new events; verify the count is recorded in the test. If a read of an unchanged conversation is provable, skip it and pin the new count with a test that a changed conversation is still re-read and published; otherwise close the item as discarded in `design.md` with the number. Result: no avoidable read; discarded with the number in design.md.

## 6. Verification and release

- [x] 6.1 Re-run the probe of task 1.1 on the new code and save the file beside the baseline; verify each item improved on clone count or parse count (CPU figures and load noted), and move any item that did not, or that gained under 0.2 pp by the profile numbers, into the discard table of `design.md` with its number and revert its code. Result in design.md; every item improved on count, none discarded for gain.
- [x] 6.2 Extend `tests/host/host-responsiveness-lane.test.ts` with the count-based assertions (no elapsed-time threshold); verify it fails when a Hub copy is reintroduced in the worktree default, when the snapshot assembly copies a Hub, and when a second parse of an unchanged text occurs. Done in the dedicated count-only test file instead of the timing lane, so no elapsed-time threshold is added; mutation checks reintroducing a copy, a second storage copy, and the cache bypass each fail a test.
- [x] 6.3 Update `docs/development/verification.md` with the count-and-CPU comparison method and the new guards, without a test count or timestamp, and bump `version` in `package.json` to `0.59.0`; verify with `pnpm run check` (documentation gate included).
- [x] 6.4 Run `pnpm install`, `pnpm run typecheck`, `pnpm test`, and `pnpm run check`; verify all pass.

## Workflow follow-up

- The 120 s production profile with the new build is outside this change. It is neither a task nor an acceptance criterion here; if the owner takes it later, compare by plugin CPU time and counts and record the load.
- Archive the change and open the pull request after Code Review approves the implementation.
