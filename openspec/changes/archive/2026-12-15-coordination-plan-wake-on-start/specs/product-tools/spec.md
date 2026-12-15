## MODIFIED Requirements

### Requirement: Scoped coordination plan tool surface
The planner SHALL receive create, list, get, validate, patch, start, and stop coordination plan tools. Writes SHALL require explicit user intent and normal host permissions. Start SHALL require explicit approval of the plan activation. Other roles SHALL NOT receive plan writes. Reads SHALL NOT mutate or dispatch. A write SHALL return a receipt of what it changed, never the whole plan; only `get_coordination_plan` returns the whole plan.

#### Scenario: Review and manage a plan
- **WHEN** the planner inspects its declared tools
- **THEN** it has `create_coordination_plan`, `list_coordination_plans`, `get_coordination_plan`, `validate_coordination_plan`, `patch_coordination_plan`, `start_coordination_plan`, and `stop_coordination_plan`
- **AND** reads report revision, state and relevant gates or validation findings; list is project-scoped and bounded
- **AND** the manager has no plan mutation tool and no relation tool is declared to any role

#### Scenario: Create an empty plan
- **WHEN** the planner creates a plan for its planning card
- **THEN** the plan is an inert draft with no members or gates and the receipt carries only the identifier, state, and revision

#### Scenario: Patch exactly the intended revision
- **WHEN** a caller supplies a nonempty batch of gate, member, or reopen operations by stable identifiers with `expected_revision`
- **THEN** every operation, including a change to only `unlock_context`, is applied atomically or an actionable refusal names the offending operation
- **AND** the receipt lists the identifiers it added, edited, removed, or reopened and the new revision, and stays under 2 KB for one edited gate of a 40-gate plan
- **AND** the patch has no limit, start message, or `auto_start` argument

#### Scenario: Start receipt
- **WHEN** the planner starts a plan with a start message and a parallelism limit
- **THEN** the receipt lists only the woken members, each with identifier, title, and current stage
- **AND** it does not include the plan, its gates, or its paragraphs

#### Scenario: Stop receipt
- **WHEN** the planner stops a plan, with or without `halt_in_flight`
- **THEN** the receipt lists only the members that received the halt message, each with identifier, title, and stage, or none

#### Scenario: Read a slice of the plan
- **WHEN** the caller reads a plan with a card filter or a changed-since filter
- **THEN** the result carries only the matching gates, with the paragraph each member receives and its wake and release state
- **AND** an unfiltered read returns the whole plan, the form a patch is authored against

#### Scenario: Create a card for planned first execution
- **WHEN** an authorized planner calls `create_card` with `coordination_plan_id` for an editable plan in the destination card's Hub and project
- **THEN** the card and plan membership become visible together and creation does not start execution
- **AND** an invalid or conflicting plan leaves no new card or execution
- **AND** omitting the parameter preserves ordinary card creation

#### Scenario: Report a gate without moving the card
- **WHEN** an agent lists routes or declares a configured destination targeted by a plan gate
- **THEN** the receipt distinguishes a gate or actual hold from a missing workflow route
- **AND** the call does not move the card or send the paragraph

## ADDED Requirements

### Requirement: Member declares its plan work finished
The plugin SHALL provide `mark_coordination_work_done`, which a card agent calls for its own task to declare that it is finished in its plan. The description SHALL instruct the agent to call it only when a stage instruction, an explicit request of another card, or the person asks. It SHALL take no `task_id`, SHALL be declared to the card-working roles and not to the planner or the manager, and SHALL return a receipt of the plan, the member, and the recorded time. It SHALL be idempotent.

#### Scenario: Finish by request
- **WHEN** an agent in a task conversation calls it for a task that belongs to a plan
- **THEN** the member is recorded as finished, stops counting toward the limit, and is excluded from Start and Stop messages and later wakes
- **AND** its stage and the milestones it proved are unchanged

#### Scenario: Not a member
- **WHEN** the task belongs to no plan
- **THEN** the call is refused with an actionable error and nothing is recorded

#### Scenario: Repeat
- **WHEN** the call is repeated for an already finished member
- **THEN** it succeeds with the original recorded time and writes nothing

#### Scenario: Role surface
- **WHEN** the planner or the manager inspects its declared tools
- **THEN** the finish tool is not among them
- **AND** the product tool name list includes it, so a role allowlist resolves against it
