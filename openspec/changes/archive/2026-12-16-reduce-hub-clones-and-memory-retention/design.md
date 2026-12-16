# Design

## Context

See `proposal.md` for the motivation. Verified in source at `cfbd73b` and in two CPU profiles of the running Host (plugin 0.55.0, 120 s, 1 ms sampling):

- Run 1 (9 agents, load 52-76): plugin frames 4.5% of the window; `findTaskBySession` 2.1% (guards `agent/pre-step` and `llm/stream`, `locateBySession` in the context injection, `resolveContext`).
- Run 2 (2 agents, load 270-300, active 45-member coordination plan in the Hub `default`, 140 tasks, 1.76-2.2 MB): plugin frames 8.7%; `structuredClone` under plugin frames 5.3%. `runCoordinationPlan` -> `pendingUserBusy` -> `TaskLocator.byTask` -> `HubRepository.findTask` copies the Hub, board, project, and task once per member per iteration (3.0%). `coordinationPass` and the Hub-skill eligibility facts copy every Hub through `HubRepository.list()`/`get()` on each repository change (~1.1 s). 36 main-thread runs of 100 ms or more are attributed to the plugin; the longest is 436 ms.
- The two runs are not comparable (agents, load, active plan). They are used for attribution; acceptance is measured against the thresholds in the specs, not as a before/after ratio.
- `HubRepository` already has copy-free readers (`findTaskView`, `findTaskViewBySession`, `allTaskViews`, `taskSummaries`, `hasTaskSession`, `locateMany`) from #127. `TaskLocator.viewByTask`/`viewBySession` expose them. Stored Hub objects are replaced wholesale on commit, never mutated in place; every write goes through `transact`, which clones the stored Hub into a draft.
- Facts reads: 382 projection reads in 121 s, 910 ms (0.75%), median 1.3 ms, max 12 ms. Presentation: `AttentionCoordinator.present()` costs 0.04 ms median (p99 1.2 ms) at 116 tasks and 156 sessions in an isolated probe.
- Memory (full heap snapshot of the Host at 2.46 GB, 2026-12-15 23:03): `HubTeamSkills` retains 204.7 MB, of which the `resolvedHubs` Map keyed by agent is 132.5 MB; the question store's `sessions` table retains 109.6 MB. On disk the question store holds 2,191 records (99.2 MB); `call` events (218,292, 23.9 MB) and `ptc-start` events (216,489, 44.5 MB) make up 68.4 MB, while only 154 `native-page`, 202 `ptc-page`, and 1 `revision-page` events exist.
- `HubTeamSkills.release()` returns early when the mount is already gone, and the mount's own cleanup removes `mounted` but not `resolvedHubs`. A probe reproduced one leaked entry per agent for the order scope-disposed then released.

## Goals / Non-Goals

**Goals:**

- No Hub copy on the agent step, model request, context injection, coordination, and eligibility paths.
- Remove the retained agent entries and the dead question events, with the stored format unchanged.
- Make both regressions detectable by a deterministic test and measurable on the running Host with the same method.

**Non-Goals:**

- DSH costs reached through the plugin: `policiesFor` -> `Session.create` (about 1.0%), projection `viewCell` validation (about 0.75%), process spawn (about 0.4%). They are out of scope and excluded from the acceptance measure below.
- A cache of conversation facts by revision, and any change to `AttentionCoordinator.ensurePresentation`: the measurements show no repeated work worth caching and no cost to remove.
- Any wire, schema, snapshot-content, or interface change. No UX Designer work.

## Decisions

### D1. Read-only views for read paths; copies only where a caller keeps or changes the value

