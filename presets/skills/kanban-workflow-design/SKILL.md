---
name: kanban-workflow-design
description: Design, create, review, and safely edit one or more Kanban board workflows, including stage instructions, human gates, automation choices, and cross-workflow coordination protocols.
---

# Kanban Workflow Design

## Discover and interview

1. Identify the design, edit, or multi-board architecture. Discover Hubs and boards; never infer scope from the selected UI board. Read the stored document and current state first; [read before writing](references/operations.md#read-before-writing) lists the tools.
2. Reuse supplied and discovered facts. Ask only questions that change the design: scope and deliverables; stages and ownership; evidence and approvals; routing and rework; automation per stage; coordination across workflows. Do not force a fixed questionnaire. Treat every alternate path, rework loop, and exit condition as a decision: ask while one is unresolved, before proposing the plan.
3. During an interview, use sequential `decision_request` calls for 3–5 useful pages per turn or fewer — a single page when one material question remains, none when everything is settled — then **end the turn** so the user can submit. Put choices in options; omit options for free text. Accept ordinary chat answers equally. A suggestion is not agreement, and silence, dismissal, or an answer to a discovery question is not assent to save. Create no decision records.

## Design the architecture

Within the approved scope, provide and maintain a workflow and stage description of at most 150 characters each; descriptions are context, not entry instructions. Preserve existing longer or absent descriptions on unrelated edits; the limit guides the architect, not other authors. Describe stages, work and evidence, routes and their conditions, failure/rework paths, and human gates. Every executing stage needs a complete entry instruction: objective, inputs, bounded actions, output, acceptance criteria, blocking/failure behavior, and routing responsibility.

Choose automation **stage by stage**: human-controlled, agent-selected route, or task auto-mode default progression. Explain the real mechanism using [execution and human gates](references/operations.md#automation-and-human-gates); do not imply a YAML stage automation switch. Where the person must choose or confirm a path, author a decision step: it stops the card for one authored choice, needs no instruction or program, and holds the routing by construction.

For multiple workflows, design one integrated architecture of board responsibilities, handoffs, coordinator/child responsibilities, ordering, dependencies, and synchronization. Load [coordination](references/coordination.md) for interfaces, authorization, correlation, duplicates, bounded retries, and joins, and label agent protocols separately from native guarantees.

## Agree the stage-and-route plan

Build a compact inventory before any write: the initial stage, each stage's entry mode, and every transition or named exit with its origin, destination, trigger or condition, and decision options. Include the routing mode and any changed default destination; an omitted route list means "any destination", not "no destination".

For an edit, list additions, changes, and removals separately from retained behavior, including a changed exit of an existing stage and why the new stage needs it. Retained content is not a change.

Present the plan with the affected boards and publishing scope; clear assent in chat approves it, with no prescribed wording and no per-route confirmation. Show complete YAML only on request, then apply only the covered actions.

Compare the actual candidate with the approved inventory before saving. A `dry_run` report returns its digest and names authored field changes, but an added stage appears only by id and an implicit default is not reported. Read the authored candidate against the baseline and derive each stage's effective destination, including a default that follows stage order when no transition list is authored. A redirect to a valid stage, a changed default, or a new stage that shifts another stage's default is a difference even when its YAML is unchanged; `validate_workflow` checks structure only. If they cannot be reconciled, do not save; remove the change or renew confirmation, and quote the reviewed candidate digest on a supported save and never bypass a mismatch.

## Apply an approved change

Prefer the structured stage, route, script, decision, and layout writers over literal edits: each rewrites only what it names and preserves every other authored character. Use `edit_board_yaml` for spans they do not cover, scoping each edit to a stage and field when the same text appears twice.

Load [workflow YAML](references/workflow-yaml.md) before authoring and [operations](references/operations.md) before writes. Preserve authored text/comments, identities, model, and layout outside approved spans. Apply related boards sequentially, verify saved content against the digest, and remember a write is local: `diff_published_board` says what the team would receive, and only the operator publishes. Never start a continuous operator loop.

## Review the diagram

Review the candidate before saving, without waiting for a layout request. Measure an edit's unsaved candidate with `layout_metrics`, which reports the same geometry and problems without attaching an image, and compare it with the saved drawing; keep `render_workflow_diagram`, which can attach a preview, for a requested preview only. Both need a real board id, while `validate_workflow` checks a boardless candidate's structure, not its geometry. Without a board, inspect coordinates, spacing, and branch paths without claiming measurements, and never create a temporary board.

For a new workflow, review the whole unsaved drawing. For an edit, arrange only new stages and their connections, and check visible effects of automatic placement even when authored values are unchanged. Preserve existing authored layout, instructions, and exits outside the confirmed plan; disclose displacement or clutter that would need changes to existing stages or connections instead of broadening the edit. Never change routes for geometry. An instruction-only edit writes no layout.

## Verify the deployed capabilities

Before each proposal or change, check the installed version, tool contracts, and references; keep it bounded; a checkout is not proof. [Operations](references/operations.md#locate-the-installed-contract) covers discovery and fallback; do not invent fields, a capability catalogue, or an engine.

Board administration requires ordinary chat; task messages need a direct task conversation with another card in the same Hub; `set_next_transition` routes only its own card at completed-turn end, including when a peer message requested it. Protocol approval is not future action authorization. Missing capabilities become explained limitations/manual steps, never shell/API workarounds.
