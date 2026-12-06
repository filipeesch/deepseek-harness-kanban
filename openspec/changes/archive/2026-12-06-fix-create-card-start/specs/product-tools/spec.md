# Spec Delta

## MODIFIED Requirements

### Requirement: Tool writes follow the same task behavior as the board

Task creation through `create_card` SHALL use the specified board's configured initial stage and SHALL require a project owned by that board's Hub. The tool SHALL require an explicit nonblank `board_id` and a nonblank Markdown `description` in every conversation, and SHALL reject missing, empty, whitespace-only, or invalid values with an actionable problem before creating a card or writing attachments. Task creation SHALL accept an auto-mode option and SHALL persist the selected value.

A successful `create_card` call SHALL return the persisted task, including its identifier, board, and Hub, without waiting for the preparation or dispatch of the first agent execution. When the saved initial stage has an agent entry instruction, the host SHALL start preparation in the background using the existing default worktree and first conversation behavior and dispatch that entry's instruction without a countdown. The host SHALL NOT dispatch an instruction for an entry that no longer matches the queued start. When the initial stage has no agent entry instruction, creation SHALL NOT start an agent; scripted activation remains governed by `scripted-steps`.

The creation receipt SHALL distinguish a queued agent start from one that does not apply; it SHALL NOT claim that the instruction has already been dispatched. A subsequent `get_card` SHALL report the creation-triggered agent start outcome independently of waiting for that start: pending, dispatched, failed with an actionable problem, or not applicable. A dispatched outcome SHALL mean the instruction was accepted for delivery, not that the agent finished. A failed preparation or dispatch SHALL preserve the card and, if its original entry is still current, leave the entry unresolved. The host SHALL NOT create another card or automatically retry a failed start.

Tool editing SHALL allow title and description changes at any stage, including for tasks with worktrees, without automatically messaging task conversations. Tool changes SHALL affect the same task data shown in the active board UI.

#### Scenario: Create in an instructed initial stage

- **WHEN** an authorized call creates a valid card on a board whose initial stage has an agent entry instruction, and preparation or dispatch is blocked
- **THEN** the call returns the persisted card identifier and destination while that operation is still blocked
- **AND** a detailed read identifies the start as pending without waiting for it
- **AND** when preparation and dispatch succeed, a detailed read reports the dispatch and the original instruction is sent once

#### Scenario: Create without triggering task execution

- **WHEN** an authorized board tool creates a task whose initial stage has no entry action
- **THEN** the task appears in that stage with the requested project and task text
- **AND** the receipt and detailed read report that no first agent execution applies
- **AND** creation does not initiate an agent execution

#### Scenario: Create with auto mode

- **WHEN** an authorized board tool creates a task with auto mode enabled
- **THEN** the task is persisted with auto mode enabled
- **AND** the start rule applies independently of the auto-mode value

#### Scenario: Report a failed start

- **WHEN** first-execution preparation or stage-instruction dispatch fails after the creation receipt
- **THEN** the detailed read reports an actionable failure
- **AND** the original card remains and its still-current initial entry is unresolved
- **AND** there is no duplicate card and no automatic retry

#### Scenario: Reject incomplete creation inputs

- **WHEN** an agent in a task conversation or an ordinary DSH chat omits the destination or description, or supplies either as empty or whitespace-only
- **THEN** the tool identifies the invalid input
- **AND** it creates no card, writes no attachments, and starts no execution
- **AND** it does not fall back to the caller's board

#### Scenario: Do not start a replaced entry

- **WHEN** the saved initial entry moves or its instruction is replaced before the queued start can dispatch
- **THEN** the old instruction is not dispatched for the new entry
- **AND** the saved card can be read by the identifier from the creation receipt

#### Scenario: Reject a project from another Hub
- **WHEN** a board tool receives a project identifier that is not owned by the board's Hub
- **THEN** the task is not created
- **AND** the tool reports the scope mismatch

#### Scenario: Edit an existing task outside Backlog
- **WHEN** an authorized board tool edits the title or description of a task outside Backlog that has a worktree
- **THEN** the updated text is reflected in that task's board data
- **AND** the edit does not automatically send a message to its conversations or initiate an execution

### Requirement: Availability outside task-bound chats

Board and task read tools SHALL be available in task conversations and ordinary DSH chats. Creating or editing a task SHALL NOT require the calling chat to be associated with a task card. Board administration writes SHALL be available only in an ordinary DSH chat that is not owned by a task; a session owned by a task, including a subagent descendant of a task conversation, SHALL be rejected without changing board state. Board-scoped tools SHALL require an explicitly discovered board identifier in an ordinary DSH chat and SHALL resolve it from the task in a task conversation for reads. `create_card` SHALL require it explicitly in both conversation kinds. Deleting a task through `delete_card` SHALL be available in both, and SHALL resolve its Hub scope from the task in a task conversation and from an explicit Hub identifier otherwise. Team file tools SHALL be available in task conversations and ordinary DSH chats alike, SHALL resolve the Hub from the task in a task conversation, and SHALL NOT require a board identifier or a task identifier. `send_task_message` SHALL be available only inside a conversation associated with a task. An ordinary DSH chat, a session that no task owns, and a subagent descendant of a task conversation SHALL be rejected with an actionable error without delivering anything.

#### Scenario: Use board tools from an ordinary DSH chat

- **WHEN** a user asks for a supported board operation in an ordinary DSH chat
- **THEN** the agent can discover a Hub and board with the approved tools
- **AND** it can perform the operation with the discovered board identifier without first opening or creating a task-bound conversation

