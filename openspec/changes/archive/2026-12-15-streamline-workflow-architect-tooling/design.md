# Design

## Context

See proposal.md for motivation. Current state, verified at `cb4bdf0`:

- `textField` (`src/domain/yaml-map-fields.ts`) writes a literal block only when no line starts or ends with a space; otherwise it writes the value as a JSON-quoted line. On the twelve real instructions of the source session it quoted 6 of 12, all for the same reason (a line starting with a space).
- `preview_workflow_batch` (`src/host/tools/batch.ts`) takes `operations` inline. `composeWorkflowBatch` (`src/domain/workflow-batch.ts`) is pure and is not changed.
- `describeChange` (`src/domain/revisions/log.ts`) summarizes only counts of changed stages. The stored shape is `summary: string`.
- `read_conversation` (`src/host/tools/conversation.ts`) authorizes through `ConversationTranscriptPorts` (`authorize`, `history`, `receivedSender`), revalidates after the awaited read, and is capped by `ConversationReadTracker`. It is declared in the allowlists of the planner and manager presets in `cordis.patch.yml` and, through the host default, to the architect and operator.
- Team file deletion moves one file into the trash through `TeamFileStore.move`, which links then removes and tries up to 1,000 collision suffixes. There is no move tool and no batch.
- Measured on this machine: a single pass over a 20,762-event log folds the digest fields in 0.4–2.5 ms (five runs); reading and parsing a 57 MB decompressed log takes about 285 ms but belongs to the asynchronous history port. `composeWorkflowBatch` costs about 33 ms of editing plus 16 ms of validation per operation on a 136 KB board (358–417 ms for twelve).

## Goals / Non-Goals

**Goals:**
- Remove the measured workarounds without changing any board, route, stored revision, or authorization rule.
- Keep every new synchronous slice inside the 50 ms budget and every new file read asynchronous.

**Non-Goals:**
- Making `composeWorkflowBatch` faster. It is recorded as a follow-up card; this change must not claim to fix it.
- Authorizing reads of delegated subagent sessions. That belongs to the existing card on `read_conversation` authorization.
- Rewriting stored revision summaries or the `unknown` author of legacy revisions.

## Decisions

### D1. The digest is a separate tool, not a flag on `read_conversation`
The owner allowed either. A flag would make one tool return two unrelated shapes (a page of visible messages with cursors and recovery, or a metrics object), and the metrics do not fit the 8 KiB page rendering that `read_conversation` guarantees. A separate tool also lets a role allowlist and the guidance name it plainly. It reuses the same ports and the same `ConversationReadTracker` so authorization, Hub binding, uniform refusal, double check, and the 60-reads-per-minute cap are identical by construction, not by copy. Alternative rejected: a `mode: digest` flag, for the reason above.

### D2. Digest content is a pure fold over committed events
A pure function in `src/domain/` takes the event list, an optional window, up to eight literal `match` strings, and `max_turns`, and returns the result object. Fields come from event types already observed in real logs: `turn/start` and `turn/end` (with `reason.kind`), `model/selection`, admitted visible `user/message` entries whose source is the user (a queued inbox splice never counts, so a withdrawn queued message cannot appear), `tool/call`, `tool/ptc-dispatch` (nested calls, the `name` field), `compaction/*`, `subagent/catalog`, and calls named `set_next_transition` and `send_task_message`. Turn outcomes are normalized to `completed`, `aborted` (including `interrupted`), or `error` (including `blocked`, `max-tokens`, and `forked`). Counting rule: a call is counted from `tool/ptc-dispatch` when the log has one for it, and from `tool/call` otherwise, and the code-execution wrapper is reported once under its own name, so a nested call is never double counted. Substring counts inspect only the raw `command` or `cmd` string field of each shell call (`bash`, `pwsh`, `shell`), outer or nested, deduplicated by call id; a shell call counts once, and the `run_code` wrapper program text is never counted, so a command executed through the code-execution tool counts once at its nested shell dispatch. Counts are returned, never the text, and no tool result is read at all, which makes the secret-leak scenario true by construction. Sections are bounded to fixed caps before measuring, and the result is clipped to `TRANSCRIPT_RENDER_BUDGET` linearly with explicit omission counts: excerpts are shortened and old turns dropped first so the newest human messages and routes stay visible; turns beyond `max_turns` keep the newest. Clipping never removes the turn aggregate: the result also carries counts of completed, aborted, error, and unknown-outcome turns and the total duration of every turn in the window, so per-turn outcomes survive even when the turn list is empty, while a window with only a few turns still lists them.
A malformed or unknown event is skipped, never fatal, because the log format is internal and can gain types.

