# Design

## Context

See [proposal.md](proposal.md) for motivation and [specs/workflow-transfer/spec.md](specs/workflow-transfer/spec.md) for the behavior contract.

Today a transfer is one gzip JSON document of at most 4 MB. `exportBoards` and `analyzeTransfer` are synchronous, the document travels as base64 inside a remote call, and the import writes through `BoardAdministration`. The Hub is one record (`HubState`: projects, boards, tasks, notes, schedules, coordination) in the `kanban_hubs` domain. Everything else a task owns lives elsewhere:

| Data | Where it lives |
| --- | --- |
| Attachment bytes | `<profile>/kanban-private/attachments/<taskId>/` (`TaskAttachmentStore`) |
| Answer files | `<profile>/kanban-private/answer-files/<session>/` |
| Question projections, drafts, revision requests | `kanban_questions`, `kanban_question_drafts`, `kanban_question_revisions` domains |
| Workflow revision history | `kanban_revisions` domain, one record per board |
| Conversations | DSH session persistence (`ctx.sessionPersistence`: `stat`, `open(id,'read')`, `create`), including subagents linked by `parentSession` |
| Branch and checkout | The project's Git repository and the task's worktree |

The host already registers authenticated Fetch routes for attachment downloads (`registerTaskAttachmentRoute`). A route can declare `requestBody: 'streaming'`, which delivers the body with backpressure and no aggregate cap. The project forbids synchronous I/O and long synchronous work in request paths and sets a 50 ms budget for one synchronous unit.

Project identity already exists: a project carries a `projectKey` and optionally a `publishedKey`, a received identity unknown to the Hub becomes a published placeholder, and the Hub schema refuses a task owned by a placeholder.

## Goals / Non-Goals

**Goals:**

- Keep memory bounded by one entry, not by the archive.
- Keep every existing write owner: boards through `BoardAdministration`, attachments through the attachment store, worktrees through the worktree coordinator, so no second writer is introduced.
- Make the activity check and the revalidation share one definition of "active".
- Keep import non-destructive: it only adds.

**Non-Goals:**

- Encrypting the archive, signing it, or exporting from a Hub that is being written during a read beyond the revalidation described below.
- Transporting sharing bindings, credentials, scripted execution state, schedule run state, or uncommitted checkout changes.
- Resuming imported conversations or recreating running work.
- Importing a gzip workflow export.
- Merging two tasks with the same identifier.

## Decisions

### A small in-house ZIP64 writer and reader over node:zlib

A ZIP that has no size ceiling needs ZIP64: 32-bit sizes and offsets cap an archive at 4 GiB. The `fflate` library that the DSH importer uses reads ZIP64 headers but its writer does not produce them, so it cannot meet the "no fixed ceiling" requirement. The design therefore adds **no dependency** and implements the small subset of ZIP the feature needs on `node:zlib` and `node:fs`:

- **Writer**: entries are written one after another to a Node `Readable` that backs the HTTP response. Each entry uses a data descriptor with ZIP64 sizes, `zlib.createDeflateRaw` for JSON and stored for binary payloads, and `zlib.crc32(chunk, running)` (available on the supported Node 24) for the checksum, so memory stays at one chunk. The central directory and the ZIP64 end records are written last.
- **Reader**: the upload is stored to a temporary file first (see Transport), so the reader can seek: it reads the end-of-central-directory and ZIP64 locator records, validates every central entry (names, duplicates, declared sizes against the per-entry bound), then streams one entry at a time through `zlib.createInflateRaw` with an inflation counter that aborts at the declared size. It rejects encrypted entries, multi-disk archives, and compression methods other than stored and deflate.

Alternatives rejected: `fflate` (no ZIP64 writer, so a hidden 4 GiB ceiling), building the archive in memory (breaks the bound), tar (the owner asked for a ZIP), and a system `zip` binary (not guaranteed to exist and unavailable to a sandboxed host). The cost of the chosen path is owning roughly two hundred lines of format code, contained in one module and verified against independent readers: the tests write archives that Python's `zipfile` and `unzip -t` read back, and read archives those tools wrote.

Manifest placement: the manifest is the **first** entry, so an import can plan from it, and a trailing `done.json` entry carries counts and a digest of the entry list; an archive missing the trailer is treated as incomplete, which is how an aborted export is made unusable.

### Archive layout

```
manifest.json                      format, version, hub name, boards[{name,yaml,level,...}], options, advisories
projects.json                      identities and display facts of the projects the tasks need
hub/schedules.json                 schedule definitions (imported disabled)
hub/coordination.json              plans, entries, releases (only when every member board is included)
boards/<boardId>/revisions.json    revision log
tasks/<taskId>/task.json           task record, notes, history
tasks/<taskId>/attachments/<id>    attachment bytes, name in task.json
tasks/<taskId>/sessions/<sid>.jsonl   session header, events, end marker (JSON Lines)
tasks/<taskId>/questions/<sid>.json projections, drafts, revisions
tasks/<taskId>/answers/<sid>/<file> answer files
tasks/<taskId>/branch.bundle       git bundle of the task branch
done.json                          trailer
```

