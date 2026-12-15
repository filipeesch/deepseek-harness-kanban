# Design

## Context

Evidence (git-ignored): `.verification/explore-31f9e0a8/` in the main checkout (`SUMMARY.md`, `profile-*.cpuprofile`, `analysis-*.txt`, `streaks-baseline.txt`, `qi-baseline.json`, `proto-compare*.out.txt`, `cost-probe.out.txt`, `read-conversation-calls.json`, scripts `analyze.mjs`, `capture.mjs`, `window.sh`, `streaks.mjs`, and the prototype under `proto/src`), plus the earlier `.verification/perf-investigation/FINDINGS.md`. Starting revision: `06f6327` (#127), equal to `filipeesch/main`.

Baseline (real Host, PID 39671, plugin 0.54.3, Node 24.21, inspector attach, 30 s, 1 ms sampling; "busy streak" is a run of consecutive non-idle samples):

| Window | Longest busy streak | Busy | Notes |
|---|---|---|---|
| Owner freeze 2026-12-15 08:23 (reference profile) | 7,084 ms | 63.1% | 3 streaks over 500 ms; `projectTranscript` 56.5% inclusive; `placementOf` 24.4% self plus 21.2% in its closure |
| Idle, 2 active sessions (w1) | 158 ms | 4.9% | `sweepOwned` -> `execFileSync(ps -E)` 292 ms; `spawn` 352 ms; `sharingSignature` 30 ms |
| One `read_conversation` on a 23.5k-event log (w2) | 7,155 ms | 27.9% | call wall time 7,210 ms; `projectTranscript` 22.8% |

Offline, same code, real logs (`projectTranscript`, ms): 283 events 1; 2,060 events 20; 4,600 events 49; 8,492 events 104; 9,144 events 57; 13,813 events 164; 23,556 events 4,883 (7,885 admitted events; about 1.2 ms per admitted event at the end).

Caller: session `8be8754d` (preset `ptc`) made 41 reads between 08:14:52 and 08:23:45, one about every 7.2 s, `limit=50`, following `before` cursors over a 23.5k-event conversation. A burst on 2026-12-13 21:11-21:16 had 134 reads from 6+ sessions. Total: 255 reads in 72 h over 630 logs. The loop paces itself by blocking.

## Goals / Non-Goals

**Goals:** linear question projection with identical results; a bounded cost per `read_conversation` page; detect and cap runaway reads; remove the remaining synchronous plugin work seen on the idle Host; make a regression visible (event-loop delay, per-kind duration) and testable (deterministic lane); record an outcome for each investigation finding.

**Non-Goals:** moving computation to `worker_threads`; changing DSH; changing the wire, the stored projection, the UI, or tool result shapes; fixing browser render cost, Host RAM, or machine load.

## Decisions

### D1. Linear projection by indexing, not by a new algorithm
`buildRounds` keeps its rules (ownership by call and turn, nested-call ownership by root call, revision acceptance by response turn, completion by a later end). It replaces each `findLast`/`filter`/`some` scan with Maps built once per build: calls by `callId`, nested starts by `callId`, ends by `turn`, each list in `seq` order, plus a "last entry before `seq`" helper. Revision handling uses the same ends index and the turn-start list in order. `turnOfCall` and `serializeEvents` use the same indexes instead of `findLast` over the whole list. The prototype (scratch copy, product untouched) gave identical rounds and identical transcript records on real logs from 283 to 23,556 events.

Alternative rejected: an incremental round state machine. It would cut more work per event, but revisions, dismissals, and out-of-order replays make it a rewrite with a high equivalence risk, while indexing already meets the budget.

### D2. One rebuild per batch; incremental `apply` for inert events
Add `applyAll(sessionId, events)`: normalize every event, admit the new ones, rebuild once, emit once, return the admitted count. `foldRounds` and `prepareQuestions` use it (preserving `humanReply` collection, the forgotten-session check, and the replay-then-retire order in `prepareQuestions`).

`apply` keeps its contract (returns whether new information was admitted; replay duplicates are no-ops) and skips the rebuild only for kinds that cannot change an existing round when they arrive after every admitted event of that conversation: `call`, `ptc-start`, `human`, and `turn-start`. This needs a per-conversation maximum admitted `seq`; any event not above it, and any `native-page`, `ptc-page`, `revision-*`, `end`, dismissal, restore, load, or rollback, rebuilds in full. Such an event still returns `true` (so it is still persisted by `observe`) but does not advance the conversation's projection revision or notify subscribers, because the rounds did not change. This must be checked against the consumers of `revisionOf` and `subscribe` (`questionsFollow`, `onQuestionSurfaceChange`, attention derivation) so a feed never misses a state change. A `turn-start` is inert for rounds, but a later `revision-request` reads turn starts and calls when it is built, which is why the indexes are built per rebuild and not cached across events. The prototype took a full replay of the 23,556-event log from 4,638 ms to 39.5 ms with identical rounds. A property test (replay in order vs per-event `apply` vs batch vs a reference implementation of the previous algorithm, over generated logs including revisions, aborted turns, nested calls, dismissals, and shuffled arrival) guards the equivalence.

Open implementation point, decided by the property test and not by assumption: whether persisting an inert event is still needed. The stored projection includes `call`, `ptc-start`, `human`, and `turn-start` entries, so `observe` keeps scheduling persistence for them as today; only the rebuild and the revision bump are skipped.

### D3. `read_conversation`: projection reuse, caps, counters
A small bounded LRU (for example 8 targets) in the tool keeps, per target session, the last projection keyed by (observation cut, highest event `seq`, event count). Pages of one read share a cut, so only the first page projects; a log that grew has a different key and projects again. The cache holds projected records and rounds, not the event array, and is dropped on forget/deletion of the conversation. Authorization stays before the history read and after it (unchanged), and a refused or unauthorized call never fills the cache.

The page-read cap counts per caller conversation in a sliding 60-second window (60 page reads) and per target. The limit is far above normal use (the sessions that loop over a large history are the only ones that reach it once reads are fast) and refuses with a `READ_RATE_LIMITED` `KanbanError` whose message tells the agent to read only the newest page. Whole-record recovery reads with `record_seq` do not consume that page allowance and are bounded by a separate, much higher cap (2,000 recovery reads per caller per 60 seconds) with the same refusal-before-history behavior. Counters for the recent window are exposed through the diagnostic read. Refusals happen before the history read.

Alternative rejected: a streaming/paginated read from the log tail. The history port returns the whole event array and the cursor contract needs a stable cut over the full projection, so tail-only reads would change the cursor semantics.

### D4. Memoize the sharing signature by repository revision
`SnapshotAssembler` already bumps `revision` in `invalidateState` and caches state by it. Compute the signature once per revision and reuse it until the next bump, instead of hashing every workflow YAML per snapshot (67 ms and 49 ms observed).

### D5. Google Drive discovery out of the snapshot path
The snapshot calls the sharing view, which runs Drive discovery (107 ms observed, `runHostCommand` -> `addPreferences`). `GoogleDriveLocalDiscovery.roots()` already caches for 5 s but waits on a refresh when it expires. The change makes the snapshot path use the last result (stale-while-revalidate): an expired cache returns the last view and starts one background refresh, which invalidates the sharing view and publishes when it completes. The first call (no previous result) and the mount guard that needs a fresh proof keep waiting on a real read. The snapshot content is the same as before for a fresh result.

### D6. Asynchronous process-table reads
`createDarwinTable` (and the Linux table) run `ps` through `execFileSync` with a 5 s timeout, which blocks the event loop for the process listing (292 ms in a 30 s idle window). `ProcessTable` becomes asynchronous (`execFile` with the same timeout, buffer limit, and `LC_ALL=C`); `sweepOwned` already awaits between rounds. The ownership proof, the exclusion of the Host pid and its parent, and the result are unchanged. Windows and the delegated owner keep their current form unless they also block.

### D7. Event-loop delay and per-kind duration as a diagnostic
A module beside `snapshot-metrics.ts` wraps `perf_hooks.monitorEventLoopDelay` (resolution 10 ms, reset each reading window) and a bounded ring per work kind (`question-apply`, `transcript-project`, `snapshot`, `process-sweep`, `facts-read`) with count, latest, max, p95, and budget breaches over a 30 s window. `KanbanApp` exposes them next to `snapshotMetrics()`. Timers wrap only the existing calls; they hold no state copies and write nothing. `question-apply` and `transcript-project` time one synchronous slice; `snapshot`, `process-sweep`, and `facts-read` are wall-clock durations of whole operations that await storage, child processes, or host services, so their breaches include waiting time and are not proof of main-thread blocking. Event-loop delay p99 is the blocking signal. The budget (50 ms per synchronous slice; event-loop p99 under 50 ms with 6+ agents) is documented in `docs/development/verification.md`.

### D8. Worker threads are not adopted
Measured on the 23,556-event log: posting the parsed events to a worker costs 154 ms and `structuredClone` of the events 132 ms, against 7.7 ms to compute the corrected projection; a transferable Buffer costs 12 ms but the events are parsed objects owned by the DSH reader, so the plugin cannot receive a transferable. A worker would add a transfer cost larger than the computation, a second copy of the data in memory (Host RSS was already 3.3-4.7 GB), cancellation and ordering concerns, and, because the plugin may use only public DSH APIs, no access to the raw log bytes. Revisit only if a budget is exceeded after this change, and then for cold log reads in DSH, not for plugin projection.

### D9. Outcome of every investigation finding
- F1 `read_conversation`/`QuestionIndex`: corrected (D1-D3). Observe-path `apply`: corrected (D2).
- F2 snapshot Hub clones: corrected by #127; guarded by the existing clone-count test.
- F3 `sharingSignature`: corrected (D4). Drive discovery: corrected (D5). Attention fact reads (~97 ms in 30 s, re-read every 2 s): measured per kind (D7); no change unless it exceeds the budget in the post-change window, recorded either way.
- F3 DSH items (`renderToolsSdk` ~80 ms and system-prompt assembly ~110 ms per step, bash `spawn` ~300 ms, session decode ~250-290 ms, per-event `structuredClone` in `enqueueLive` and checkpoint): not in this repository; delivered as a diagnosis and a proposed DSH patch, separate from this change.
- F4 question projection records (28 files over 500 KB; serialize 1.1 ms, stringify 1.5 ms, clone 3.2 ms at 1.4 MB): measured, no action. Hub state clone (~3.5 MB per commit, 0-2 ms): measured, no action. Cold log read (347 ms decompress + 183 ms parse for 81 MB; p99 163 ms): DSH; no plugin action. DSH SQLite session index: not mounted in the web profile; no action.
- F5 browser render, Host memory, machine load: no evidence the plugin contributes; recorded with no action. The DSH-side lists above are recorded in the verification evidence, not in a product file.

## Risks / Trade-offs

- A round that changes after an inert event is a correctness risk. Mitigation: the inert set is small and only applies to strictly increasing `seq`; the property test compares with the previous algorithm; the fixture lane keeps the previous algorithm as an oracle.
- A stale Drive discovery can briefly show an old location. Mitigation: the refresh is published when it ends, and the mount guard keeps requiring a current proof before a write.
- The page-read cap can refuse a legitimate full-history read. Mitigation: the threshold is 60 page reads per minute, whole-record recovery is exempt and separately bounded, the error says how to read in fewer calls, and `limit` up to 50 stays available.
- Timer wrappers add overhead on hot paths. Mitigation: `performance.now()` only, bounded rings, and a test that measurement does not change output.

## Verification

1. Fixture lane (CI-safe, deterministic): a generated 23,556-event log with the proportions of the measured real log (about 119 turn starts, 1,547 calls, 6,062 nested starts, 21 question pages, 119 ends, 17 human messages, and filler events) and several active conversations. Assertions: transcript projection under 100 ms (baseline 4,883 ms), average per-event `apply` under 2 ms (baseline 1.18 ms at the tail but 4,638 ms for the replay), rounds and records identical to the previous algorithm kept in the test as an oracle.
2. Real Host, attached with the same method and the same scripts as the baseline (`kill -USR1`, 30 s, 1 ms sampling, `window.sh`, `analyze.mjs`, `streaks.mjs`, `sample <pid> 5`, machine context), without restarting the Host, then closing the inspector and confirming port 9229 no longer listens: (a) idle; (b) with 6+ active agents (the owner deferred this window to the post-change verification, because only 2 sessions were active during Explore); (c) one `read_conversation` over the 23.5k-event conversation. Acceptance: `projectTranscript`/`QuestionIndex` below 5% of samples; no plugin-attributable busy streak above 50 ms (baseline longest 7,084 ms); event-loop p99 below 50 ms in (b). Results are compared side by side with the baseline table and saved under `.verification/`.
3. Existing suites: `pnpm run check` and `pnpm run test:browser` unchanged.

## Open Questions

None blocking. Two implementation points are settled by tests, not by further approval: the exact inert-event set (D2) and whether the attention fact reads need a change (D9).