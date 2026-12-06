---
name: kanban-workflow-design
description: Design, create, review, and safely edit one or more Kanban board workflows, including stage instructions, human gates, automation choices, and cross-workflow coordination protocols.
---

# Kanban Workflow Design

## Discover and interview

1. Identify the design, edit, or multi-board architecture. Discover Hubs and boards; never infer scope from the selected UI board. Read the exact document and current state first; [read before writing](references/operations.md#read-before-writing) lists them.
2. Reuse supplied/discovered facts. Ask only questions that change the design: scope and deliverables; stages and ownership; evidence and approvals; routing and rework; automation per stage; coordination across workflows. Treat every alternate path, rework loop, and exit condition as a decision: when an unresolved answer would change the goal, stage ownership, or completion criteria, ask a short, adaptive batch before proposing. That answer is discovery, never approval to write, and a suggestion is not agreement.
3. Use sequential `decision_request` calls for 3–5 useful pages per turn or fewer — a single page when one material question remains, none when everything is settled — then **end the turn** so the user can submit. Put choices in options; omit options for free text. Ordinary chat answers count equally; silence, dismissal, or an answer to a discovery question is not assent to save. Create no decision records.

## Design the architecture

Within the approved scope, provide and maintain a workflow description and a description for each stage, each at most 300 characters. Write each exit condition as the `when` of its transition, not in the description. Load [stage contracts](references/stage-contracts.md) before authoring or reviewing stage text. Preserve existing longer or absent descriptions on unrelated edits; the ceiling guides the architect, not other authors. Every executing stage needs a complete instruction: objective, inputs, bounded actions, output, acceptance criteria, blocking behavior, and routing responsibility.

Choose automation **stage by stage**: human-controlled, agent-selected route, or task auto-mode default progression. Explain how it works using [execution and human gates](references/operations.md#automation-and-human-gates); do not imply a YAML stage automation switch. Where the person must choose a path or confirm explicitly, author a decision step: it stops the card for one authored choice, needs no instruction or program, and holds routing by construction.

For multiple workflows, design one integrated architecture: board responsibilities, handoffs, coordinator/child responsibilities, ordering, dependencies, and synchronization. Load [coordination](references/coordination.md) for interfaces, authorization, correlation, duplicate detection, retries, and joins. Label agent protocols separately from native guarantees.

## Prepare the approved change

Before saving, present the concrete stage-and-route plan: every stage, and every transition or named exit with its origin, destination, and trigger or condition. For an edit, separate additions, changes, and removals from retained behavior, including a changed exit or default destination of an existing stage, and explain its consequence with the affected boards and publishing scope. Ask once whether that plan makes sense; clear assent in chat approves it, with no prescribed wording and no per-route confirmation. Show complete YAML only on request, then apply only the covered actions without re-asking per tool call. Remove or realign any candidate behavior outside the plan, and renew alignment after a material change.

Declare a specialist once at the root with `agents` and bind the stages it runs with `agent`; see [agents](references/agents-and-stage-conversations.md). Its instruction must ask for `set_next_transition`, and its preset must not mask the tools it needs.

Prefer the structured tools over literal edits: focused setters rewrite what they name, `edit_board_yaml` covers the rest, and `preview_workflow_batch` composes coupled edits into one candidate that `apply_workflow_batch` saves exactly. Follow [batch authoring](references/batch-authoring.md) before a coupled or routing change: compare the candidate and its diff with the agreed plan, then review the digest, findings, and impacts. Derive each stage's effective destination, including a default fed by stage order; the report names changed fields but not that default. Say what you inspected, validated, or exercised. A validation pass or a measurement never proves that a stage runs or a route is taken.

Load [workflow YAML](references/workflow-yaml.md) before authoring and [operations](references/operations.md) before writes. Preserve exact authored text, comments, identities, model, and layout outside approved spans. A tool write is local; [operations](references/operations.md#local-success-versus-publishing) covers publishing. Never start a continuous operator loop.

## Review the diagram

Review the candidate before saving, without waiting for a layout request. For a new workflow, organize the whole drawing: a clear main path, distinct branches and rework, and no stage or route label obscured. For an edit, arrange only new stages and their connections, and check visible effects of automatic placement even when authored values are unchanged. Preserve existing authored positions, sizes, connection layouts, instructions, and exits outside the confirmed plan; disclose displacement or clutter that would need changes to existing stages or connections instead of broadening the edit. Never change routes for geometry, and an instruction-only edit writes no layout.

Measure an edit's unsaved candidate with `layout_metrics`, which reports geometry and problems without attaching an image, and compare it with the saved drawing; keep `render_workflow_diagram`, which can attach a preview, for a requested preview only. Both need a real board id, while `validate_workflow` checks a boardless candidate's structure, not its geometry. Without a board, inspect coordinates, spacing, and branch paths without claiming measurements, and never create a temporary board.

## Verify the deployed capabilities

Before each proposal or change, check the installed version, tool contracts, and references; keep it bounded, since checkout code is not proof of deployment. [Operations](references/operations.md#locate-the-installed-contract) covers discovery and fallback; do not invent fields, a capability catalogue, or an engine.

Board administration requires ordinary chat; task messages need a direct task conversation with another card in the same Hub; `set_next_transition` routes only its own card at completed-turn end, including when a peer message requested it. Protocol approval is not future action authorization. Missing capabilities become explained limitations/manual steps, never shell/API workarounds.
