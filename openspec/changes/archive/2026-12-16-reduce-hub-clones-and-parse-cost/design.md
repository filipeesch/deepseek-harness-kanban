# Design

## Context

See `proposal.md` for the motivation. Verified in source at `6699fdda` and in the 120 s Host profile named in the card (plugin 0.58.0, load average 43 to 56, main thread 76.5% idle, 121,083 ms window). The profile file is not committed. Attribution from its call tree:

- `structuredClone` under plugin frames: 1,250 ms. `findTask` copies the Hub, board, project, and task: 565 ms, of which 181 ms come from `worktreeDefault` through `locatedTask`, about 220 ms from `RepositoryWorktreeStore.locate` and `transactTask`, and about 40 ms from the stage-instruction admission. `snapshot` > `list` in `assemble`: 179 ms. `HubRepository.get` in the sharing views: 98 ms. `persistHub` plus `saveHub`: 246 ms (two copies). The transaction's working copy in `transact`: 90 ms.
- `parseWorkflow`: 313 ms, only from `parseHub`: the board schema transform `restoreLegacyStageDescriptions` (162 ms) and the `canonicalWorkflow` comparison in the Hub invariant check (151 ms). Both parse the same `workflowYaml` of each board on every Hub parse, and a Hub is parsed on every transaction commit and on load.
- `projections` (587 ms) and `tick` (525 ms) are dominated by DSH code: `session-projection` snapshots, `cordis` context shadows, and `zod` validation under `ctx.sessionController.projections`. Plugin self time under them is a few milliseconds.
- Synchronous file I/O in production code is limited to `scripted/lifetime.ts` and the guard process; neither is on the profiled path. The plugin uses no `worker_threads`.
- `KvTable.put` in the storage domain keeps the value it receives as the record and its records are documented as plain immutable data; it makes no defensive copy. `DomainHubStorage.saveHub` today copies the Hub again before `put`.
- The stored Hub objects are replaced wholesale on commit (`this.hubs.set(hubId, next)`), never mutated in place. A view read before an `await` is therefore a consistent snapshot of that moment.
- Comparison method. Elapsed milliseconds varied with machine load (43 to 150) across the profiles of this and the previous card, so acceptance here uses counts: copies by `structuredClone` spy, parses by a call counter, and a CPU figure from `process.cpuUsage()` deltas around a fixed, deterministic operation sequence, recorded as user plus system microseconds per operation. The numbers are recorded under the ignored `.verification/` directory, never committed.

## Goals / Non-Goals

**Goals:**

- No Hub copy in the read-only task lookups listed in the proposal, in the snapshot assembly, and in the sharing views.
- One copy per Hub write.
- At most one parse per distinct workflow text across Hub parses.
- Each remaining item is accepted only if its measured count or CPU figure improves; an item that would gain under 0.2 pp of the thread by the profile numbers, or that adds an integrity risk, is recorded as discarded with its number and not implemented.

**Non-Goals:**

- The 120 s production profile with the new build. It is outside this change; no result of it is claimed.
- A copy-on-write transaction (the 90 ms working copy stays).
- Moving the Hub write, the parse, or the projections to a worker thread; changing the reconcile interval; any storage, wire, or snapshot-content change.

## Decisions

### D1. Read-only lookups by id use the stored views; the copy stays where the value is mutated or kept

`TaskLocator.viewByTask` and `HubRepository.findTaskView` already exist. Each call site is classified by reading it:

- Migrate (reads only, or needs only the Hub id, and finishes before the next `await` or re-reads after it): `app.ts` `repairInterruptedTransition` (reads once, writes inside `transact`), `reconcileTaskInstructionPending`, `reconcileFirstStart`, `worktreeDefaultsFor`, `readTaskAttachment`, the attachment reconcile near line 2001, `retireInstructionEntry`, `finalizeHeldMessages`, the first-start settle loop, `existingConversation` in the stage-instruction wiring, `exceptionalTransitionArmed`, the coordination release reads, and `locatedTask` where its result is only read. `requireTask` of `tools/scope.ts` for read-only tools (`list_notes`, `get_card`-style reads, transition listing) gets a view variant. `RepositoryWorktreeStore.locate` returns views (its consumers `read`, `hubAfter`, and the failure path read only), and `transactTask` resolves only the Hub id through a view. `createScriptedRouter` takes `LocatedTaskView` for `holdInput` and `sameContext`; the transaction body keeps building its own value from the draft.
- Keep the copy: `scope.ts` helpers that write tools use across an admission await (`requireTaskTarget`, `requireNamedTask`, `requireOwnTask`), the scripted supervisor and approval ports (`locate` at `app.ts` lines 329 and 486, documented as detached), and every `locatedTask` caller that keeps the located value across an `await` followed by a decision on it. Each kept copy gets a comment naming why. The decision per site is recorded in the test name or in a short comment.
- A `locatedTask` caller that awaits and then acts on the old read is a stale-view risk. Such a caller either re-reads after the await or keeps the copy; none is migrated on the strength of "it only reads".

