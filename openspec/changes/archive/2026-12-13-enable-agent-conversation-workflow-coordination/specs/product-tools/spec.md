# Spec Delta

## MODIFIED Requirements

### Requirement: Availability outside task-bound chats

Board and task read tools SHALL be available in task conversations and ordinary DSH chats. Creating or editing a task SHALL NOT require the calling chat to be associated with a task card. Board administration writes SHALL be available only in an ordinary DSH chat that is not owned by a task; a session owned by a task, including a subagent descendant of a task conversation, SHALL be rejected without changing board state. Board-scoped tools SHALL require an explicitly discovered board identifier in an ordinary DSH chat and SHALL resolve it from the task in a task conversation for reads. `create_card` SHALL require it explicitly in both conversation kinds. Deleting a task through `delete_card` SHALL be available in both, and SHALL resolve its Hub scope from the task in a task conversation and from an explicit Hub identifier otherwise. Team file tools SHALL be available in task conversations and ordinary DSH chats alike, SHALL resolve the Hub from the task in a task conversation, and SHALL NOT require a board identifier or a task identifier. `read_conversation` SHALL be available to authorized agents in task conversations and ordinary DSH chats. `send_task_message` SHALL support a task conversation or an authorized standalone DSH chat, under the addressing and access constraints in the task messages contract.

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

- **WHEN** an agent outside a task conversation invokes `send_task_message` without standalone authorization for the target
- **THEN** the tool refuses the request and delivers nothing

#### Scenario: Address a task from an authorized standalone chat

- **WHEN** an authorized standalone DSH agent invokes `send_task_message` with an explicit target task
- **THEN** the tool addresses the task without requiring a sending card

#### Scenario: Reject a cross-card message from a subagent descendant

- **WHEN** an agent invokes `send_task_message` from a subagent descendant of a task conversation
- **THEN** the tool rejects the request with an actionable error
- **AND** nothing is delivered

### Requirement: Compact and detailed card read payloads

The plugin SHALL distinguish two card read payloads. `list_cards` and `get_cards` SHALL return the compact payload, which carries the task's identity, board, project, stage, position, auto mode, pending transition, recorded transition, instruction marker, worktree summary, activity, and relation references, and SHALL NOT carry the task description and SHALL NOT carry the task's attachments. `get_card` SHALL return the detailed payload, which carries the compact fields plus the task description, the task's attachments, the project record, the board and Hub identity, the incoming and outgoing relations with the other card's identifier, title and stage, and the epic roll-up when the card is an epic. The detailed payload SHALL list its conversations by session ID with agent, open or closed state, and current stage ownership; existing session ID and closed-session fields SHALL remain available. The tool description SHALL identify the index and direct the caller to the separately authorized transcript read. A card read SHALL NOT fetch or include message bodies.

Each reported attachment SHALL carry its display name, its exact byte length, and a path the agent can read with its own file tools. Reporting the attachments in the detailed payload is what lets an agent discover a file added to the task after its conversation began.

A relation reference in the compact payload SHALL carry the relation identifier, its type, its direction relative to that card, and the other task identifier. The direction SHALL be outgoing or incoming for a directed type and symmetric for a type that has no direction.

Removing the description from the compact payload SHALL NOT remove it from the task search filter: a title-and-description query SHALL still match a card whose description contains the query text.

#### Scenario: Omit the description from a listing

- **WHEN** an agent lists cards of a board or Hub
- **THEN** no returned card carries its description
- **AND** no returned card carries its attachments
- **AND** each returned card carries its relation references

#### Scenario: Read the description through the detail read

- **WHEN** an agent reads one card
- **THEN** the result carries that card's description

#### Scenario: Search a description that the listing omits

- **WHEN** an agent lists cards with a query that occurs only in a card's description
- **THEN** that card is returned

#### Scenario: Report a relation reference

- **WHEN** an agent lists a card that is the epic of another card and is related to a third card
- **THEN** the compact payload reports both relations with their identifier, type, direction, and the other task identifier

#### Scenario: Read a card's attachments through the detail read

- **WHEN** an agent reads one card that has attachments
- **THEN** the result reports each attachment with its display name, byte length, and readable path

#### Scenario: Discover a file added after the conversation began

- **WHEN** the user adds an attachment after the task's conversation began and an agent then reads the task in detail
- **THEN** that attachment is reported with its display name, byte length, and readable path

#### Scenario: Discover the executor conversation without fetching its history

- **WHEN** an agent uses `get_card` on a card with a stage owner, an unrelated side conversation, and a closed conversation
- **THEN** the current responsible session, side session, and closed session are distinguishable in the index
- **AND** the existing session fields remain available and no message body is fetched

### Requirement: Per-task activity in card read payloads

Every card read payload SHALL report the task's activity, aggregated over the task's open conversations from the native conversation facts the host owns. The activity SHALL report whether any owned agent is running, the union of pending user work kinds, the number of queued prompts, the number of background activities, and, for each open conversation that has settled at least one turn, that conversation's identifier and its last settled turn outcome.

Activity SHALL NOT be persisted in the Hub, SHALL NOT be written by a read, and SHALL NOT change a task. When the native facts cannot be read, the payload SHALL report the activity as unavailable and SHALL NOT fail the read and SHALL NOT report the task as idle.

A card listing SHALL NOT wait for a native read that has not resolved yet: a listed task whose facts are not yet resolved SHALL report its activity as unavailable. A single-card read SHALL use native activity facts without fetching message bodies. When those facts cannot be obtained without reading bodies, it SHALL indicate unavailable activity. The cross-card delivery result SHALL still perform the durable read, so its activity reflects a read made for that call.

#### Scenario: Report a running task

- **WHEN** an agent reads a card whose conversation has an agent turn in progress
- **THEN** the payload reports the task as running

#### Scenario: Distinguish a settled turn from a running one

- **WHEN** an agent reads a card whose conversation settled its last turn and has no work in progress
- **THEN** the payload reports the task as not running
- **AND** it reports that conversation's last settled turn outcome

#### Scenario: Report pending user work

- **WHEN** a task's conversation awaits a decision question or an approval
- **THEN** the payload reports the pending user work kinds

#### Scenario: Report unavailable activity without failing the read

- **WHEN** the native conversation facts cannot be read for a task
- **THEN** the read succeeds and reports the activity as unavailable

#### Scenario: Do not wait on a cold native read in a listing

- **WHEN** an agent lists cards before the host has resolved a conversation's facts
- **THEN** the listing returns without waiting for that read
- **AND** the affected task reports its activity as unavailable

#### Scenario: Report the activity of a closed conversation as absent

- **WHEN** a task's only conversation is closed and its facts still report a running turn
- **THEN** the card reports the task as not running
- **AND** the closed conversation contributes nothing to the task's activity
