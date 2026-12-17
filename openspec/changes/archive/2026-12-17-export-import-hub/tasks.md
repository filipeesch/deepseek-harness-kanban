# Tasks

## 1. Archive format and safety (domain and host codec)

- [x] 1.1 Confirm the build needs no new dependency (`node:zlib` provides `createDeflateRaw`, `createInflateRaw`, and `crc32`) and add a test that fails if `zlib.crc32` is unavailable on the supported Node range; verify `pnpm run typecheck` passes.
- [x] 1.2 Replace the gzip document (`src/domain/workflow-transfer/document.ts` keeps only the board shape) with the manifest, in `src/domain/workflow-transfer/archive-format.ts`, with the manifest, entry-path, and trailer schemas, the per-board level, a format version, and a parser that reports each refusal named in the spec (not a ZIP, no manifest, invalid JSON, unsupported version, schema failure, no board, previous gzip export); verify with `tests/domain/workflow-transfer-archive-format.test.ts` covering each refusal and a valid manifest.
- [x] 1.3 Add the entry-name validator (absolute path, parent segment, drive prefix, control character, duplicate) and the per-entry inflation guard in a pure module; verify with tests for each refusal and for a name that is merely unusual but safe.
- [x] 1.4 Create the streaming ZIP64 writer and the seekable reader in `src/host/workflow-transfer/zip.ts` on `node:zlib` and `node:fs` (data descriptors, stored and deflate only, fixed order and timestamp, central directory and ZIP64 records last, trailer entry last, refusal of encrypted, multi-disk, and unknown-method entries); verify with `tests/host/workflow-transfer-zip.test.ts` for a round trip, byte-identical output for a configuration-only archive written twice, a missing-trailer archive reported as incomplete, an entry above 4 GiB written sparsely and read back, and interoperability by reading the written archive with Python `zipfile` and `unzip -t` and by reading an archive those tools wrote.
- [x] 1.5 Add the import-safety tests against hand-built malicious archives (parent segment, absolute name, duplicate, over-declared inflation); verify each blocks the read before anything is written.

## 2. Export collection

- [x] 2.1 Implement the export selection model (per-board level, category toggles) and the pure estimate and plan-omission functions in the domain (plans only with all member boards included); verify with `tests/domain/workflow-transfer-selection.test.ts`.
- [x] 2.2 Implement the single task-activity predicate in `src/host/workflow-transfer/activity.ts` from the conversation idle report and the task's operation, pending transition, scripted, and first-start facts, and the dirty-checkout detector through the Git executor; verify with `tests/host/workflow-transfer-activity.test.ts` for each active reason and for an idle and a dirty task.
- [x] 2.3 Implement the preparation call (selection validation, active-task list, dirty list, estimate, omitted plans, script-source advisories); verify with `tests/host/workflow-transfer-export-service.test.ts` (the preparation and the export share one service) including the empty-selection refusal and that nothing is written.
- [x] 2.4 Implement the session collector over `ctx.sessionPersistence` (paged reads, subagent discovery by lineage, closed-session records) and the question-state, answer-file, attachment, and revision-log collectors; verify with host tests using fake persistence and stores for a task with a subagent, notes, an attachment, and question state.
- [x] 2.5 Implement the Git bundle collector through the existing executor (bundle of the branch not in the base, full bundle fallback); verify with a test against a temporary repository for a branch with commits and for a missing base.
- [x] 2.6 Implement the revalidating export stream that writes the manifest first and the trailer last, and aborts without a trailer when a task changed between its checks; verify with a test that flips a task to active after the gate and observes an archive without a trailer and a failed download.

## 3. Import read and apply