Alternatives: making `findTask` copy-free (breaks the supervisor and mutating callers; rejected); caching the detached copy per revision (still allocates a multi-megabyte object per commit and leaves a stale mutable object in circulation; rejected).

### D2. Settings are read from the settings view

`RepositoryWorktreeStore.worktreeBasePath` and `worktreeDefaultsFor` read `hubs.settingsView().worktreeBasePath` instead of `hubs.snapshot().settings`, which copies every Hub for one string.

### D3. The public snapshot is a projection that shares unchanged objects

`publicKanbanState` exists only to remove `task.scripted`. The assembler builds the state with the Hub views: for each Hub, a shallow object copy of the Hub whose `tasks` array is rebuilt, keeping the stored task object when it has no `scripted` control and using a shallow copy without it when it has. Boards, projects, notes, coordination, and schedules are shared by reference. The state is cached by revision as today. Because a snapshot leaves the process through remote serialization and stored objects are replaced on commit, sharing is safe as long as nothing writes into the shared graph; the frozen-state tests run the assembly and the consumers of the state to prove it. `HubRepository.snapshot()` keeps its detached-copy contract for other callers. `SharingService.views`/`view`/`publishedHubs` use `viewHub`; `buildSharingView` takes the Hub as read-only.

Alternative: keep the copy and delete `scripted` from it (the current code). Discarded as the baseline: it is 179 ms and 98 ms of the profile. The shallow projection costs one array allocation per Hub and one object per scripted task.

### D4. One copy per Hub write, in the repository

`persistHub` keeps its `structuredClone(hub)` because the repository then keeps `next` in `this.hubs` and hands the clone to storage, so the storage domain's record can never alias the repository's live object. `DomainHubStorage.saveHub` stops copying: it passes the state it was given to `put`. `loadAll` keeps its copies (read once at startup). The `HubStorage` port documents that `saveHub` owns the object it receives. The startup repair write in `HubRepository.open` keeps its single copy for the same reason.

Not chosen: zero copies, sharing `next` with the storage domain. It saves another 120 ms but makes the persisted record and the live state the same object, and the only protection would be the convention that nobody mutates a stored Hub, which is not enforced in production. The decision is kept narrow on purpose: integrity before the last 0.1 pp.

Ordering and durability are unchanged: the write still runs inside `mutate`, before `this.hubs.set`.

### D5. Parse results are remembered by workflow text, as immutable derived values

`parseWorkflow` returns a mutable object and has more than sixty callers, several of which keep and change it. It is not memoized as a function. A module in `src/domain` offers `parsedWorkflowFacts(yaml)` that parses once per distinct text and caches a frozen record: the canonical form (`canonicalWorkflow`) as a string, the authored stage descriptions as a `Map` of id to description, or the error message when parsing fails. `restoreLegacyStageDescriptions` and the invariant check in `hub-schema.ts` (and the equivalent in `schema.ts`) read these facts instead of calling `parseWorkflow`. They return the same values and the same errors as before. The cache is a least-recently-used map bounded by entry count and by total text length, so a Hub with many large boards cannot grow it without limit. A change of text is a different key, so no invalidation exists.

Measured gain to confirm in task 4.2: parses per Hub parse drop from two per board to at most one per distinct text across the process lifetime; CPU per Hub parse is recorded before and after with `process.cpuUsage()`.

Alternatives: memoize `parseWorkflow` and clone on a hit (the clone competes with the parse cost for small documents and risks alias for large ones; rejected); parse once at load and store on the Board (changes the stored shape; rejected); a worker thread (the AGENTS.md rule requires measuring the transfer first; a cache hit costs microseconds and a transfer of the parsed object costs a structured clone, so a worker can only add cost; discarded without implementation).

### D6. Conversation-facts projection: count first

`createNativeSessionFacts.read` calls `projections()` even when a live fold exists. The reconcile tick invalidates and re-reads every active conversation each interval, in batches of four. The profile shows time, not calls, and the time is inside DSH. A deterministic test counts `projections()` calls per tick for N active conversations with no new events. If it shows reads of unchanged conversations that the live fold or a revision check can answer without losing a change, the read is skipped for those and the test pins the new count. If it does not, the item is closed as discarded with the count, and the cost is recorded as DSH-owned. Changing the reconcile interval is excluded because it changes visible attention latency.

