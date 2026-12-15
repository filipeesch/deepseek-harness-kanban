# Tasks

## 1. Literal block writer (A)

- [x] 1.1 Update `textField` in `src/domain/yaml-map-fields.ts` to the rule in design D5 (control characters, tabs, whitespace-only lines, and two trailing line breaks stay quoted; leading or trailing spaces are allowed; indentation indicator when the first nonblank line starts with a space), with a per-field re-parse check that falls back to the quoted form. Verify with a domain test table covering: nested list line, indented first line, blank line between lines, trailing space, whitespace-only line, tab, two trailing newlines, one trailing newline, CRLF document, single-line value; each asserts `parse(text)` equals the supplied value and that all other authored text is byte-identical.
- [x] 1.2 Add a fixture of twelve synthetic instructions with the real shape (4–9 KB, nested lists, indented code lines) and assert that no multiline instruction is written quoted, against the measured baseline of 6 of 12 quoted. Verify the test fails against the previous implementation.
- [x] 1.3 Review every existing test that asserts quoted output for a multiline field (`tests/domain`, `tests/host/board-authoring.test.ts`, `tests/host/workflow-batch-tools.test.ts`) and update only the expectation that this change intentionally alters. Verify `pnpm exec vitest run tests/domain tests/host/board-authoring.test.ts tests/host/workflow-batch-tools.test.ts` passes.

## 2. Batch operations from a file (B)

- [x] 2.1 Add `operations_file` to the single-board form of `preview_workflow_batch` in `src/host/tools/batch.ts`: absolute path required, asynchronous read, 1 MiB cap checked before parsing, JSON list check, exclusive with `operations`, same 50-operation limit and index-naming errors, refused in the coordinated form. Update the tool schema and description. Verify with tests in `tests/host/workflow-batch-tools.test.ts`: identical SHA-256, candidate, diff, and report for inline and file; refusals for both, neither, relative path, missing file, over 1 MiB, invalid JSON, non-list, 51 operations, and coordinated form; each leaves the Hub revision and board unchanged and issues no handle.
- [x] 2.2 Confirm no synchronous file API is introduced on the request path (search the diff for `Sync(`) and document `operations_file` in `presets/skills/kanban-workflow-design/references/batch-authoring.md`, keeping the reference under 7,000 characters. Verify the preset documentation limits check passes.

## 3. Named stages in revision summaries (C)

- [x] 3.1 Update `describeChange` in `src/domain/revisions/log.ts` to name added, removed, and changed stages (five each, then `+k more`) while keeping the layout, group, workflow-setting, and decision wording. Verify with tests: two changed stages are named; seven changed stages give five names and `+2 more`; an unchanged-semantics write keeps the existing text; legacy stored revisions are listed unchanged (`tests/host/board-revisions.test.ts`, `tests/host/board-history.test.ts`).

## 4. Conversation digest (D)

- [x] 4.1 Add the pure fold in `src/domain/` (events, window, matches, `max_turns` to the result object) per design D2, counting nested calls once, never reading tool results, skipping unknown events, and clipping to the render budget with omission counts. Verify with a synthetic log test that covers: turn outcomes completed/aborted/error, window cut, nested versus wrapper counts, route reasons clipped to 200 characters, substring counts without command text, `max_turns` omission, and a secret planted in a tool result and a command that appears nowhere in the output.
- [x] 4.2 Register `get_conversation_digest` beside `read_conversation` in `src/host/tools/conversation.ts` using the same ports, the same two authorization checks, the same uniform refusal, and the same `ConversationReadTracker`; add the `digest-project` kind to `WORK_KINDS` in `src/host/host-metrics.ts` and time the fold with it. Verify with the authorization matrix of `tests/host/conversation-read.test.ts` repeated for the digest (card to card in the same Hub, other Hub, standalone target, standalone caller, delegated subagent refused, unknown session, no history read before authorization, shared cap).
- [x] 4.3 Add the digest to the responsiveness lane (`tests/host/host-responsiveness-lane.test.ts`) on `tests/support/reference-log.ts`: fold under 50 ms for 23,556 events, near-linear growth for a doubled log, and the work kind visible in the diagnostic read. Verify the lane passes; if the budget is exceeded, stop and report instead of adding a worker.
- [x] 4.4 Add `get_conversation_digest` to `PRODUCT_TOOL_NAMES` and, in `cordis.patch.yml`, to every allowlist that names `read_conversation`. Verify `tests/host/product-tool-names.test.ts` and `tests/host/workflow-architect-preset.test.ts` assert the pairing, that the digest is absent when the conversation port is not composed, and that it is not in the architect-only gate.
- [x] 4.5 Document the tool in `docs/user/agent-tools.md` (table row and a paragraph: what it returns, what it never returns, the same authorization, the subagent limit) and add the guidance rule to the preset guidance that already tells agents how to use `read_conversation`. Verify `pnpm run check` documentation gate passes.

## 5. Team files in batches (E)

- [x] 5.1 Add `move` to the team file service (`src/host/team-files/service.ts`) and `move_team_file` to `src/host/tools/team-files.ts`: up to 100 `{from, to}`, full validation first (paths, trash refusal, sources exist, destinations free, no duplicates), ordered application under one `source.exclusive`, best-effort undo in reverse on failure, results naming destinations and any entry left. Review `TeamFileStore.move` behavior for a destination outside the trash (parent creation, containment, never overwrite) and add the missing guard. Verify in `tests/host/team-files-service.test.ts` and `tests/host/team-file-tools.test.ts`: nine files moved; missing source and existing destination refused with nothing moved; injected failure on the fourth of six leaves the original state; trash paths refused; description contains the explicit-request and best-effort wording.
- [x] 5.2 Extend `delete_team_file` with `paths` (exclusive with `path`, up to 100, `confirmed` required, duplicates refused, all validated before the first move, result lists every destination and, on failure, the files already moved without claiming a restore). Verify with tests for thirty-four paths in one call, one missing path with nothing moved, both forms refused, and missing confirmation refused.
- [x] 5.3 Add `move_team_file` to `PRODUCT_TOOL_NAMES` and to every allowlist that names `delete_team_file` in `cordis.patch.yml`, and document both batch forms in `docs/user/agent-tools.md`. Verify the tool name test, the role tests, and the documentation gate pass.

## 6. Closing

- [x] 6.1 Bump `version` in `package.json` from the then-current minor and update any documented version claim the gate checks. Verify `pnpm run check` passes.
- [x] 6.2 Run `pnpm run check` and the full test suite, then `openspec validate streamline-workflow-architect-tooling` (the repository's existing specs already carry the long-requirement warning, so strict mode is not the gate). Verify all pass, that no acceptance evidence is committed (`.verification/` stays ignored), and that no `*Sync` API was added to a request, event, or tool path.

## Workflow follow-up

- Open a separate card for the synchronous cost of `composeWorkflowBatch` (358–417 ms for twelve operations on a 136 KB board; about 33 ms per `set_stage_prompt` edit plus about 16 ms of validation per operation), with the baseline recorded here.
- Tell the owner of card 108e05ae when the digest lands, so its session script covers only delegated subagents and repository-specific patterns.
- Archive the change after review, then verify the archived result.
