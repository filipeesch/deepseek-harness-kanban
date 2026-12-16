## Why

A 120 s CPU profile of the running Host with plugin 0.55.0 shows that the Kanban plugin still copies whole Hubs on its hot paths: 5.3% of the window is `structuredClone` under plugin frames, the plugin owns every main-thread run of 100 ms or more (36 runs, longest 436 ms), and event-loop delay p99 reached 258 ms. The earlier snapshot-path change (#127) removed per-task copies from snapshots only. The plugin also retains memory it no longer needs: a Hub-skill bookkeeping map that keeps released agents alive and a question store that persists call events that never produced a page.

## What Changes

- Serve the hot read paths without copying a Hub: the agent execution guards (`agent/pre-step`, `llm/stream`), task-context resolution, the coordination wake and halt loop (including its per-member pending-work check), the Hub-skill eligibility facts, and the other read-only per-conversation lookups. They read the stored state through read-only views. Writes keep going through transactions, which keep their copy.
- Read each coordination member's pending-work facts once per pass instead of once per member per iteration where the result cannot change inside the iteration.
- Make `HubTeamSkills` release every per-conversation entry when a conversation's agent is disposed, in either order of mount cleanup and release, so a disposed agent is no longer retained.
- Persist the question projection compactly: drop call and nested-call events of finished turns that no question page refers to, remove a record that ends up empty, and compact the records already stored, in the background, without losing a round, a revision, or a dismissal.
- Add a deterministic guard that fails when a Hub copy returns to the hot paths, and extend the host responsiveness requirements and the verification guide with the acceptance method.
- Not changed: cached conversation-fact reads, presentation scheduling, the snapshot content, any wire or storage schema, any interface. A worker pool was measured and rejected (see `design.md`).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `host-responsiveness`: hot read paths do not copy a Hub; the plugin's retained memory is bounded and measurable.
- `structured-questions`: the durable question projection stores only the events that determine a round, and compaction never changes a round.
- `hub-team-skills`: releasing a conversation's Hub-skill provider leaves no per-conversation state behind.

## Impact

- Code: `src/host/hub-repository.ts`, `src/host/task-locator.ts`, `src/host/app.ts`, `src/host/coordination.ts`, `src/index.ts`, the read-only consumers of `TaskLocator` (`task-context`, `stage-notice`, `scripted-handoff`, `held-message-batch`, `hub-skill-scope`, `conversation-access`, `stage-instruction-update`, `tools/scope`, `tools/plan-files`), `src/host/hub-skills/mount.ts`, `src/host/question-storage.ts`, `src/questions/indexer.ts`.
- Stored data: question records shrink; the stored format is unchanged and older full records keep loading.
- Docs and release: `docs/development/verification.md`, `package.json` version bump (the installed artifact changes).
- Evidence (ignored, not committed): CPU profile baselines recorded under `.verification/perf-investigation/dsh-after-2026-12-15/`.
