# Tasks

## 1. Session digest helper

- [x] 1.1 Create `presets/skills/kanban-workflow-improvement/scripts/session-digest.py` (standard library only, streaming, English) that decodes `.zstd` (`zstd` command, `compression.zstd`, `zstandard`, else a clear error) or plain `.jsonl`, and prints per conversation: models collected from `model/selection`, `request/context`, and `subagent/descriptor`, a timeline (first and last event instant, each turn's start instant, end instant, and outcome kind, and the instant of each declared route and cleared declaration), turns, person messages, declared routes with reasons, subagents with provider and model, task messages sent, compactions, turns ended in error, abort, or interruption, shell calls without a command, `--count name=regex` command counts, and the last long message per subagent. Verify with the script test in 1.2.
- [x] 1.2 Add `tests/host/workflow-improvement-skill-script.test.ts` with synthetic sessions (zstd written with `node:zlib`, plus a plain `.jsonl`) that mirror the real model shapes (`request/context` for the main conversation, `subagent/descriptor` for the subagent, one `model/selection` case) and assert: timeline instants, turn rows with outcomes, route and cleared-declaration instants, counts, routes with reasons, caller-defined counts and no built-in type, subagents with model, error, aborted, and interrupted turns, shell calls without a command, an exact cut at `--until` and `--since`, `--find-at`, the last long subagent message, `--no-text` keeping instants while omitting route reasons and message text, a nonzero exit with the line number for an unknown shape, and that nothing is written to disk. Skip the compressed case with a clear message when no decoder exists.

## 2. The skill and its references

- [x] 2.1 Write `presets/skills/kanban-workflow-improvement/SKILL.md` in English with the six phases and their gates, the extraction rule, and the standing rules (cards are evidence, privacy, routes only after alignment, engine versus instruction, no skill versioning, the per-run report question), linking the design skill's references in phases 5 and 6. Verify with the content tests in 3.1.
- [x] 2.2 Write `references/evidence-sources.md` (each source and how to read it, locating the sessions folder from the effective working directory, the useful line types, locating the architect's own earlier sessions through the board revision's session id or its time, and the internal-format warning), `references/batch-summary-prompt.md` (prompt for a subagent summarizing a batch of cards), and `references/cycle-report.md` (optional format, no default path). Verify every file is under 7000 characters with the existing walk.

## 3. Packaging and content tests

- [x] 3.1 Extend `tests/host/workflow-architect-preset.test.ts` (or a sibling file) so each of the four presets mounts the copied package and finds the new skill with valid frontmatter whose name equals the directory; so `SKILL.md` links the design skill's references in phases 5 and 6 and contains none of its approval, preview, digest, or route-comparison rules; so key phrases are present (cards are evidence, privacy, routes only after alignment, engine versus instruction, report asked each run, no default path); and so no file of the skill contains the domain vocabulary the operator test excludes or any originating-session term. Verify with `pnpm exec vitest run tests/host/workflow-architect-preset.test.ts`.
- [x] 3.2 Verify the persona length, `cordis.patch.yml`, routes, and allowlists are unchanged with `git diff --stat` and the existing preset tests.

## 4. Documentation and release

- [x] 4.1 Add one entry to `docs/user/presets.md` and one to `docs/development/presets.md` linking the skill, and bump `package.json` from 0.54.5 to 0.55.0. Verify with `pnpm run check`.
- [x] 4.2 Verify packaging with `npm pack --dry-run`, which must list `presets/skills/kanban-workflow-improvement/` including `scripts/session-digest.py`.

## 5. Real-session check

- [x] 5.1 Run the script with `--no-text` over the sessions of a real card, cutting at a chosen instant, and confirm plausible counts. Keep the output only under the ignored `.verification/` directory and commit nothing from it; delete temporary files.

## Workflow follow-up

- Archive the change after review approval and sync the new capability spec.