Add `viewHub(hubId)` and `hubViews()` (sorted like `list()`, rebuilt when `changed()` runs) to `HubRepository`, returning the stored objects typed `Readonly`. Switch these read-only call sites to views: the execution guards (`taskFor` reads only `task.operation`), `registerTaskContextInjection` and `resolveContext` (task, board, Hub name), `registerStageNotice`, `registerScriptedHandoffInjection`, the held-message pre-step and its classification, `hub-skill-scope`, `conversation-access`, `stage-instruction-update`, `App.pendingUserBusy`, `coordinationPass`, `runCoordinationPlan`, the wake and halt delivery reads, `CoordinationPlans` read helpers, and the Hub lists in `src/index.ts` and `app.ts` that only read. The port interfaces that today say `LocatedTask` become `LocatedTaskView` where the consumer only reads. `TaskLocator.bySession/byTask/all` and `HubRepository.get/list/findTask*` keep returning detached copies for callers that retain or mutate a value, with a comment naming why. The task 2.3 audit records its decisions: `tools/plan-files.ts` reads only the card title through `taskContextView`, `inter-card-messaging.ts` and `advance-admission.ts` take `LocatedTaskView`, and the copy-based scope helpers in `tools/scope.ts` stay for deletion, transition, pause, and notes tools, which keep the resolved card across admission awaits and are not on the measured per-step hot path. Remaining detached uses and their reasons: `HubRepository.list/get/findTask/findTaskBySession/allTasks/findProject/findBoard` and `TaskLocator.byTask/bySession/all` serve write commands and callers that retain or mutate a value across a commit; `TaskLocator.project` returns stored references only to task creation, which reads them before its transaction.

Because stored state is replaced on commit, a view held across an `await` shows the state at the time of the read, not the new state. Every migrated site must either finish reading before the next `await` or re-read the view after it (the coordination loop already re-reads each iteration).

Alternatives considered:

- Make `findTask`/`findTaskBySession` copy-free: breaks callers that mutate or retain the result (supervisor owners keep the located value for a whole run). Rejected for risk; two contracts stay visible in the types.
- Cache the detached copy per repository revision: still allocates 2 MB per revision, still copies on every commit during activity, and leaves a stale mutable object in circulation. Rejected.
- Freeze stored state in production: deep walk on every commit. Rejected; tests freeze fixtures (D6).

### D2. The coordination loop keeps its semantics and its fact reads

`pendingUserBusy` reads `task.sessionIds` from a view and reads each session's facts through the uncached source exactly as today. The wake analysis is not monotone in the busy set (a busy in-progress member does not take a slot), so skipping members' fact reads or reusing results across the delivery re-check would change which cards wake. The per-wake re-check before delivery also stays. The fact reads cost 0.75% of the window in the profile, so this change removes the copies and leaves the reads for re-measurement. If a re-measurement shows the 45 reads per pass dominate, a follow-up can memoize per iteration with an equivalence test.

### D3. `HubTeamSkills` drops every per-agent record on every path

`release()` deletes `resolvedHubs` (and `mounted`) before any early return. The mount's cleanup effect deletes both. `dispose()` clears both. A `resolvedCount()` accessor mirrors `mountedCount()` for tests. A `WeakMap` was considered and rejected: it cannot be counted in a deterministic test, and the explicit deletes cover scope disposal, release, and dispose.

### D4. Compact the durable question projection by what a round needs

Add one pure function used by both `serializeEvents` and the startup compaction. A record containing a `revision-request` keeps every event, so revision evidence is kept whole and `lastTurnBefore` (the fallback that places a revision request in a record without turn starts) still sees every turn. Otherwise it keeps: every event other than `call` and `ptc-start`; the `call` or `ptc-start` events that a kept page or revision page names (`callId` for native and revision pages; `rootCallId` and the nested `callId` for `ptc-page` and `revision-ptc-page`); and every `call` of a turn with no later `end` for that turn. Calls of ended turns that no kept page names are dropped, so a conversation whose finished turns produced no question page holds no call events for them. A record with no events and no dismissal is removed instead of saved. The rule reads only the events it keeps or drops, never page content, and does not touch dismissed-turn handling (`serializeEvents` already prunes pages of dismissed turns before this step).

The result is recoverable: `prepareQuestions` replays the canonical history into the index on first use, so a dropped event can always be rebuilt. The compaction therefore needs equivalence only for what the rounds derive from the kept events, and the tests prove it with the existing oracle and equivalence suites plus new cases (revision, PTC nested calls, dismissed turns, call in flight, record without turn starts).

