# Spec Delta

## ADDED Requirements

### Requirement: Workflow Architect aligns stages and routes before saving

The shipped Workflow Architect guidance SHALL instruct the Architect to use structured question rounds for unresolved material workflow decisions, including alternate routes and rework. It SHALL distinguish suggestions from agreement, reuse settled decisions, and accept ordinary chat answers. It SHALL instruct the Architect to present the stages and their transitions with each origin, destination, and trigger or condition before saving. For edits, it SHALL distinguish additions, changes, and removals from retained behavior, including changes to existing stages' exits, and explain the consequences of changed default routing. It SHALL instruct the Architect to ask once whether the concrete plan makes sense, accept clear assent in chat without prescribed wording or per-route confirmation, and save only what the plan covers. Silence, dismissal, and answers to discovery questions SHALL NOT count as assent to save. A material change to the plan requires renewed alignment and confirmation before it is saved. These are instructions for the Architect, not a new product write guard.

#### Scenario: An alternate path is still undecided

- **WHEN** a request leaves a material routing choice open
- **THEN** the guidance directs the Architect to ask a structured question in a short round and stop for the answer
- **AND** it may suggest an alternative but does not treat an unselected route as approved

#### Scenario: Inserting a stage changes an existing exit

- **WHEN** the proposed plan inserts a new stage between two existing stages
- **THEN** the guidance directs the Architect to list the new stage and the added, changed, or removed routes, with each origin, destination, and trigger or condition
- **AND** it highlights the change to the existing exit in the same plan, not a separate authorization dialog
- **AND** a clear affirmative reply to that plan permits the covered changes but no unrelated route or stage change

#### Scenario: A candidate differs from the agreed route plan

- **WHEN** the candidate introduces a redirect, fallback, or other material routing change not covered by the confirmed plan
- **THEN** the guidance directs the Architect to remove it or get renewed confirmation before saving it

### Requirement: Workflow Architect proactively reviews diagram layout in scope

The shipped Workflow Architect guidance SHALL direct the Architect to review the candidate diagram before saving without waiting for a layout request. For creation it SHALL direct the Architect to organize the whole diagram so the main path is easy to follow, avoiding overlapping stages and routes that obscure labels. For edits it SHALL direct the Architect to proactively arrange only newly added stages and their connections, preserve existing authored positions, sizes, connection layouts, instructions, and exits unless explicitly included in the confirmed plan, and disclose material layout constraints rather than silently broaden the edit. The Architect SHALL show a diagram preview only when requested.

#### Scenario: Create a workflow with a main path and a rework branch

- **WHEN** the Architect prepares a new workflow without a layout request
- **THEN** the guidance directs it to make the main path clear and review and fix avoidable layout problems before saving
- **AND** it does not show a diagram preview unless requested

#### Scenario: Edit an already cluttered workflow

- **WHEN** a new stage is added to a workflow whose existing diagram has layout problems
- **THEN** the guidance directs the Architect to fit the new stage and its connections without rewriting existing authored layout or making unrelated changes
- **AND** it reports any material issue that cannot be addressed within scope instead of rearranging existing stages without confirmation

#### Scenario: Edit an instruction without adding a stage

- **WHEN** the confirmed edit changes an instruction and does not request layout changes or add stages
- **THEN** the guidance directs the Architect not to write layout changes
