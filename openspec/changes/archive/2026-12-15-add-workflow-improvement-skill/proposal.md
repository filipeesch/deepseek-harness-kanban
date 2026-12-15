# Proposal

## Why

Improving a workflow from how its cards actually ran is a long, repeatable investigation: read the board, find where cards struggled, decide with the person what is a process gap, design the change, and apply it. The Workflow Architect has the tools for each step and a design skill for the writing steps, but nothing that carries the investigation itself, so each cycle is rebuilt by hand with ad hoc scripts and the method is lost between sessions. A bundled skill is the only way to deliver it to the architect, because an ordinary chat of the architect sees the preset's skills and the user's skill folders but not the Hub team skills.

## What Changes

- Add a bundled skill, `kanban-workflow-improvement`, that drives a six-phase improvement cycle for any workflow in any domain: scope, aggregate evidence, card deep dive, diagnosis, design, and apply and close.
- The skill is written in English and is domain-neutral: it never assumes software, a repository, tests, or any particular workflow. It asks what the workflow produces and what artifacts its cards leave.
- Diagnosis ends with a `decision_request` round; design and apply defer to the existing design skill by link and restate none of its approval, preview, digest, diagram, or route-comparison rules.
- The skill carries standing rules: cards are evidence and never a model; only counts and paraphrases leave a session; routes change only after alignment and the graph is kept by default; engine-enforced guards are kept apart from agent instructions; a skill has no version with the board and takes effect immediately for whoever loads it; and the extraction rule that keeps the contract in the stage instruction and moves the method into a skill.
- At the end of every run the skill asks the person whether a report is wanted and where to keep it. It writes nothing by default and has no default path.
- Ship `scripts/session-digest.py`, a standard-library script that reads raw DSH session files and prints a bounded digest per conversation. It cuts at an exact instant, counts commands by types the caller defines, and can print counts only.
- Ship three references: where each evidence source is and how to read it, the prompt that summarizes a batch of cards, and an optional report format.
- Bump the plugin version because the packaged artifact changes.
- No change to the architect persona, the bundle composition, the routes, or any tool allowlist.

## Capabilities

### New Capabilities

- `workflow-improvement-skill`: a bundled, domain-neutral skill and helper script that conduct an evidence-based workflow improvement cycle for the Workflow Architect.

### Modified Capabilities

None.

## Impact

- New files under `presets/skills/kanban-workflow-improvement/` (the skill, three references, one script).
- Tests under `tests/host/` for packaging, content, and the script.
- Docs: `docs/user/presets.md` and `docs/development/presets.md`; `package.json` version.
- The skill appears in the catalog of every shipped preset because all four mount the same skill directory. Its description names the Workflow Architect and the tools it relies on are available only to that role. Out of scope: the persona, `cordis.patch.yml`, routes, tool allowlists, and host code.
