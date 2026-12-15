# Design

## Context

See `proposal.md` for the motivation and the measured profile.

Current state, verified in source at `1e21ccc`:

- `HubRepository.allTasks()`, `findTask()`, `findTaskBySession()`, `findBoard()`, and `findProject()` return detached copies: each deep-copies the whole owning Hub plus the board, project, and task. `allTasks()` does it once per task, so one call copies the Hub 152 times on the maintainer's data (1.3 to 2.0 MB each).
- `KanbanApp.snapshot()` calls `scriptedSummaries()` on every publication; `ScriptedSurface.summaries()` iterates `ports.all()` (= `TaskLocator.all()`) and only reads `task.scripted`, `task.stageEntry`, `task.columnId`, and the board's saved scripted column.
- `KanbanApp.observe()` runs for every Session event and calls `locator.hasSession` (already copy-free) and, for task conversations, `locator.bySession()` (copies the Hub) before the turn-advance coordinators.
- The repository already has copy-free readers: `taskSummaries()`, `hasTaskSession()`, and `locateMany()` (`LocatedTaskRef`, documented read-only). Stored Hub objects are replaced wholesale on commit (`hubs.set(hubId, next)` in `transact`), never mutated in place, and every write goes through `transact`, which clones the stored Hub into a draft.
- Baseline (CPU profile of the running Host, 30 s, `/tmp/dsh-host.cpuprofile`): 69.3% of samples under `snapshot -> scriptedSummaries -> allTasks -> structuredClone`, 15.6% garbage collection, 7.5% idle. Offline replay on the maintainer's Hubs: `allTasks()` 316 ms per call, `bySession()` 2 ms per call, a lean read-only pass 0 ms.

## Goals / Non-Goals

**Goals:**

- Remove per-task Hub copies from the snapshot path, from the per-event `observe` path, and from the other whole-board read sweeps.
- Keep the scripted summaries exact while computing them at most once per repository revision and scripted availability.
- Make the snapshot cost observable so the result can be compared with the baseline under the same method.

**Non-Goals:**

- DSH Session persistence, projection, or log-read cost (about 1% of the profile).
- Host memory (RAM) growth, machine-level load, or other processes.
- Any client, wire, schema, stored data, or UI change; coalescing policy of `PublishScheduler` stays as is.

## Decisions

### D1. Read-only references instead of copies for read paths

Add `LocatedTaskView` (`{ hubId, hub, board, project, task }`, every field `Readonly`) and the repository methods `allTaskViews()`, `findTaskView(taskId)`, and `findTaskViewBySession(sessionId)`. They return the stored objects directly, with the same lookup and "board or project missing" semantics as the copying methods. The copying methods stay for callers that retain or mutate a value and for their tests. Protection against a write through a view comes from the read-only contract, review of every migrated call site, and the frozen-state tests; `Readonly` is shallow and does not make misuse a compile error.

`TaskLocator` gains `allViews()`, `viewByTask()`, and `viewBySession()`; `all()`, `byTask()`, `bySession()` keep their detached contract.

Alternatives considered:

- Make `allTasks()`/`bySession()` themselves copy-free: breaks callers that mutate or retain the result across a commit (supervisor owners keep `located` for the length of a run). Rejected for risk; a separate read-only API keeps the two contracts visible in types and review.
- Deep-freeze stored state in production: pays a deep walk on every commit and still lets a stale reference be retained. Rejected. Tests freeze fixtures instead (D5).

### D2. Scripted summaries computed from views and reused per revision

`ScriptedSurfacePorts.all()` becomes `allViews()` (read-only). `ScriptedSurface` keeps a one-entry cache keyed by `(repository revision token, supervisor available)`. The repository exposes a monotonically increasing `revision()` token that `changed()` bumps (the same point that already clears `summaries`/`bindings`). The cached record is returned directly when the key matches; callers treat it as read-only (the assembler already spreads/serializes it without mutation). Per-task fields that depend on other mutable state are not cached: the summary reads only stored task and board data plus availability, so the key is complete.

Alternatives considered: caching per task by object identity (more bookkeeping, same result because every commit replaces the Hub); recomputing but copy-free (the pass is already cheap, but it still runs for every snapshot and every task, so the cache removes the remaining linear pass).

