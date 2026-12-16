## Why

A 120 s CPU profile of the running Host with plugin 0.58.0 (commit `6699fdda`, which already contains #132) still attributes 3.08% of the main thread to the plugin, the second largest cost after garbage collection. `structuredClone` under plugin frames costs about 1,250 ms of the 121,083 ms window, `parseWorkflow` about 313 ms, and 11 of the Host's 24 main-thread runs of 100 ms or more belong to the plugin. The profile was taken under load average 43 to 56, so wall-clock milliseconds are a weak yardstick; this change is judged by counts of copies and parses and by CPU time, not by elapsed time.

The copies that remain are not the ones #132 removed: task lookups by id that only read, the snapshot assembly that copies every Hub to hide one field, two copies per Hub write, and a workflow document parsed twice per board on every Hub parse.

## What Changes

- Serve read-only task lookups by id from the stored state without copying a Hub: worktree default derivation, the worktree coordinator's read of a task, the stage-instruction admission, the scripted router, the read-only task tools, and the `app.ts` call sites that only read the task or only need its Hub id. A caller that mutates or retains the located task across a commit keeps a detached copy.
- Read the worktree base path from the settings view instead of copying every Hub through `snapshot()`.
- Build the public snapshot state by projection: share every stored object that is unchanged and rebuild only the tasks that carry the private `scripted` control. Read the sharing views from Hub views instead of per-Hub copies.
- Copy a Hub once per write instead of twice: the repository keeps its copy at the persistence boundary and the storage adapter hands the record to the storage domain without a second copy.
- Remember the result of parsing a workflow document by its text, with a bounded cache of immutable derived values (canonical form, authored stage descriptions, or the parse error), so a Hub parse does not parse the same document again.
- Count how often the conversation-facts projection is read per reconcile tick and change the reconcile only if the count proves a read of a conversation that cannot have changed. Otherwise record the measured discard.
- Add deterministic guards that fail when a copy or a repeated parse returns, and record the discards with numbers.
- Not changed: any wire or storage schema, snapshot content, interface, the reconcile interval, and the Hub write path's ordering and durability. No worker thread and no async rewrite are introduced; both are measured and recorded as discarded in `design.md`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `host-responsiveness`: task lookups that only read, the snapshot assembly, Hub writes, and workflow parsing stay inside a copy and parse budget measured by counts and CPU time.

## Impact

- Code: `src/host/hub-repository.ts`, `src/host/task-locator.ts`, `src/host/storage.ts`, `src/host/snapshot-assembler.ts`, `src/host/app.ts`, `src/host/scripted-routing.ts`, `src/host/worktrees.ts`, `src/host/stage-instruction.ts`, `src/host/tools/scope.ts` and its read-only tool callers, `src/host/sharing/service.ts`, `src/domain/schema-parts.ts`, `src/domain/hub-schema.ts`, and a new workflow parse cache in `src/domain`.
- Stored data: none changes; the persisted record is byte-equal to the previous one.
- Docs and release: `docs/development/verification.md` and a `package.json` version bump, because the installed artifact changes.
- Out of scope: the 120 s production profile with the new build is not part of this change's acceptance; it is neither planned nor claimed here. DSH-side costs (`session-projection` and `cordis` shadows under `projections`), the spawn fallback, and `dsh-subscriptions` belong to other cards.