A board exported as configuration only has only its manifest entry, which keeps those archives reproducible byte for byte: entries are written in a fixed order, with a fixed timestamp and no host-specific fields.

### Sessions are copied through the public persistence API

Export reads each session with `ctx.sessionPersistence.open(id,'read')` and streams its events in pages (`read(offset,length)`) into JSON Lines inside the archive, together with the header. Import creates the session with `create(header, ...)` and appends the pages, then attaches it to the workspace of the task's project. Reading the on-disk `session.v4.jsonl.zstd` file directly was rejected: it couples the archive to a private storage format and bypasses format migration. The stored header's `cwd` is rewritten to the recreated checkout, or to the project folder when the task has no worktree; the event log is not rewritten, so a conversation shows its original history.

Subagents are found through each session's `parentSession` chain (the same topology scan used for deletions), recursively, and recorded in the task's session list with their lineage so import restores the tree.

The synchronous work is cut by size, not by count: a page of 500 events can hold tens of megabytes when each event is a large tool result, so both loops return to the event loop after about 256 KiB of serialized or parsed text (`SESSION_YIELD_BYTES`). A line of a session log is capped at 64 MiB and the pending text is scanned only for the new chunk, so a log with no newline is refused in bounded time instead of rescanned. Each slice is reported to the `transfer-export` and `transfer-import` work kinds.

### One activity definition for the gate and the revalidation

A task is active when any of these holds: a turn, subagent, job, or schedule family in the conversation idle report; a checkout operation; a pending transition; a scripted execution; a pending first start; an unsettled held message batch. The gate evaluates the definition for every selected task and lists failures. During the read, before and after each task's sessions are read, the exporter compares the Hub revision of the task, the session event counts from `stat`, and the active predicate; any change aborts the stream with an error and no trailer. The trailer is what makes an aborted download unusable on import.

This is a best-effort consistency check, not a lock: a turn can begin between reads. The check closes the realistic window (the owner pressed Export while nothing ran) and fails closed otherwise.

### Branches travel as Git bundles, worktrees are recreated by the existing coordinator

