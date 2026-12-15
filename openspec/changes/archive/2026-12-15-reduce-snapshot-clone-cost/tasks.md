# Tasks

## 1. Read-only task views in the repository

- [x] 1.1 Add `LocatedTaskView` (all fields `Readonly`), `allTaskViews()`, `findTaskView()`, `findTaskViewBySession()`, and a `revision()` token bumped by `changed()` in `src/host/hub-repository.ts`; keep the copying methods. Verify with repository tests: views return the stored objects, apply the same missing board/project rule as the copying methods, and `revision()` changes after every commit, import, and replacement path (`transact`, load, and the `hubs.set` at hub-repository.ts:549 and :669).
- [x] 1.2 Add `allViews()`, `viewByTask()`, `viewBySession()` to `TaskLocator` in `src/host/task-locator.ts`. Verify with a locator test that the views match `all()`, `byTask()`, and `bySession()` by value and that the copying methods still return detached copies.
- [x] 1.3 Add a test helper that deep-freezes the repository's stored state and a `structuredClone` call counter, in `tests/support`. Verify it throws on a write through a view and counts clones.

## 2. Snapshot path: scripted summaries

- [x] 2.1 Change `ScriptedSurfacePorts.all()` to read-only views and cache `summaries()` per `(revision, supervisor available)` in `src/host/scripted-surface.ts`, wired from `src/host/app.ts`. Verify with scripted-surface tests: output is byte-identical to the previous implementation for fixtures with every scripted phase, an unavailable supervisor, a saved-version change, and a held result; and the cache is reused when nothing changed.
- [x] 2.2 Add invalidation tests: changing `task.scripted`, `stageEntry`, `columnId`, the board's saved scripted stage, and supervisor availability each changes the next summary; an unrelated Hub commit may recompute but never returns stale data.
- [x] 2.3 Add the clone-count guard: a snapshot over a 150-task fixture (about 1.5 MB per Hub) performs zero Hub clones in the scripted summary path, runs over frozen stored state without throwing, and the whole `snapshot()` returns content equal to a snapshot from the previous implementation. Verify `snapshot()` stays at or below 20 ms and `allTaskViews()` at or below 5 ms on that fixture.

## 3. Read-only sweeps and the per-event lookup

- [x] 3.1 Migrate `ScriptedSurface.dispatch`, `ScriptedSupervisor` (`sync`, `wakeWaiting`, `sourceReferences`, and the reconcile read), and `ScriptedApprovalService` (`normalizeWaiting`, `waiting`) to views, re-resolving by id with the copying lookup before any action that retains or mutates a task. Verify with the existing scripted supervisor, approval, and handoff test suites passing unchanged plus a frozen-state run of each sweep.
- [x] 3.2 Migrate the `WorkspaceCoordinator` store port, `migrateScriptedCaptures`, and the project-relocation guards in `src/host/app.ts` (around lines 689, 2529, 2570, 2699) to views. Verify with workspace-coordinator, relocation, and scripted capture tests passing and a frozen-state run.
- [x] 3.3 Change `KanbanApp.observe`, `attentionChanged`, `sessionActivity`, the turn-advance and exceptional-turn lookup ports, `drainPending`, `finalizeDeferredStart`, and `assertExecutionContext` to read views, including the timer-driven turn-advance settle path. Verify with the existing turn-advance, exceptional-turn, held-message, and stage-instruction tests passing unchanged, a frozen-state run of an event burst from several task conversations, frozen-state coverage for those migrated lookups, and a test that an event from an unrelated conversation performs no Hub copy and no publication.

## 4. Snapshot cost measurement

- [x] 4.1 Add `SnapshotMetrics` (bounded ring of 256 samples, 30 s window: count, latest, max, p95, per-second) and `KanbanApp.snapshotMetrics()`, recorded around `snapshot()` in `src/host/app.ts` with no Hub copy and no I/O. Verify with a unit test of the window math and a test that metrics on or off yield the same snapshot.
- [x] 4.2 Document the profile procedure (SIGUSR1 inspector, `Profiler.start/stop`, attribution under `snapshot` and `structuredClone`) and the baseline in `docs/development/verification.md`. Verify with `pnpm run check` (documentation gate).

## 5. Integration and acceptance

- [x] 5.1 Run `pnpm run typecheck`, `pnpm run check`, and `pnpm test`. Verify all pass.
- [x] 5.2 Re-run the 30 s CPU profile on a running Host with six or more active task conversations using the same method as the baseline. Verify at most 5% of samples under the snapshot clone chain and at least 50% idle (baseline: 69.3% and 7.5%); record both figures. If a target is missed, report the measured result and the remaining top frames instead of waiving the check.

## Workflow follow-up

- Archive the change after code review and the acceptance measurement.