- [x] 3.1 Implement the import read: store the upload, validate the central directory, read the manifest, and return the per-board plan with task, conversation, and branch counts and the project mapping candidates; verify with `tests/host/workflow-transfer-import-service.test.ts` (the read and the apply share one service) for a mixed archive, a blocked board, and an unreadable file, and assert nothing is written.
- [x] 3.2 Implement the neutral task normalizer and the task-collision classifier as pure functions; verify with tests for a mid-workflow task with auto mode on, a held entry, a scripted state, and a colliding identifier.
- [x] 3.3 Implement project mapping (identity match, adopt from a folder through the existing registration validation, ignore) and its apply-time enforcement; verify with tests for an automatic link, an adoption, and an ignored project that skips its tasks and schedules.
- [x] 3.4 Implement the per-task apply (Hub write with notes, attachments, sessions, question state, rollback of a task's own writes on failure) and the board apply through `BoardAdministration` including copies receiving their tasks; verify with `tests/host/workflow-transfer-import-service.test.ts` for success, a skipped existing task, a failed session restore that rolls back only that task, and untouched existing data.
- [x] 3.5 Implement branch and worktree restoration (verify, fetch only into an absent branch, reuse at the same commit, keep a divergent branch, report a missing base, then create the worktree through the coordinator under the destination base path and repoint the conversations); verify with tests against temporary repositories for each of those outcomes.
- [x] 3.6 Apply schedules disabled and plans last only when all members exist; verify with tests for a disabled schedule, an ignored-project schedule, a plan imported with all members, and a plan omitted for a missing member.
- [x] 3.7 Produce the non-atomic result listing every board and task outcome; verify with a test where several tasks fail for different reasons and the rest land.

## 4. Transport and protocol

- [x] 4.1 Replace the transfer wire shapes and methods in `src/shared/workflow-transfer-wire.ts` and `src/remote.ts` with prepare, read, apply, discard, and progress calls using strict codecs, remove the base64 archive fields and the 4 MB constant, and dispatch them in `src/host/app.ts`; verify with the codec parity tests and `pnpm run typecheck`.
- [x] 4.2 Register the authenticated streaming download and upload routes beside the attachment route (no host path in any response, temporary upload under the private directory, free-space check, startup sweep of stale uploads, removal after apply or discard); verify with route tests for a download, an upload, a failed upload cleanup, and the stale sweep.
- [x] 4.3 Add progress reporting for long exports and imports; verify with a test that observes monotonically increasing progress and a terminal state.

## 5. Client

- [x] 5.1 Extend the browser file port with a streamed download by URL and an upload with progress, keeping the fake used by tests; verify with `tests/client/transfer-files.test.ts` and no global DOM reliance outside the adapter.
- [x] 5.2 Rework `export-dialogs.tsx`: per-board level control, category toggles, estimate, unencrypted-conversations warning and confirmation, active-task refusal list, dirty-checkout confirmation, omitted-plan notice, and advisories; verify with `tests/client/export-dialogs.test.tsx` for each state at the configuration overlay size.
- [x] 5.3 Rework `import-dialogs.tsx`: archive pick with upload progress, the board plan with the existing policy and per-board override, the project mapping step (link, adopt with the folder picker, ignore), the task counts, and the result view with board and task outcomes; verify with `tests/client/import-dialogs.test.tsx` covering each step and the previous-gzip refusal message.
- [x] 5.4 Keep the Boards section actions and refresh behavior, renaming nothing the spec still states; verify `tests/client/boards-section.test.tsx` passes and add a browser test in `tests/browser/transfer-dialogs.spec.ts` (its own harness mounts the real Configuration dialog) that the dialogs keep the fixed overlay height with an internal scroll region at 1280x900 and at a narrow viewport (`pnpm run test:browser`).

## 6. Documentation

- [x] 6.1 Rewrite the export and import section of `docs/user/workflows.md` for the ZIP archive: levels, estimate and warning, active-task refusal, dirty-checkout confirmation, project mapping, identifiers and skipped tasks, restored conversations, branches and worktrees, disabled schedules, and what is never exported; verify `pnpm run check` passes the documentation gate.
- [x] 6.2 Update `docs/user/hubs-and-boards.md` for the renamed actions and link the guide, and add short pointers in `docs/user/git-worktrees.md` and `docs/user/task-files.md`; verify the same gate.

## 7. Integration verification

- [x] 7.1 Add an end-to-end host test that exports a Hub with two boards (one with tasks, notes, an attachment, a conversation with a subagent, a plan, and a branch) and imports it into an empty Hub and into a Hub that already holds one of the tasks, asserting identifiers, skipped task, closed conversations, recreated worktree, disabled schedule, and no change to existing data.
- [x] 7.2 Measure the longest synchronous unit of the export collectors and the import appliers against the 50 ms budget and record it through the existing host work metrics; verify with `tests/host/workflow-transfer-budget.test.ts`, which asserts the bytes a loop processes between two turns of the event loop (a wall-clock limit on a shared machine measures the scheduler, and the test fails when either yield is removed) and logs the measured longest turn on every run; the loops report each slice to the `transfer-export` and `transfer-import` work kinds.
- [x] 7.3 Run `pnpm run check` and confirm both typechecks, the full suite, and the build pass.

## Workflow follow-up

- Archive the change after code review.
- Verify the archived specs: `workflow-transfer` carries the new requirements and no previous gzip requirement remains.