Startup compaction runs after the app is up, on a background lane: it lists stored session ids, then for each id enqueues a job on the existing per-conversation persist lane, loads the record, compacts it, writes it only when smaller (or removes it when empty), and yields to the event loop between records. It never deletes before a successful write, stops on abort, reports a failed record and continues, and each job's synchronous work is within the 50 ms budget (a record of the measured maximum, 1.9 MB, is compacted in the test). A record that the live index later rewrites goes through the same function, so the two cannot diverge.

Alternatives considered: leaving all events and pruning the `sessions` table in memory only (disk stays 99 MB and every load re-inflates); storing only pages (breaks the placement of PTC pages and the fallback turn lookup); dropping every call of ended turns even when a record has a revision request (breaks `lastTurnBefore` for legacy records and loses revision evidence, found by reading `buildRounds`).

### D5. Worker pool measured and not used

`ctx.workerPool` (`@deepseek-ai/dsh-worker-pool`) is a bounded worker-thread pool over a plugin-owned ESM worker module. Measured with the real Hub (140 tasks, 1.76 MB): `structuredClone` 2.15 ms median, 4.2 ms max; a `postMessage` round trip of the same object 4.45 ms (two copies); `JSON.parse` of the stored text 1.84 ms. Moving Hub work to a worker costs more than the copy it replaces and the copy is avoidable. The remaining plugin CPU work (`parseWorkflow`/YAML about 0.3% of the window, `parseHub` validation) runs synchronously inside `transact`/storage paths that cannot become asynchronous and is under 50 ms per unit. A worker would also need a second bundle entry in `scripts/build.mjs`. Revisit only if a measured synchronous unit exceeds 50 ms after this change.

### D6. Deterministic guards and acceptance

- Tests use the existing helpers (`freezeStoredState`, `countStructuredClones`, `isHubClone`) over a 150-task Hub with an active 45-member plan: zero Hub copies in the guards, the context injection, `pendingUserBusy`, and `coordinationPass`; a write through a view throws.
- The responsiveness lane gains the 45-member scenario (no Hub copy and no run of 50 ms or more in the pass).
- Acceptance on the running Host uses the same method as the baselines: `kill -USR1`, Profiler at 1 ms for 120 s, `process._debugEnd()`, port 9229 closed; record the number of active agents, the load, and the active plan size (at least 40 members). Measured values are compared with thresholds, not with run 1 or run 2:
  - `structuredClone` under plugin frames below 0.3% of the window.
  - `findTask`, `findTaskBySession`, `HubRepository.get`, and `HubRepository.list` each below 0.3%.
  - No main-thread run attributed to the plugin of 100 ms or more.
  - Plugin inclusive frames, excluding `policiesFor`, projection reads, and process spawn, below 2%. The literal "plugin frames below 2% inclusive" is not used because the excluded DSH work alone is about 2.2% of the window.
  - Event-loop delay p99 below 50 ms in each 10-second window.
- A full heap snapshot with the same method and comparable load: `HubTeamSkills` below 50 MB and the question store's `sessions` table below 40 MB (the question store as a whole below 60 MB). The snapshot freezes the Host for about 67-110 s, so the restart onto the new build and the snapshot each need the owner's authorization at that moment.

## Risks / Trade-offs

- [A call site mutates a view] -> The frozen-state tests run every migrated path; ports typed read-only; sites that retain or mutate keep copies.
- [A view held across an `await` goes stale] -> Re-read after awaits; listed per site in the tasks; the coordination loop re-reads each iteration.
- [Compaction changes a round] -> Equivalence tests on the oracle logs and new cases; the stored data is recoverable by replay; the rewrite writes before deleting and skips on error.
- [Compaction migration blocks the Host or races a live write] -> One record at a time on the per-conversation persist lane, yielding between records, each job inside the 50 ms budget.
- [The heap target is not met because other retainers hold the agent] -> The heap snapshot is repeated and the retainer path read; any retainer outside the plugin is recorded and handed to the DSH card instead of being worked around.
- [Run-to-run variance, because the load differs] -> Thresholds are absolute shares of the window and counts of runs, and the agent count, load, and plan size are recorded with each run.

## Migration Plan

Single release (version bump). No schema change: older and newer plugin versions read each other's question records, because compaction only removes events that replay restores. Rollback is reinstalling the previous version; compacted records keep loading and replay refills what is needed.
