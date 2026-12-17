# Proposal

## Why

A Hub's boards can be exported and imported today only as workflow configuration, in a 4 MB gzip document with no tasks, notes, conversations, attachments, or code. Someone who wants to back up a Hub, move it to another installation, or hand a working set of boards together with its history to another machine has to rebuild all of that by hand. The owner asked for the whole Hub to travel in one file, with a choice between "configuration only" and "configuration plus tasks" for each board.

## What Changes

- **BREAKING**: replace the gzip JSON export and import with one **ZIP archive**. The old `.json.gz` document is no longer read; importing one reports that the format is not supported.
- Export lets the person choose, per board, **Configuration only** or **Configuration and tasks**. The archive is produced as a stream, with no fixed size ceiling, and the dialog shows an estimated size per category (configuration, tasks, conversations, attachments, code) and warns that conversations travel unencrypted.
- A board exported with its tasks carries: the Hub's projects (by identity), every task with its notes and attachments, every conversation of the task including its subagents, the question state of those conversations (projections, drafts, revision requests, answer files), Coordination Plans with their entries and releases when every member board is also exported with tasks, the board's workflow revision history, schedule definitions, and one Git bundle per task branch.
- Export refuses while any selected task is active (running turn, subagent, background job, checkout operation, pending transition, scripted run, pending first start) and lists each task and the reason. It revalidates while reading and aborts without producing an archive if anything changed. A task whose checkout has uncommitted changes does not block the export: the dialog names the task and asks for confirmation, and those changes are not exported.
- Import reads the archive and shows the existing per-board plan (new, replace, copy, skip, blocked) plus a new **Map projects** step: projects whose identity the destination Hub already holds are linked automatically; for the rest the person picks a local folder to adopt or ignores the project's tasks, as the current import ignores what it cannot place.
- Import preserves every identifier. A task whose ID already exists in the destination is skipped and reported; nothing existing is overwritten or deleted. Imported tasks arrive without any running or pending execution state and with auto mode off. Conversations are restored without being resumed or messaged, and schedules arrive disabled.
- Import recreates each task's branch from its bundle and its worktree under the destination's worktree base path. A branch that already exists at another commit, or a bundle whose base commit is missing, never overwrites anything: the task is imported without a worktree and the result names the reason.
- Import applies what it can and reports each board, project, task, conversation, and branch outcome, as the current import does.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflow-transfer`: the document becomes a ZIP archive; export gains per-board levels, tasks and their data, the active-work refusal, the dirty-checkout confirmation, and a size estimate; import gains the project mapping step, task, conversation, branch, and worktree restoration, and archive safety rules; the 4 MB limit and the gzip format are removed.

The Boards section actions in `kanban-board` already open "the board selection" and "the file read" defined by `workflow-transfer`; those words stay accurate, so `kanban-board` needs no delta.

## Impact

- **Domain**: `src/domain/workflow-transfer/` gains the archive manifest and entry schemas, the export selection and level model, and the task import plan (ID collisions, project mapping, board remapping for copies, neutral task state).
- **Host**: `src/host/workflow-transfer/` replaces the gzip codec with a streaming ZIP writer and reader, an export collector (Hub record, attachments, sessions through `ctx.sessionPersistence`, question stores, revision logs, Git bundles), an activity gate, and an import applier that writes through the existing board writer, the attachment store, session persistence, and the worktree coordinator.
- **Protocol**: new read methods for the export preparation (validation, warnings, estimate) and the import read; two authenticated streaming HTTP routes (download and upload) beside the existing attachment route; the base64 transfer wire shapes and the 4 MB limit are removed from `src/remote.ts`.
- **Client**: export and import dialogs gain per-board level selection, estimate and warnings, the project mapping step, and progress and result views for large transfers; the browser file port streams instead of reading the file into memory.
- **Dependencies**: none added. A small ZIP64 writer and reader are built on `node:zlib` and `node:fs` because the available `fflate` library cannot write ZIP64 and would cap archives at 4 GiB. `git` is used through the existing executor for bundles.
- **Documentation**: `docs/user/workflows.md` and `docs/user/hubs-and-boards.md` describe the new transfer; `docs/user/git-worktrees.md` and `docs/user/task-files.md` link it where relevant.
- **Boundaries**: sharing bindings, credentials, scripted-step execution state, schedule run state, and uncommitted checkout changes are not exported.
