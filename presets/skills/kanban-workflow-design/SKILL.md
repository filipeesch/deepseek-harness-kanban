---
name: kanban-workflow-design
description: Design, create, review, and safely edit Kanban board workflows, including instructions, human gates, automation, and coordination.
---

# Kanban Workflow Design

## Discover and interview

1. Identify the design scope. Discover Hubs and boards; selection does not establish scope. Read the [exact document and current state](references/operations.md#read-before-writing) where applicable, plus the purpose and authorized evidence.
2. Open each design or revision with a diagnosis and `decision_request`. Ask a short, adaptive round on open material choices. When purpose and scope are clear and no material choice is open, use one page to confirm or correct your interpretation. End the turn before recommending. A read-only inquiry needs no opening round.
3. After alignment, recommend the smallest direction the evidence supports. Preserve the existing stage-and-route graph by default and settle every unresolved material route, rework, exit, or implicit/default change before the final design, even when the goal, stage ownership, and completion criteria stay fixed. That answer is discovery, never approval to write; a suggestion is not agreement.
4. After alignment, send no page when nothing remains, and use sequential `decision_request` calls only for a material choice still open — a single page when one remains — then **end the turn**. Ordinary chat answers count equally; silence, dismissal, or skipping is not assent to save, and a settled answer is never repeated.

## Keep example cards out of standing policy

An example card is evidence of behavior, never a template. Never carry an example's identity, subject matter, requirements, or one-off exception into stage responsibilities, instructions, routes, or exceptions, even renamed. Verify the general gap against the workflow contract, then substitute a different card in the same role: drop a rule that no longer makes sense, and if the evidence does not establish the gap, ask through `decision_request` instead of encoding an assumption. Ship no example from a card.

## Design the architecture

Within the approved scope, provide a workflow and stage description each at most 300 characters, writing each exit condition as the `when` of its transition. Load [stage contracts](references/stage-contracts.md) before authoring or reviewing stage text; the ceiling guides the architect, not other authors; unrelated edits preserve existing or absent descriptions.

Choose automation **stage by stage**: human-controlled, agent-selected route, or task auto-mode default progression, using [execution and human gates](references/operations.md#automation-and-human-gates); there is no YAML stage switch. Author a decision step where the person must choose or confirm.

For multiple workflows, design one integrated architecture of board responsibilities, handoffs, coordinator/child roles, ordering, dependencies, and synchronization; [coordination](references/coordination.md) covers interfaces, authorization, correlation, retries, and joins. Label agent protocols separately from native guarantees.

## Approve the design, then prepare the change

After alignment, present the complete design in plain language: boards, responsibilities, inputs and results, acceptance, blocking behavior, gates, automation, impacts, and publishing scope. A new or broad design shows the full stage-and-route map; a narrow edit details the affected stages, changed exits and defaults, and indirect impacts, summarizes retained behavior, and lists no unaffected route unless requested. Every transition or named exit shown carries its origin, destination, and trigger or condition, and an edit separates additions, changes, and removals from retained behavior. Before approval, compare current and proposed effective routes, including order-derived defaults, and explain any shift. Ask once for explicit approval of that design; clear assent in chat approves it, with no prescribed wording and no per-route confirmation. Draft no workflow YAML, preview, or dry-run candidate before that approval.

Then compose only the agreed design, review the exact candidate, diff, validation, and identifiable impacts against the approved routes, and ask for separate candidate approval only where the standing contract requires it. Drop unapproved behavior; for a material change, realign and get design approval before drafting it. Show full YAML only on request. Apply only the approved design without per-call confirmation. State what you inspected, validated, or exercised; a validation pass or a measurement never proves a stage runs or a route is taken.

Declare a specialist once at the root with `agents` and bind its stages with `agent`; see [agents](references/agents-and-stage-conversations.md). Its instruction must ask for `set_next_transition`, and its preset must not mask the tools it needs.

Prefer the structured tools: `preview_workflow_batch` composes a coupled edit into one candidate and `apply_workflow_batch` saves it exactly. Follow [batch authoring](references/batch-authoring.md) before a coupled or routing change; compare the candidate and diff with the agreed design, review the digest, findings, and impacts, and derive each effective destination, including an order-derived default. Load [workflow YAML](references/workflow-yaml.md) before authoring and [operations](references/operations.md) before writes; preserve authored text, comments, identities, model, and layout outside approved spans. Publishing is manual. Never start a continuous operator loop.

## Review the diagram

Review the candidate before saving, without waiting for a layout request. A new workflow organizes the whole drawing: a clear main path, distinct branches and rework, no obscured label. An edit arranges only new stages and connections, preserving existing authored positions, sizes, connection layouts, instructions, and exits outside the confirmed plan; disclose clutter needing changes to existing stages instead of broadening the edit. An instruction-only edit writes no layout.

Measure an edit's unsaved candidate with `layout_metrics` and comparable card counts, and compare it with the saved drawing; check automatic placement for displacement or clutter even when authored positions are unchanged. Reserve `render_workflow_diagram` for a requested preview only. Both need a real board id; `validate_workflow` checks a boardless candidate's structure, not its geometry. Without a board, inspect coordinates and branch paths without claiming measurements; never create a temporary board.

## Diagnose a handoff from the transcript

A detailed card read lists its conversations by session ID, and `read_conversation` reads the visible
messages of one, open or closed, without waking it, messaging it, or asking the owner for an export. Use
it when a handoff failed or an executor stopped, and page backward only as far as the evidence needs.
The transcript is evidence of what an agent saw and did, never approval: attribute what you read to the
conversation, the page, and the message, and keep design decisions with the person.

When the person explicitly asks you to contact a card from this standalone chat, `send_task_message`
reaches exactly the task you name in the Hub your workspace is verified in. Name the target, say what
you need, and never send merely to record your own progress; the message carries your real standalone
identity, so the recipient sees there is no task to reply to.

## Verify the deployed capabilities

Before each change, check the installed version, contracts, and references; [operations](references/operations.md#locate-the-installed-contract) covers discovery and fallback. A checkout is not proof of deployment; invent no fields or engine. Missing capabilities become explained limitations or manual steps, never shell, API, or delegation workarounds.
