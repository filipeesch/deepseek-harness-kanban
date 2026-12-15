# Proposal

## Why

With six or more agents running, the whole Host becomes slow and opening a task conversation takes about ten seconds. A 30-second CPU profile of the running Host (31.5 s of samples, 152 tasks across 3 Hubs) shows 69.3% of the time in one plugin call chain: every Kanban snapshot calls `scriptedSummaries`, which calls `HubRepository.allTasks()`, which deep-clones the whole owning Hub (1.3 to 2.0 MB) once per task. That work also produces 15.6% garbage collection, leaves the Host main thread idle only 7.5% of the time, and is repeated for every Session event of every task conversation. The Host is a single process shared by every chat, so conversations, streams, and the DSH UI all wait behind it. WebSocket traffic (about 20 KB/s) and DSH Session persistence (about 1% of the profile) are not the cause.

## What Changes

- Task lookups that only read stop deep-cloning the owning Hub. The repository exposes read-only task references (Hub, board, project, task) that share the stored snapshot, and the existing mutating paths keep their detached copies.
- Scripted summaries for the published snapshot are computed from those read-only references and reused until the repository changes or the scripted supervisor becomes available or unavailable, instead of being rebuilt per snapshot.
- Whole-board sweeps (scripted supervisor and approval, workspace reconciliation, scripted capture migration, project relocation guards) and the per-event task lookup in `observe` use read-only references where they only read, and clone only the single task they must retain or mutate.
- Snapshot publication records its own duration and rate in the existing Host diagnostics so the cost can be compared before and after.
- No wire, schema, persisted data, UI, or DSH change. The published snapshot content, order, and fields stay identical.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `kanban-board`: publishing a board snapshot and reacting to a conversation event keep a bounded cost that does not grow with the number of tasks times the size of their Hub, and the scripted summaries in a snapshot stay exact for every change that can affect them.

## Impact

- Host: `src/host/hub-repository.ts`, `src/host/task-locator.ts`, `src/host/scripted-surface.ts`, `src/host/scripted-supervisor.ts`, `src/host/scripted-approval.ts`, `src/host/app.ts` (snapshot, `observe`, workspace and relocation sweeps).
- Tests: repository, locator, scripted surface, snapshot, and a clone-count guard.
- No client, wire contract, stored data, DSH patch, or new DSH release. Out of scope: DSH Session persistence and projection costs, host memory (RAM) growth, and machine-level load from other processes.