For each task with a branch, the exporter runs `git bundle create - <branch> --not <base>` through the existing Git executor with a streamed stdout, where the base is the project's default branch. When the base cannot be resolved the bundle is full. Import verifies the bundle with `git bundle verify` against the destination repository before touching anything, then `git fetch <bundle> <branch>:<branch>` only when the branch does not exist. An existing branch at the same commit is reused; at another commit the task is imported without a worktree and nothing moves. The worktree is then created through the worktree coordinator in the `existing` mode at the path the destination's `worktreeBasePath` derives, so path safety, journaling, and workspace registration stay with the owner. Alternatives rejected: pushing branches to a remote (requires network and credentials), exporting a patch of the working tree (fragile on a diverged branch, and uncommitted changes are explicitly out of scope), and giving a divergent branch a new name (silently changes the task's recorded branch).

### Projects map by identity, with an explicit adopt-or-ignore choice

The manifest lists each project by its published identity and its display name. Reading compares against the destination's projects by identity. Unmatched projects are presented with an adopt-from-folder action, which reuses the existing project registration and Git-association validation, and an ignore action. Mapping is part of the read result and its decisions travel back with the apply request, as the board settlements do. The apply never registers a project the person did not choose.

### Import ordering and independence

Order inside one apply: projects (registrations), boards (through `BoardAdministration`), board revision logs, tasks, notes, attachments, sessions, question state, branches and worktrees, schedules, plans. Each task is its own unit: it is written to the Hub in one transaction with its notes, then its files and sessions are written, then its branch. A failure rolls back that task's own writes where they exist (a task whose sessions fail to restore is removed together with the sessions already written for it, because it has no existing state to preserve) and records the reason; other tasks continue. A task whose identifier exists is skipped before anything is written for it.

Plans are applied last and only when every member was imported or already existed, because a plan naming a missing member violates the Hub schema.

### Neutral task state is produced by one normalizer

A pure function turns an archived task into an importable one: it clears `operation`, `pendingTransition`, `instructionPending`, `instructionUpdate`, `firstStart`, `deferredFirstStart`, `heldEntry`, `scripted`, `scriptedHandoff`, `recordedTransition`, `worktree`, `worktreeWorkspaceId` and disables `autoMode`, moves live conversations to `closedSessionIds`, and keeps history, notes, attachments, stage, and position. `effectiveCwd` is recomputed after the checkout step. One function keeps the rule testable and reviewable.

### Transport: two authenticated routes and a preparation call

`GET /api/kanban/hub-export?...` streams the archive; `POST /api/kanban/hub-import` with `requestBody: 'streaming'` stores the upload into a temporary file under the plugin's private directory (so the read, the mapping, and the apply can be separate steps without holding the file in memory) and returns an upload token. Typert methods keep the small, validated parts: `hub.transfer.prepare` (selection validation, active-task list, dirty checkouts, estimates, plan omissions), `hub.transfer.read` (plan from an upload token), `hub.transfer.import` (decisions: board settlements, project mapping, with the upload token), and `hub.transfer.discard` (delete the temporary upload), with `hub.transfer.progress` for a polled progress read. A temporary upload is removed after apply, on discard, and by a startup sweep of files older than a day. Reading the manifest uses only the first entry, so reading does not scan the whole file; the entry list is validated from the central directory before apply.

Long operations report progress through an operation record the dialog polls (entries and bytes done), so a multi-gigabyte transfer is not a silent wait.

### The estimate is computed, not read from a single value

Estimates sum stored sizes: attachment bytes from the task records, session sizes from `stat`'s `sizeBytes`, bundle sizes from `git count-objects` and `rev-list` on the branch range, and a JSON estimate for task records. It is labelled approximate; the archive may be smaller because of compression.

### Client

The file port gains `download(url)` using the browser's own navigation to the authenticated route (so the browser streams to disk and nothing is buffered in the page) and `upload(file)` using `fetch` with the file as the body (a streamed body, with a progress callback from `XMLHttpRequest` where upload progress is needed). The dialogs keep their file-port seam so tests use a fake. The dialog grows a per-board level control, an estimate with category toggles, the warning and confirmation, the active-task refusal list, the dirty-checkout confirmation, the project mapping step, and a result view.

## Risks / Trade-offs

**An export can still race a turn that starts after the final check** → The revalidation fails closed on any change it can observe and the trailer is absent from an aborted archive; the guarantee is stated as best effort in the user documentation.

**Conversations carry secrets in clear** → The estimate step warns before the person confirms and the documentation repeats it; encryption is a later, separate change.

**A large session or bundle can occupy the main thread** → Reads are paged and yield between pages; Git bundles stream from a child process; ZIP deflate runs on the zlib thread pool and the writer moves one bounded chunk at a time. A measurement task records the longest synchronous unit against the 50 ms budget.

**Disk exhaustion while uploading** → The upload is rejected when the free space on the plugin directory is below the declared size plus a margin, and a failed upload removes its partial file.

**A bundle can contain objects the destination does not want** → The bundle is verified and fetched only into a branch that does not yet exist; nothing is checked out until the worktree step.

**Session API drift between DSH versions** → Sessions are written only through the public persistence service, and the archive records the session format version; import refuses a session whose version the destination cannot read, reporting that conversation without failing the task.

**A copy of an existing board imports its tasks under a new board but the same task identifiers** → A task whose identifier exists is skipped, so importing tasks into a copy only works for tasks that do not already exist, which is the documented "never overwrite" rule.

**An archive is untrusted input to Git** → A branch name or commit id read from an archive is never an argument to Git until it has passed two checks: the record is refused at read when the name starts with a dash, contains a character Git does not allow or is not a 40 to 64 digit hex id, and `restoreBranch` checks again, asks `git check-ref-format`, and creates the branch with `git update-ref refs/heads/<name> <id> ''` so neither value can be read as an option or an expression and an existing branch cannot be moved.

**A failed restore leaves conversations behind** → The host API cannot delete a conversation, so a task that fails while its conversations are restored is removed from the Hub and the files it wrote are removed, but the logs already written stay. The failure names every conversation it started, says the last may be incomplete, and states that importing again leaves them as they are; the retry imports the task without them. Restoring each log under a temporary identifier and renaming it was rejected, because the persistence API has no rename.

**An archive can declare more than the disk holds** → The sizes in the central directory are summed against the free space, with a reserve, before the first write, and a chunked upload with no declared length is watched as it arrives and stops with the same refusal. A JSON record is capped at 16 MiB because it is parsed in one synchronous call (about 0.6 ms per MB on the development machine).

**An error message can name a host path** → Every reason the browser can read passes through `redactPaths`, which reduces an absolute path to its last segment.

**A task holds work an import would drop** → A message held for a later stage and an entry a Coordination Plan holds back count as activity, so they are listed and refuse the export instead of being lost silently.

## Migration Plan

No stored data changes shape. The previous gzip export is no longer read, which is stated in the proposal as breaking. No dependency is added. Rolling back removes the routes, the dialogs' new controls, and the archive modules; every board, task, and session an import created is an ordinary one.

## Open Questions

- Whether the progress record reuses the existing operation journal or a lighter in-memory registry is an implementation choice that does not change the specs or the task list.
