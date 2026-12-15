# Proposal

## Why

A real Workflow Architect session (855 events, 10 turns, 168 tool calls) spent most of its effort working around the tool surface instead of designing the workflow. 57 of 168 calls were shell: 21 decompressed raw conversation logs (about 205 s of tool time) and 16 ran ad hoc scripts, because `read_conversation` returns only visible text and no turns, models, declared routes, or call counts. Saving twelve stage instructions (51,043 characters) meant pasting every instruction inline into the batch preview (53,914 characters of arguments across four previews), because the batch accepts no file. Six of those twelve instructions were stored as one quoted line with `\n` escapes, because the YAML writer refuses a literal block when any line starts with a space. A revision summary says only "changed 3 stages". Thirty-four sequential `delete_team_file` calls took 46 s, and nine skill files were copied with `cp` straight into the shared drive because no move tool exists.

The owner approved all five fixes and asked that the conversation digest be open to every caller that can use `read_conversation`, not only to the architect.

## What Changes

- **A. Literal blocks for indented lines.** The YAML text writer emits a literal block scalar for a multiline value whose lines start or end with spaces, with an explicit indentation indicator when the first nonblank line starts with a space. Values with control characters, tabs, whitespace-only lines, or two trailing newlines stay quoted. Every multiline text field the plugin writes is affected, and the parsed value is always identical.
- **B. Batch operations from a file.** `preview_workflow_batch` accepts `operations_file`, an absolute path to a JSON file holding the ordered operations, as an alternative to inline `operations`. The candidate and its SHA-256 are identical to the inline form.
- **C. Named stages in revision summaries.** A new revision's summary names the added, removed, and changed stages (up to five each, then a count). Stored revisions are not rewritten.
- **D. `get_conversation_digest`.** A read-only tool, available wherever `read_conversation` is, that reports counts and metadata of one conversation over an optional time window: turns and outcomes, models, human messages, tool calls by name including calls nested in `run_code`, declared routes, and substring counts over command arguments. It never returns tool results.
- **E. Team files in batches.** A new `move_team_file` moves up to 100 files in one validated, serialized call, and `delete_team_file` accepts up to 100 paths. Both validate everything before changing anything and roll back already moved entries on a failure.
- Guidance, documentation, the product tool name list, role allowlists, and the package version are updated with the code.

Non-goals: the architect's time cost of composing a large batch (measured 358–417 ms of synchronous work for 12 operations on a 136 KB board, above the 50 ms budget) is recorded as a follow-up change; reading delegated subagent sessions stays refused; legacy revisions with an `unknown` author are not rewritten.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `task-conversations`: adds the conversation digest beside the passive conversation read, with the same authorization, cap, and Hub binding.
- `workflow-authoring`: batch preview accepts operations from a file; multiline text fields are written as literal blocks whenever the value round-trips exactly.
- `workflow-revisions`: a new revision summary names the stages it changed.
- `team-files`: batched move and batched deletion.
- `product-tools`: the digest and the move tool are declared per role like their siblings.
- `host-responsiveness`: the digest projection is a measured work kind inside the main-thread budget.

## Impact

- Code: `src/domain/yaml-map-fields.ts`, `src/domain/revisions/log.ts`, `src/host/tools/batch.ts`, `src/host/tools/conversation.ts` and a new digest module with a pure fold in `src/domain/`, `src/host/tools/team-files.ts`, `src/host/team-files/service.ts`, `src/host/host-metrics.ts`, `src/host/tools/names.ts`, `cordis.patch.yml`.
- Docs and guidance: `docs/user/agent-tools.md`, `presets/skills/kanban-workflow-design/references/batch-authoring.md`, the preset documentation if a limit is touched.
- Version: minor bump in `package.json` because the installed artifact changes.
- Coordination: the sibling card for the workflow-improvement skill (108e05ae, in Apply) edits `presets/skills/` and `cordis.patch.yml`; whichever merges second reconciles.
- No board data model, route, stage, or stored revision format changes.