### D3. Budget accounting
The fold runs inside `HostWorkMetrics.time` under a new work kind `digest-project`, added to `WORK_KINDS`. The reference fixture (`tests/support/reference-log.ts`, 23,556 events) must fold in under 50 ms in the responsiveness lane. If it does not, implementation stops and reports; a worker is not introduced without measuring the transfer cost (AGENTS.md). Caching the fold per (log identity, window) is allowed only if the lane shows it is needed.

### D4. `operations_file` reads asynchronously and feeds the existing path
The handler reads the file with `node:fs/promises`, checks size before parsing (1 MiB), parses JSON, and hands the resulting array to the same code that handles inline `operations`, so errors, the 50-operation limit, indices, digest, and impact are identical. The inline and file arguments are mutually exclusive and one is required for the single-board form. The coordinated form keeps inline operations. The path is not logged or stored. The file lives in the caller's filesystem; the tool is only declared for the architect, which already holds file tools, so no new filesystem authority is introduced.

### D5. The block-scalar rule is decided by round-trip, with a conservative fallback
A multiline value is written as a literal block when: no line contains a tab or a control character (U+0000–U+0008, U+000B–U+001F, U+007F, U+0085, U+2028, U+2029); no line is only spaces; and the value does not end with two or more line breaks. When the first nonblank line starts with a space, the header carries the indentation indicator (`|2`, with `-` for no trailing newline). Everything else keeps today's quoted form. Prototype result on the twelve real instructions: 11 of 11 multiline values written as blocks and parsed back identical (the twelfth is one line); the edge cases (leading-indent first line, blank line in the middle, trailing space) round-trip. The implementation must keep a defensive self-check: after composing the field it re-parses the single field and falls back to the quoted form if it differs, so a parser difference can never corrupt a value. This changes the serialization of every multiline field written through `textField`, so the existing tests that assert quoted output must be reviewed, not weakened.

### D6. Revision summaries name stages in workflow order
`describeChange` already has the `difference.stages` list. It appends up to five identifiers per verb and `+k more`. Same inputs give the same string. It touches only the text produced for a new revision.

### D7. Team file batches are validate-all-then-apply with best-effort undo
Both batched tools go through one `source.exclusive(hubId, ...)` block in the service. Validation first: normalize every path (the trash is refused as in creation), reject duplicates, check each source exists as a file and each destination is free using the store's listing. Then apply in order. Moves use `TeamFileStore.move`; if the `n`th fails, undo moves `n-1…1` in reverse with `move(to, from)`, collecting what could not be restored. The store gives no transaction, so the description and the result say "best effort" and name any entry left in place. Deletion batches do not attempt an undo: a deleted file already sits in the trash and is not reachable by tools, so the result lists the files already moved and does not claim a restore (spec). The `move` for a destination outside the trash must use the same containment check as creation (`resolveForWrite`) and apply creation's reserved skills containment to both source and destination, and `TeamFileStore.move` is today shaped for the trash destination, so its non-trash behavior (parent creation, collision handling, symlink containment) must be reviewed and tested; it must refuse to overwrite. Validation uses the listing at the start of the batch, so a destination that already exists is refused even when an earlier move in the same batch would vacate it; the tool description and documentation state that deliberate strictness.

### D8. Declaration
`get_conversation_digest` and `move_team_file` are added to `PRODUCT_TOOL_NAMES`; the digest is registered under `extras.conversations` beside `read_conversation`; neither joins `WORKFLOW_DESIGN_TOOLS`. In `cordis.patch.yml` each is added right after the sibling it follows in every allowlist that names that sibling. `tests/host/product-tool-names.test.ts` keeps the list exact and the role tests assert the pairing.

## Risks / Trade-offs

- [Block rule changes the bytes written for every multiline field] → round-trip self-check with quoted fallback; review all tests that assert quoted output; scenario "leave unrelated text alone" guards other text.
- [Digest counts depend on internal event types that may change] → skip unknown events, keep the fold tolerant, cover with a log fixture built from real shapes; document that sessions of subagents stay out.
- [Digest could reveal more than `read_conversation`] → by design it returns no result content and only user messages a visible read would show; a test plants a secret in a tool result and in a command and asserts neither appears.
- [Batched move cannot be atomic on a Git-backed store] → validate first, undo best effort, say so in the description and result; one publication per move is the store's existing behavior and may be slow on a Git binding, so the implementation reports duration and the tests use the directory store.
- [Conflict with the sibling skill card] → both edit `presets/skills/` and `cordis.patch.yml`; the second to merge reconciles, and the skill card's planned session script then only covers delegated subagents and repository-specific patterns.
- [Version bump collides with another PR] → bump at the end of the apply work from the then-current `package.json`.

## Open Questions

None that change the specs, approach, or tasks.