### D7. Guards and measurement

- Use the existing helpers (`freezeStoredState`, `countStructuredClones`, `isHubClone`) over a 150-task Hub with scripted tasks: zero Hub copies in the listed lookups, the assembly, and the sharing views; exactly one Hub copy per `transact` commit, not counting the working copy; a spy on the parser proves at most one parse per distinct text.
- The deterministic lane (`tests/host/host-responsiveness-lane.test.ts`) gains the count-based assertions and no elapsed-time threshold.
- A probe script run before and after the change (kept out of the repository, results in `.verification/`) records, for a fixed sequence of operations on a 150-task Hub, the clone count, the parse count, and `process.cpuUsage()` user plus system microseconds per operation, with the load average noted. Elapsed time is printed for information and never decides an item.

## Discarded candidates (decided before implementation)

| Candidate | Number | Decision |
|---|---|---|
| `async` in place of synchronous code | The cost is CPU in memory (clones, parse, projection); the only `*Sync` file calls are off the profiled path | Nothing to change |
| Worker thread for `parseWorkflow` | 313 ms in the profile, removed by the cache; a transfer copies the parsed object | Not implemented; revisit only if the cache leaves it above 0.2 pp |
| Worker thread for the Hub write | 246 ms for two copies; ordering and durability risk | Out of scope |
| Worker thread for `projections` and `tick` | 587 and 525 ms; needs live Hub state across threads | Not implemented; cost sits in DSH |
| Copy-on-write transaction working copy | about 90 ms (0.07 pp) | Below 0.2 pp; kept |
| Zero copies on write (shared record) | about 120 ms more | Integrity risk; kept one copy |

## Measured results

Probe on a 150-task Hub with six boards (counts per operation; the load average differed between runs, 14 before and 110 after, so only the copy and parse columns are the evidence and the CPU column is load-skewed support, not a verdict):

| Operation | Hub copies | All copies | Parses | CPU per operation (µs, load-skewed) |
|---|---|---|---|---|
| Worktree default | 3 -> 0 | 9 -> 0 | 0 -> 0 | 3,231 -> 123 |
| Transaction commit | 3 -> 3 | 4 -> 4 | 12 -> 0 | 7,869 -> 7,392 |
| Commit then snapshot | 4 -> 3 | 5 -> 4 | 12 -> 0 | 8,860 -> 5,939 |
| Copying task lookup (kept) | 1 -> 1 | 4 -> 4 | 0 -> 0 | 492 -> 850 |

Notes: the commit still shows three Hub copies in the probe because the probe's storage is the in-memory test storage, which copies what it saves; with the production adapter (no second copy) a commit is the transaction's working copy plus the one persisted copy, which `tests/host/hub-copy-and-parse-cost.test.ts` asserts with a storage that keeps the object it receives and with the real adapter. The snapshot after a commit shows 3, not 0, for the same reason plus the commit's own copies; a snapshot alone makes none (asserted). The copying lookup is unchanged on purpose.

## Discarded after measurement

- Conversation-facts reads (D6): with 10 conversations of which 3 are running, a reconcile tick reads exactly the 3 running ones and no idle one (asserted by count). The plugin makes no avoidable read; the 587 ms of `projections` sit in DSH code under each read. Closed without a code change. Reducing the reconcile interval would change attention latency and is excluded.
- Moving `parseWorkflow` to a worker: not implemented. After the cache, a Hub parse reads each distinct text once, and a transfer of the parsed object would cost a structured clone.

## Risks / Trade-offs

- [A migrated site writes through a view] -> Read-only types on the new ports, and the frozen-state tests run each migrated path.
- [A view held across an `await` shows old state] -> Each site re-reads after an await or keeps the copy; the stale-context refusal in stage-instruction admission and scripted routing has a test.
- [The shared snapshot graph is written by a consumer] -> Frozen stored state in tests; the snapshot leaves the process by serialization; `snapshot()` keeps its detached contract for others.
- [The parse cache returns a different result than a fresh parse] -> Equivalence test over every workflow fixture of the repository, including invalid documents; the cache stores only derived immutable values.
- [The cache grows] -> Bounded by entry count and total text length; a test parses more texts than the bound.
- [CPU figures vary] -> Compare counts first; CPU deltas are recorded with the load and used only as supporting evidence.

## Migration Plan

Single release with a version bump. No stored-data or wire change: the persisted Hub record is identical, so older and newer plugin versions read each other's records. Rollback is reinstalling the previous version.
