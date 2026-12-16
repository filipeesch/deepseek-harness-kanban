# Spec Delta

## MODIFIED Requirements

### Requirement: Scoped coordination plan tool surface
The planner SHALL receive create, list, get, validate, patch, start, and stop coordination plan tools. Writes SHALL require explicit user intent and normal host permissions. Start SHALL require explicit approval of the plan activation. Other roles SHALL NOT receive plan writes. Reads SHALL NOT mutate or dispatch. A write SHALL return a receipt of what it changed, never the whole plan. `get_coordination_plan` SHALL return a summary by default and the gates only with a filter or `include: "full"`.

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
- **AND** a gate context above 300 characters is refused

#### Scenario: Start receipt
- **WHEN** the planner starts a plan with a start message of at most 300 characters and a parallelism limit
- **THEN** the receipt lists only the woken members, each with identifier, title, and current stage
- **AND** it does not include the plan, its gates, or its paragraphs

#### Scenario: Validate agrees with Start
- **WHEN** the planner validates a plan in any state, optionally with the limit it will pass to Start
- **THEN** the result carries the validity, the findings Start would refuse with, the limit it assumed, the wake eligibility of every member, and suggestions apart from the findings
- **AND** an active plan reports the findings its next Start would report after a Stop
- **AND** a suggestion never changes the validity and is returned only when the plan is large enough and its width is below the limit

#### Scenario: Start refused for missing context
- **WHEN** a member lacks a gate context for its current stage or for an agent stage it can reach
- **THEN** Start is refused with each missing member and stage, and validation reports the same list before Start

#### Scenario: Stop receipt
- **WHEN** the planner stops a plan, with or without `halt_in_flight`
- **THEN** the receipt lists only the members that received the halt message, each with identifier, title, and stage, or none

#### Scenario: Read a slice of the plan
- **WHEN** the caller reads a plan with a card filter or a changed-since filter
- **THEN** the result carries only the matching gates, with the paragraph each member receives and its wake and release state
- **AND** a read with `include: "full"` returns the whole plan, the form a patch is authored against

#### Scenario: Read the summary
- **WHEN** the caller reads a plan with no filter and no `include`
- **THEN** the result carries the header, the activation with its limit and message, the counts, and one line per member with its stage, wake state, time since the wake without a move, and open gates
- **AND** each line states whether the member can be woken now and, when it cannot, the first milestone it still needs as a card and stage, how many more it needs, or the reason it waits
- **AND** the summary of a 44-member plan whose members are all blocked stays under 8 KB
- **AND** `members` is always the list of member identifiers and the wake eligibility report is a separate field
- **AND** no gate paragraph is included

#### Scenario: Create a card for planned first execution
- **WHEN** an authorized planner calls `create_card` with `coordination_plan_id` for an editable plan in the destination card's Hub and project
- **THEN** the card and plan membership become visible together and creation does not start execution
- **AND** an invalid or conflicting plan leaves no new card or execution
- **AND** omitting the parameter preserves ordinary card creation

#### Scenario: Report a gate without moving the card
- **WHEN** an agent lists routes or declares a configured destination targeted by a plan gate
- **THEN** the receipt distinguishes a gate or actual hold from a missing workflow route and states that the entry will be held in the destination
- **AND** the call does not move the card or send the paragraph
