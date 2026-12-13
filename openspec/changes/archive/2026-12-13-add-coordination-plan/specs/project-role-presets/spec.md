# Project Role Presets Delta

## MODIFIED Requirements

### Requirement: The manager surface stays inside the board

The manager preset SHALL expose no file tool, no shell tool, no web tool, and no delegation tool. Its
composable tools SHALL be the product tools its role allows, the structured-question tool, and the
tools its own skill loading needs. It SHALL NOT write a card: the manager SHALL have no tool that
creates or edits a card, or creates, patches, starts, or stops a Coordination Plan, and a planning change of scope or requirements SHALL therefore be
requested from the planner rather than applied by the manager. The manager MAY write a shared task
note, send a message to another task, declare its own task's next transition, and pause or resume its
own task's automatic advance. The manager SHALL NOT be composed with the tools of any MCP server, so
every server stays out of its reach unless a future change composes one deliberately.

#### Scenario: No repository capability

- **WHEN** the manager's declared tool set is read
- **THEN** it contains no file, shell, web, or delegation tool
- **AND** it contains no tool whose name belongs to an MCP server

#### Scenario: Card writes are unavailable

- **WHEN** the manager attempts to change a card's title, description or author or activate a Coordination Plan
- **THEN** no tool for that change exists in its declared tool set

#### Scenario: Notes, messages, routing, and the pause control remain

- **WHEN** the manager's declared tool set is read
- **THEN** it contains the note tools, `send_task_message`, `list_allowed_transitions`, `set_next_transition`, `pause_task`, and `resume_task`

### Requirement: Each role declares the product tools it receives

Each project-role preset SHALL declare, in its own composition, the allowlist of product tool names
its role receives. Every product tool outside that allowlist SHALL be absent from that agent's
declared tool set, in the terms stated by Product tools are declared per role in `product-tools`.
The planner's allowlist SHALL cover board, card, and project reading, card creation, editing, and
deletion, Coordination Plan tools, shared notes, task messages, transitions, pause and resume, team files
including deletion, the plan file tools, and the structured-question tool. The manager's allowlist
SHALL cover board, card, and project reading, shared notes, task messages, transitions, pause and
resume, and the structured-question tool. Neither role's allowlist SHALL cover board administration
or workflow authoring, and neither SHALL include the host's native question tool, so a question to
the person goes through the structured-question tool. The manager's allowlist SHALL NOT carry the
plan file tools.

The planner SHALL hold card deletion, because the role that agrees a project card breakdown is
the role that has to retire a card the person dropped. The manager SHALL NOT hold it, because the
manager writes nothing on cards.

#### Scenario: A tool outside the allowlist is absent

- **WHEN** either role's declared tool set is read
- **THEN** every product tool it declares appears in that role's allowlist
- **AND** no product tool outside the allowlist is declared

#### Scenario: The manager cannot create a card

- **WHEN** the manager's allowlist is read
- **THEN** it does not contain the card creation or card editing tool names

#### Scenario: The manager cannot delete a card

- **WHEN** the manager's allowlist is read
- **THEN** it does not contain the card deletion tool name
- **AND** a manager conversation that needs a card removed asks the person or the planner instead

#### Scenario: The planner can delete a card

- **WHEN** the planner's allowlist is read
- **THEN** it contains the card creation, card editing, and card deletion tool names
- **AND** it still contains no board administration or workflow authoring tool

#### Scenario: The manager cannot write a plan

- **WHEN** the manager's allowlist is read
- **THEN** it does not contain `write_plan` or `patch_plan`

#### Scenario: Questions go through the structured-question tool

- **WHEN** either role's allowlist is read
- **THEN** it contains the structured-question tool
- **AND** it does not contain the host's native question tool
