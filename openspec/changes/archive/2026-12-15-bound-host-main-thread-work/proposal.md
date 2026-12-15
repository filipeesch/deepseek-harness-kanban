# Proposal

## Why

Change `reduce-snapshot-clone-cost` removed the per-task Hub clone from snapshots, but the Host still freezes with several conversations active. A 30-second CPU profile of the real Host taken after that change (2026-12-15 08:23, PID 39671, 1 ms sampling) shows 56.5% of the time inside one synchronous call chain: the `read_conversation` tool handler calls `projectTranscript`, which folds the whole conversation log through `QuestionIndex.apply`, and every admitted event rebuilds the whole index (`rebuild` -> `buildRounds` -> `placementOf` with `findLast`/`some` scans). The cost is roughly quadratic: 4.9 s for a 23,556-event log, against 1 ms for 283 events. The longest uninterrupted busy streak in that window is 7,084 ms; three streaks exceed 500 ms.

The tool is not rare in practice. One agent session paged backward through a 23.5k-event conversation 41 times in 9 minutes (one call every ~7.2 s, `limit=50`), and each call re-folded the log, so the loop paced itself by blocking the Host. The same `QuestionIndex.apply` also runs for every event of every session in `observe`. A single `read_conversation` fired against the running Host during exploration blocked the main thread for 7,155 ms. Smaller synchronous costs remain on the idle Host (a synchronous `ps` call every sweep, a full hash of every workflow document per snapshot, a Drive discovery inside the snapshot path), and nothing detects a regression without a manual profile.

## What Changes

- The question projection becomes linear: round building uses indexes by call and turn instead of repeated scans, a replayed log is admitted with one rebuild per batch, and live `apply` of events that cannot change any round skips the rebuild. Rounds, anchors, ordering, and the stored projection stay identical.
- `read_conversation` and startup replay use the batch path, and the tool keeps a small cache of projected transcripts so paging through one conversation does not re-fold the log for every page. Calls by one conversation are capped, counted per caller and target, and guided toward reading only the newest page.
- Snapshot assembly memoizes the sharing signature by repository revision and serves the last known Google Drive discovery while it refreshes, so neither runs inside a snapshot.
- The scripted-process sweep stops spawning `ps` synchronously on the main thread.
- The Host records event-loop delay and the duration of each kind of plugin work, exposes them with the existing snapshot diagnostics, and a deterministic fixture lane (a 23,556-event log plus several active conversations) fails when the budgets are exceeded.
- Every finding of the performance investigation gets a recorded outcome: corrected here, measured with no action, or forwarded to DSH as a separate diagnosis and proposed patch.
- Decision recorded: pure computation stays on the Host main thread. A `worker_threads` projection was measured to cost more (154 ms to post the parsed events) than the corrected computation (7.7 ms).
- No wire, schema, persisted data, UI, or DSH change.

## Capabilities

### New Capabilities

- `host-responsiveness`: the main-thread time budget for plugin work, the diagnostic that exposes event-loop delay and per-kind work duration, and the deterministic lane that keeps both honest.

### Modified Capabilities

- `structured-questions`: the question projection keeps a bounded cost per conversation event and per replay, with unchanged results.
- `task-conversations`: reading a conversation keeps a bounded cost independent of log length per page, reuses a projection across pages of one read, caps runaway repeated reads, and guides agents to the newest page.

## Impact

- Host: `src/questions/indexer.ts`, `src/domain/transcript.ts`, `src/host/tools/conversation.ts`, `src/host/app.ts` (`prepareQuestions`, `observe`, diagnostics), `src/host/snapshot-assembler.ts`, `src/host/sharing/google-drive-local/discovery.ts`, `src/host/scripted/process/darwin.ts` (and the sibling platform tables), a new work-duration and event-loop module beside `src/host/snapshot-metrics.ts`.
- Guidance and docs: `presets/skills/kanban-project-orchestration/SKILL.md`, `presets/skills/kanban-workflow-design/references/conversation-reads.md`, `docs/user/agent-tools.md`, `docs/development/verification.md`.
- Tests: indexer equivalence and property tests, the large-log fixture lane, tool cache and cap tests, assembler and discovery tests.
- Out of scope: DSH Session persistence, cold log decode (347 ms decompression + 183 ms parse for an 81 MB log), `renderToolsSdk`, system-prompt assembly, bash `spawn`, and per-event `structuredClone` in DSH. They get a diagnosis and a proposed DSH patch, not a change here. Browser rendering, Host RAM, and machine load from other processes are recorded with no action unless a later measurement shows the plugin contributing.
