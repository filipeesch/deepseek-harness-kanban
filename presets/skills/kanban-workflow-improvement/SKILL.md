---
name: kanban-workflow-improvement
description: Improve a workflow for the Workflow Architect from evidence of how its cards ran, through diagnosis, design, and approved application.
---

# Kanban Workflow Improvement

Use this skill in a Workflow Architect conversation when the person asks to improve one or more workflows from evidence of how their cards ran: cards, conversations, notes, artifacts, route statistics, or workflow history. It sequences a six-phase cycle. Stop and ask when the scope, the evidence, or a route choice is not settled.

## Phases

### 1. Scope

- Name the Hubs, boards, and workflows in scope; read the exact workflow document and current revision.
- Read the board's revision history and diff the base revision against the current head. Take the base from a report the person points to, or from the last cycle recorded in the history; if neither exists, state the base you chose.
- Read route statistics, cards, and shared notes for the window.
- Find earlier architect conversations that touched each board: the revision's actor session id, or its time with `session-digest.py --find-at` (see [evidence sources](references/evidence-sources.md)).
- Ask what the workflow produces and which artifacts its cards leave. Assume nothing about the medium.

### 2. Aggregate evidence

- Summarize cards in batches with parallel subagents using [the batch summary prompt](references/batch-summary-prompt.md). Ask each for counts, duration, long stages, review and rework rounds, interventions, and patterns by frequency.
- Read route statistics for time and loops per stage.
- Keep each finding tied to a count and a window.

### 3. Card deep dive

- Investigate only cards that deviated from the workflow or that the person named.
- Read their notes, the artifacts their stages say they leave, and their visible conversations with `read_conversation`.
- Read raw DSH sessions only through [session-digest.py](scripts/session-digest.py), around the deviation, with a bounded window; `--no-text` first when counts suffice. Never read a raw session file whole.
- Use [evidence sources](references/evidence-sources.md) for each source and its limits.

### 4. Diagnosis

- State symptoms per stage with counts and a confidence level. Separate what the engine enforces from what is only an instruction to an agent; label an instruction-only rule as such and never present it as a guarantee.
- Name gaps outside the workflow: a skill, a document, or the platform.
- Treat each card as evidence of behavior, never as a model for a stage rule. When evidence does not show that a difficulty would recur for another card in the same role, ask the person instead of encoding an assumption.
- Open a `decision_request` round and end the turn before recommending a design. Recommend nothing until the person answers.

### 5. Design

- Use the workflow design skill for the writing: [batch authoring](../kanban-workflow-design/references/batch-authoring.md) and [operations](../kanban-workflow-design/references/operations.md). They own the design and writing rules; this skill does not restate them.
- Change no route without prior alignment with the person, and keep the stage-and-route graph by default.
- Apply the extraction rule below. It is the only method this phase adds.
- Gate: the design is agreed with the person; the design skill owns how.

### 6. Apply and close

- Apply through the workflow design skill's [candidate approval](../kanban-workflow-design/references/candidate-approval.md) and [operations](../kanban-workflow-design/references/operations.md) references; follow their gates without restating them here.
- Whenever a skill is created or changed, tell the person that a skill has no version with the board and takes effect immediately for whoever loads it.
- Close the cycle: ask through `decision_request` whether a report is wanted and where to keep it. Write nothing by default and name no default location. Only if the person asks for a report, use [the cycle report format](references/cycle-report.md) and include only counts and paraphrases.

## Extract method into a skill

The stage instruction keeps the contract: role, exit conditions, handoffs, round counting, and the definition of a blocker. The skill takes the method: checklists, command recipes, report formats, scripts, and per-setting profiles when the method is generic.

Extract when an instruction is too large to read at once, the same procedure repeats in several stages, or a prompt embeds code. Verify the contract still reads alone after the move.

## Standing rules

- Cards are evidence, not a model. Never carry a card's identity, subject matter, requirements, or one-off exception into a stage rule, instruction, or route.
- Findings leave a session only as counts and paraphrases. Keep no personal data, production data, or credentials from sessions in any chat or report. Delete temporary files at the end; the digest script writes nothing to disk.
- Routes change only after alignment with the person, and the stage-and-route graph stays by default.
- Keep what the engine enforces apart from what is only an instruction to an agent, in the diagnosis, the design, and any report.
- A skill has no version with the board and takes effect immediately for whoever loads it. Warn the person whenever a skill is new or changed.
- Ask about a report on every run; nothing is written by default and there is no default location.
