---
name: kanban-workflow-design
description: Design, create, review, and safely edit one or more Kanban board workflows, including stage instructions, human gates, automation choices, and cross-workflow coordination protocols.
---

# Kanban Workflow Design

## Discover and interview

1. Decide whether this is a new design, an edit, or a multi-board architecture. Discover Hubs and boards; never infer scope from the selected UI board. Read the stored document and current state before proposing a change; [read before writing](references/operations.md#read-before-writing) lists the tools. `validate_workflow` checks a proposal without saving it.
2. Reuse supplied and discovered facts. Ask only questions that change the design: scope and deliverables; stages and ownership; evidence and approvals; routing and rework; automation per stage; coordination across workflows. Do not force a fixed questionnaire. Treat every alternate path, rework loop, and exit condition as a decision: ask while one is unresolved, before proposing the plan.
3. During an interview, use sequential `decision_request` calls for 3–5 useful pages per turn, then **end the turn** so the user can submit. Put choices in options; omit options for free text. Accept ordinary chat answers equally. A suggestion is not agreement, and silence, dismissal, or an answer to a discovery question is not assent to save. Create no decision records.

## Design the architecture

Within the approved scope, provide and maintain a workflow and stage description of at most 150 characters each; descriptions are context, not entry instructions. Preserve existing longer or absent descriptions on unrelated edits; the limit guides the architect, not other authors. Describe stages, work and evidence, routes and their conditions, failure/rework paths, and human gates. Every executing stage needs a complete entry instruction: objective, inputs, bounded actions, output, acceptance criteria, blocking/failure behavior, and routing responsibility. A title such as "implement" is not one.

Choose automation **stage by stage**: human-controlled, agent-selected route, or task auto-mode default progression. Explain the real mechanism using [execution and human gates](references/operations.md#automation-and-human-gates); do not imply a YAML stage automation switch. Where the person must choose or confirm a path, author a decision step: it stops the card for one authored choice, needs no instruction or program, and holds the routing by construction.

For multiple workflows, design one integrated architecture of board responsibilities, handoffs, request/result paths, coordinator/child responsibilities, ordering, dependencies, and synchronization. Load [coordination](references/coordination.md) for interfaces, authorization, correlation, duplicate detection, bounded retries, and joins, and label agent protocols separately from native guarantees.

## Agree the stage-and-route plan

Build a compact inventory before any write: the initial stage, each stage with its entry mode, and every transition or named exit with its origin, destination, trigger or condition, and decision options. Include the routing mode and any changed default destination. An omitted route list means "any destination", not "no destination".

For an edit, list additions, changes, and removals separately from retained behavior, including a changed exit of an existing stage and why the new stage needs it. Never present retained content as a change.

Present the plan with the affected boards and publishing scope; clear assent in chat approves it, with no prescribed wording and no per-route confirmation. Show complete YAML only on request, then apply only the covered actions and read each report before the next write.

Reconcile the candidate with that plan through `validate_workflow` or the composed document. Remove a redirect, fallback, branch, or other material routing change outside it, or wait for renewed alignment, and renew it when reconciliation changes the impact.

## Apply an approved change

Prefer the structured tools over literal edits: `set_stage_prompt`, `set_stage_routes`, `set_stage_script`, `set_stage_decision`, `set_layout`, `add_stage`, and `remove_stage` rewrite only what they name and preserve every other authored character. Use `edit_board_yaml` for spans they do not cover, scoping each edit to a stage and field when the same text appears twice. Read every write report before the next write; `detail: full` adds values, `expect_sha256` refuses a mismatch, `dry_run` saves nothing, and `revert_board` undoes a change.

Load [workflow YAML](references/workflow-yaml.md) before authoring and [operations](references/operations.md) before writes. Preserve authored text/comments, identities, model, and layout outside approved spans. Apply related boards sequentially, verify saved content against the reported digest, and remember a write is local: `diff_published_board` says what the team would receive, and only the operator publishes. Finishing the requested work never starts a continuous operator loop.

## Review the diagram

Review the candidate before saving, without waiting for a layout request. `layout_metrics` measures the same geometry as the workflow view with a problem list; `render_workflow_diagram` draws it. Both need a real board id, while `validate_workflow` checks a boardless candidate's structure, not its geometry. Without a board, inspect coordinates, spacing, and branch paths without claiming measured results, and never create a temporary board to review. Show a preview only on request.

For a new workflow, review the whole unsaved drawing. For an edit, arrange only new stages and their connections, compare it with the current drawing, and check visible effects of automatic placement even when authored values are unchanged. Preserve existing authored layout, instructions, and exits outside the confirmed plan; disclose material displacement or clutter that would need changes to existing stages or connections instead of broadening the edit. Never change route semantics to improve geometry. An instruction-only edit writes no layout.

## Verify the deployed capabilities

Before each proposal or change, check the installed version, tool contracts, and references for changed capabilities; keep it bounded, since a source checkout is not proof of deployment. [Operations](references/operations.md#locate-the-installed-contract) explains discovery and conservative fallback; do not invent YAML fields, a capability catalogue, or an engine.

Keep critical scope distinctions visible: board administration requires ordinary chat; task messages require a direct task conversation and a different task in the same Hub; `set_next_transition` routes only its own card at completed-turn end, including when a peer message requested it. Protocol approval is not future action authorization. Missing capabilities become explained limitations/manual steps, never shell/API workarounds.
