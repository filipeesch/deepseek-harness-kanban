# Proposal

## Why

Project coordination depends on an agent noticing a milestone and requesting the next action. Card links record associations but cannot hold a stage entry, resume an authorized transition, or deliver context at the right moment.

## What Changes

- Add a local Coordination Plan that a planner drafts, validates, and patches by revision. An explicit Start activates the reviewed revision; Stop prevents further releases without interrupting admitted work or losing milestones.
- Gate entry to a specific card and destination stage. The harness preserves and resumes the same authorized request once every prerequisite is met, without a new turn in the source stage. Each gate supplies its own paragraph to the destination and exposes the outcome independently of card movement.
- Add the approved v3 read-only plan overview, per-card Entry gates, and neutral workflow indication for actual holds. Preserve native navigation, existing attention signals, and workflow authority.
- **BREAKING:** Retire the relation tools, relation payloads, epic roll-up, and Relations drawer section. Preserve legacy links in a local inert copy; none becomes a gate or starts work.
- Non-goals: a visual editor or a new workflow, manual bypass, cross-project or shared-plan execution, and direct execution of the planner's paragraph.

## Capabilities

### New Capabilities

- `coordination-plans`: Reviewed revisions, durable stage gates and context delivery, plan and card projections, and inert legacy-link preservation.

### Modified Capabilities

- `task-relations`: Retire active links, roll-up, and the Relations section.
- `product-tools`: Expose scoped plan tools, integrate optional planned creation and route status, and remove relation tools and payloads.
- `project-role-presets`: Give the planner the plan surface without relaxing file confinement or giving the manager write authority.
- `kanban-board`: Honor coordination holds on otherwise authorized entries and inhibit automatic first execution during planned creation.
- `task-lifecycle`: Replace relation-deletion assumptions with coordination reference and history behavior.
- `drawer-sidebar-panel`: Keep host conversation sidebar behavior unchanged when the new read-only sections replace Relations.

## Impact

Hub storage and migration, stage identity and placement, host transition/first-execution/scripted paths, native stage-context delivery and reconciliation, tool and preset declarations, board and drawer projections, documentation, and deterministic verification. The owner approved the Coordination Plan v3 visual guide; the design records its production constraints and acceptance states.
