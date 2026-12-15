# Design

## Context

See `proposal.md` for motivation. Verified at `cb4bdf0`:

- `cordis.patch.yml` mounts `presets/skills` for all four presets through one `bundledSkillDir` expression; there is no per-preset filter, so a new skill is listed in every catalog.
- `tests/host/workflow-architect-preset.test.ts` already walks every `.md` under `presets/skills` and requires each to stay under 7000 characters, to contain no absolute checkout paths, and to link only inside the package. The architect persona is 3976 of 4000 characters.
- The architect holds the board history and statistics tools, conversation reads, team-file tools, subagent delegation, and `decision_request`. The design skill and its references already own approval, preview, digest, diagram, and route-comparison rules.
- Raw sessions live under `~/.dsh/sessions/--<working directory with / replaced by ->--/`. Stage conversations are `session-<uuid>/session.v4.jsonl.zstd`; subagents are `<uuid>/session.v4.jsonl.zstd` whose header carries `origin: subagent` and `parentSession`. Each line is JSON `{type, seq, time, data}`. The format is internal and may change.

## Goals / Non-Goals

**Goals:**

- Give the architect one skill that sequences the improvement cycle and its gates for any workflow.
- Keep the skill free of any domain, example card, or originating-board vocabulary.
- Provide a deterministic, bounded way to read raw sessions around a deviation.

**Non-Goals:**

- Host code, tools, persona, bundle composition, routes, or allowlists.
- Duplicating the design skill's rules.
- Report storage, a retrospective source, or any archive or deletion procedure.
- Reading raw sessions without the script or in bulk.

## Decisions

### D1. One orchestrating skill that links to the design skill

`SKILL.md` states the six phases and their gates; phases 5 and 6 link to the design skill's `batch-authoring`, `candidate-approval`, and `operations` references and add nothing about approval, preview, digest, diagram, or route comparison. Alternative: copy the writing rules for self-containment. Rejected: two copies drift, and the maintenance rules keep each fact in one place.

### D2. Domain neutrality is enforced by content, not by convention

The skill asks what the workflow produces and which artifacts a card leaves, and uses only abstract examples. A content test scans every file of the skill for domain vocabulary (the operator test's list) and for terms from the originating session. Alternative: rely on review. Rejected: the bias the owner named is exactly what review misses.

### D3. Extraction rule with qualitative triggers

The contract stays in the stage instruction (role, exit conditions, handoffs, round counting, blocker definition) and the method moves to a skill (checklists, command recipes, report formats, scripts, profiles per repository when the method is generic). Triggers are qualitative: an instruction too large to read at once, the same procedure repeated in several stages, code embedded in a prompt. No character numbers, because they came from one case.

### D4. A report is a per-run question

Phase 6 ends with a `decision_request` asking whether a report is wanted and where to keep it. The optional report format is a reference only. The next cycle's starting point is the revision history, or a report the person points to.

### D5. The session digest is a stdlib script with caller-defined counting

`scripts/session-digest.py` streams a session file line by line and never loads it whole. Decoding uses the `zstd` command, then Python's `compression.zstd`, then the `zstandard` module, and otherwise stops with an instruction; a plain `.jsonl` is read directly. It prints per conversation: models, turns, person messages, declared routes with their reasons, subagents with provider and model, task messages sent, compactions, turns that ended in error, abort, or interruption, command counts per caller-defined name (`--count name=regex` on the command text of shell calls), and the last long message of each subagent. `--since` and `--until` cut at the exact instant, `--find-at` lists the conversations active at a time, `--no-text` prints counts only, text is truncated by `--max-chars`, and nothing is written to disk. An unknown line shape or missing field stops the run with the line number; the script never guesses. Alternative: a Node script, to match the host. Rejected: the owner's reference tooling is Python, and the script is an external helper, not host code, so the main-thread rule does not apply.

### D6. Packaged resources, no host change

Everything lives under `presets/skills/kanban-workflow-improvement/`, already covered by the package `files` list. The version moves from 0.54.5 to 0.55.0 because the installed artifact changes.

## Risks / Trade-offs

- [Skill is listed for the three other presets] → Its description names the Workflow Architect and the tools it needs are architect-only; the preset role skills are untouched.
- [Session format changes] → The script fails loudly and the reference says to adapt the script, never to guess.
- [A skill has no version with the board] → The skill says so, so the architect warns the person that a changed or new skill takes effect at once for every loader.
- [Sessions may hold personal or production data] → Counts and paraphrases only, text truncated, nothing written to disk, temporary files deleted.
- [Neutrality tests can miss a subtle bias] → The review of the final text checks it by substituting a workflow from another domain.