### D3. Migrate read-only sweeps; copy a single task only where retained

Migrate to views: `ScriptedSurface.dispatch` iteration, `ScriptedSupervisor` sweeps (`sync`, `wakeWaiting`, `sourceReferences`) which only read and then call `reconcile(taskId)` by id (the reconcile read uses `view()` and copies only when it retains an owner), `ScriptedApprovalService.normalizeWaiting`/`waiting`, `WorkspaceCoordinator` store port (`all()` returns the fields it uses), `migrateScriptedCaptures`, and the project-relocation guards in `app.ts` that only read `project.id` and `task.id`. A sweep that later needs a detached task obtains it with the existing `findTask(taskId)`, which copies only on that path. The supervisor's owner entries keep the detached `located` they get from `locate()`/`findTask()` today.

### D4. `observe` uses the view for task identity

In `KanbanApp.observe`, replace `locator.bySession(sessionId)` with `viewBySession(sessionId)` where the result is only read to decide `pendingTransition`, `ownsStage`, and the coordinators' task and board arguments. The turn-advance and exceptional-turn ports (`locateBySession`/`locate`) are changed to read from the view as well; they only read. `clearInstructionPending` and `resolveAcceptedInstruction` already mutate through `transact` by id and only need identity. `attentionChanged` and `sessionActivity` read task identity from views. The remaining read-only per-command and per-pass lookups also use views: `drainPending`, `finalizeDeferredStart`, `assertExecutionContext`, and the timer-driven turn-advance settle path. Semantics, ordering, and error handling stay the same. Unrelated Sessions still return before any lookup (`hasSession`).

### D5. Safety net: frozen-state test mode

A test helper deep-freezes the repository's stored state after load and after each commit (test only, never in production). Migrated paths run under it so an accidental write through a view throws. The same helper counts `structuredClone` calls (spy) to assert zero Hub copies on the snapshot path.

### D6. Observable snapshot cost

A small `SnapshotMetrics` collaborator records, per `KanbanApp.snapshot()` call, the wall-clock duration (`performance.now()` around assembly), and keeps a bounded ring of the last 256 samples. `KanbanApp.snapshotMetrics()` returns `{ count, latestMs, maxMs, p95Ms, perSecond }` over the last 30 seconds. It adds no copy and no I/O. The opt-in diagnostic read is this accessor, which tests and an operator's inspector session call; no wire message or setting is added.

## Risks / Trade-offs

- [A reader mutates a shared view] → Types are `Readonly`; migrated call sites are reviewed for writes; D5 freezes stored state in tests; mutating callers keep the copying API.
- [A view retained across a commit goes stale] → Views are used inside one synchronous pass; supervisor owners keep detached copies as today; sweeps re-resolve by id before acting.
- [Summary cache returns stale data] → The key covers every input (revision bumped on each commit, scripted availability); invalidation tests change each input; the cache is dropped on dispose.
- [A change outside `transact` replaces a Hub] → Replacement sites (`hubs.set` at load, import, and `transact`) all end in `changed()`; a test asserts each bumps the revision.
- [Remaining time is elsewhere] → The acceptance run is a new 30 s profile with the same method; if the remaining share exceeds the target, the result is reported rather than waived.

## Migration Plan

No persisted data, wire, or schema change. The change ships as a plugin update; caches and metrics are in memory only. Rollback is a plugin revert.

## Acceptance measurement contract

- Baseline: 30 s CPU profile of the running Host, 152 tasks over 3 Hubs, six or more active task conversations: 69.3% of samples under the `allTasks`/`structuredClone` chain, 15.6% GC, 7.5% idle.
- Method: same SIGUSR1 inspector profile (`Profiler.start/stop`, 1 ms sampling), same attribution by inclusive samples under `snapshot -> scriptedSummaries` and `structuredClone`.
- Targets: at most 5% of samples under the snapshot clone chain, idle at least 50% under the same load.
- Deterministic offline checks (do not depend on load): zero Hub clones in a snapshot over a 150-task fixture; `allTaskViews()` over the maintainer-sized fixture (150 tasks, 1.5 MB per Hub) at most 5 ms; a full `snapshot()` at most 20 ms.