#### Scenario: Use board tools from a task conversation

- **WHEN** a user asks for a supported board read operation within a task conversation
- **THEN** the same approved read operation set is available there
- **AND** the board identifier can be inferred from the task

#### Scenario: Delete a card from an ordinary DSH chat

- **WHEN** a user in an ordinary DSH chat asks an agent to delete a card and the agent names the Hub that owns it
- **THEN** the deletion is admitted for that card
- **AND** a card in another Hub is refused rather than deleted

#### Scenario: Delete a card from a task conversation

- **WHEN** a user in a task conversation asks an agent to delete a card that belongs to the same Hub
- **THEN** the Hub scope is resolved from the calling conversation without an explicit Hub identifier
#### Scenario: Reject board administration from a task conversation

- **WHEN** an agent invokes `create_board`, `update_board`, `edit_board_yaml`, or `delete_board` from a task conversation or from a subagent descendant of one
- **THEN** the tool rejects the request with an actionable error
- **AND** no board is created, changed, or deleted

#### Scenario: Do not require a board for Hub discovery

- **WHEN** an agent calls `list_hubs`
- **THEN** the tool returns the Hubs available to the installation
- **AND** it does not require a board or a native workspace

#### Scenario: Use team file tools from either conversation kind

- **WHEN** a user asks an agent to read or change a Hub's team file from a task conversation or from an ordinary DSH chat
- **THEN** the tool resolves the Hub for that conversation and reports the storage's team file support
- **AND** no board identifier or task identifier is required

#### Scenario: Reject a cross-card message outside a task conversation

- **WHEN** an agent invokes `send_task_message` from an ordinary DSH chat or from a session that no task owns
- **THEN** the tool rejects the request with an actionable error
- **AND** nothing is delivered

#### Scenario: Reject a cross-card message from a subagent descendant

- **WHEN** an agent invokes `send_task_message` from a subagent descendant of a task conversation
- **THEN** the tool rejects the request with an actionable error
- **AND** nothing is delivered

### Requirement: Board-anchored discovery and scope

The plugin SHALL expose `list_hubs` so an agent can discover Hubs, and `list_boards` so an agent can discover the boards of a Hub. Board-scoped tools SHALL accept a board identifier and SHALL resolve the board's Hub and project registry from it. The plugin SHALL provide `list_projects`, `get_workflow_summary`, `list_cards`, and `create_card` with the board identifier as their scope. `list_cards` SHALL also accept a Hub identifier that selects every board of that Hub. `get_card`, `get_cards`, `edit_card`, and the note tools SHALL accept task identifiers and resolve each task's owning board and Hub. A task conversation SHALL allow the board identifier to be omitted for board-scoped reads and SHALL resolve it from the task. `create_card` SHALL require the destination board identifier explicitly regardless of the calling conversation. An ordinary DSH chat SHALL require an explicitly discovered board or Hub identifier for a card listing. `list_projects` SHALL return every project owned by the board's Hub and SHALL state, for each project, whether that project may create a card on the requested board. `get_workflow_summary` SHALL report the board's project scope, including the state where the board allows no project. `create_card` SHALL reject a project that the destination board does not allow with an actionable problem, before any task is created.

#### Scenario: Discover Hubs and boards before writing

- **WHEN** an agent in an ordinary DSH chat needs to create a task
- **THEN** it can call `list_hubs`, then `list_boards` with a discovered Hub identifier
- **AND** it passes a discovered board identifier and a project identifier from that board's Hub to `create_card`

#### Scenario: Read a board summary

- **WHEN** an agent calls `get_workflow_summary` with a board identifier
- **THEN** the result includes that board's name, Hub, and workflow stages without task counts
- **AND** the result reports the board's project scope

#### Scenario: List projects for a board

- **WHEN** an agent calls `list_projects` with a board identifier
- **THEN** the result contains only projects owned by the board's Hub
- **AND** each project states whether it may create a card on that board

#### Scenario: Report a board that allows no project

- **WHEN** an agent calls `get_workflow_summary` for a board restricted to no project
- **THEN** the result reports that the board accepts no new task
- **AND** `list_projects` reports that no project may create a card on that board

#### Scenario: Reject a project the board does not allow

- **WHEN** an agent calls `create_card` with a project that the destination board does not allow
- **THEN** no task is created
- **AND** the tool reports an actionable problem naming the board and the project

#### Scenario: List the cards of a whole Hub

- **WHEN** an agent calls `list_cards` with a Hub identifier
- **THEN** the result contains cards from every board of that Hub
- **AND** each card reports the board it belongs to

#### Scenario: Use a task conversation's board

- **WHEN** an agent calls a board-scoped read tool from a task conversation without a board identifier
- **THEN** the plugin resolves the board from that task
- **AND** the agent does not need the native workspace to choose a Hub

#### Scenario: Reject an ambiguous or missing board

- **WHEN** an ordinary DSH chat calls a board-scoped tool without a board identifier
- **THEN** the tool rejects the request with an actionable error
- **AND** no board is chosen from the active UI selection or a default

#### Scenario: Reject a listing with no scope

- **WHEN** an ordinary DSH chat calls `list_cards` with neither a board identifier nor a Hub identifier
- **THEN** the tool rejects the request with an actionable error

#### Scenario: Return identity in results

- **WHEN** a board or card tool returns a board or task
- **THEN** the result includes the board identifier and the Hub identifier needed for a subsequent scoped call
