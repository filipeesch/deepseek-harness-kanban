# Product Tools Specification

## Purpose

Allow agents to discover Hubs, boards, and projects, inspect board-scoped tasks, perform explicitly requested task text changes and board administration, pause and resume a task's automatic advance, create, list, and tag-aware update shared task notes, and send explicitly requested messages between task conversations in the same Hub, without exposing task movement, task deletion, or Hub administration.

Reference note: Railyin's [card tool definitions](<https://github.com/filipeesch/railyin/blob/a25520f4c5a91c24b359fce34ce9f553b9d6823c/src/bun/engine/card-tool-definitions.ts#L16-L126>) provide reference terminology, not a fixed tool-name or JSON-schema contract for this plugin.

## Requirements

### Requirement: Restricted board tool surface

The plugin SHALL expose tools for discovering Hubs, boards, and projects; reading board and task information, including reading several tasks in one call through `get_cards`; creating tasks; editing task titles and descriptions; deleting a task through `delete_card`; creating, listing, and tag-aware updating of shared task notes; reading the transitions available from a task's current stage and declaring, with a reason, the transition that task will follow next through `list_allowed_transitions` and `set_next_transition`; pausing and resuming a task's automatic advance through `pause_task` and `resume_task`; administering the boards of a Hub through `create_board`, `update_board`, `edit_board_yaml`, and `delete_board`, together with the concise `get_workflow_summary`; searching, reading, creating, editing, and deleting the Hub's team files through `search_team_files`, `read_team_file`, `create_team_file`, `edit_team_file`, and `delete_team_file`; sending a message from a task conversation to another task in the same Hub through `send_task_message`; and, for the workflow architect, reading a board's exact workflow document and one of its stages through `get_board_yaml` and `get_stage`, authoring stages through `set_stage_prompt`, `set_stage_routes`, `set_layout`, `add_stage`, and `remove_stage`, writing one stage's scripted configuration through `set_stage_script`, reviewing a supplied document without saving it through `validate_workflow`, running one stage's authored program in an isolated test execution through `test_script`, reading one task's scripted execution state and the reason a saved result is held through `get_script_execution`, comparing a board's local document with the version this installation last applied from the team through `diff_published_board`, measuring a workflow through `get_route_stats`, `render_workflow_diagram`, and `layout_metrics`, and reading a board's revision history through `list_board_revisions`, `diff_board_revisions`, and `revert_board`. Its product tool surface SHALL NOT include moving tasks, deleting notes, Hub creation, rename, or deletion, decision-ledger tools, or a plugin-owned TODO checklist. Neither declaring a transition nor pausing a task SHALL move a task, change its stage or position, send a message, or start an execution during the call; an ordinary declared transition SHALL be followed by the task's next completed turn, while an exceptional declaration is bound to its originating completed turn as specified below.

The document, stage, authoring, measurement, revision, scripted-execution, validation, and comparison tools SHALL be declared only for an agent whose preset is the workflow architect preset. For every other calling agent they SHALL be absent from the declared tool set and SHALL NOT be dispatchable, and the plugin SHALL NOT merely refuse them at call time while still declaring them.

#### Scenario: Inspect the relation tool names

- **WHEN** an agent inspects the product catalog after upgrade
- **THEN** neither `create_relation` nor `delete_relation` is declared

#### Scenario: Do not change a card by writing a relation

- **WHEN** a caller attempts to dispatch a retired relation write
- **THEN** no card changes, moves, sends a message, or starts execution

#### Scenario: Discover available product operations

- **WHEN** an agent receives the plugin's board and note tools
- **THEN** Hub, board, and project discovery, board and task reading, reading several tasks in one call, task creation, task text editing, task deletion, shared note creation, listing, and tag-aware updating, transition discovery and declaration, task pause and resume, board creation, board rename, board workflow reading and writing, empty-board deletion, team file search, reading, creation, editing, and deletion, and cross-card message sending are available operations
- **AND** board movement, note deletion, Hub administration, decision-ledger operations, and a plugin-owned TODO checklist are not exposed as part of that tool surface

#### Scenario: Inspect the board administration tool names

- **WHEN** an agent receives the plugin's board administration tools
- **THEN** the surface contains `create_board`, `update_board`, `edit_board_yaml`, and `delete_board`
- **AND** no tool creates, renames, or deletes a Hub

#### Scenario: Inspect the task pause tool names

- **WHEN** an agent receives the plugin's task control tools
- **THEN** the surface contains `pause_task` and `resume_task`
- **AND** no tool turns a task's auto mode on or off

#### Scenario: Inspect the card deletion tool name

- **WHEN** an agent receives the plugin's card tools
- **THEN** the surface contains `delete_card`
- **AND** it contains no tool that deletes several tasks in one call, and no tool that removes a task's worktree alone

#### Scenario: Do not move a task by recording a transition

- **WHEN** an agent records the transition a task will follow next
- **THEN** the task remains in its current stage and position while the call runs
- **AND** an ordinary declaration decides the destination of the request the next completed turn can admit, subject to coordination gates, while an exceptional declaration is subject to its originating-turn identity and admission guards

#### Scenario: Do not move a task by pausing it

- **WHEN** an agent pauses or resumes a task
- **THEN** the task remains in its current stage and position
- **AND** no message is sent and no agent execution starts

#### Scenario: Expose team file operations

- **WHEN** an agent receives the plugin's product tools for a Hub bound to a storage that supports team files
- **THEN** searching, reading, creating, editing, and deleting the Hub's team files are available operations
- **AND** moving a team file to another path, restoring a deleted team file, and browsing the storage outside the team files directory are not exposed

#### Scenario: Expose the cross-card message tool

- **WHEN** an agent receives the plugin's product tools inside a task conversation
- **THEN** `send_task_message` is available as an operation
- **AND** the tool surface still exposes no moving or deleting of tasks and no Hub administration

#### Scenario: Expose the workflow design tools to the workflow architect

- **WHEN** an agent whose preset is the workflow architect preset receives the plugin's tools
- **THEN** `get_board_yaml`, `get_stage`, `set_stage_prompt`, `set_stage_routes`, `set_layout`, `add_stage`, `remove_stage`, `set_stage_script`, `validate_workflow`, `test_script`, `get_script_execution`, `diff_published_board`, `get_route_stats`, `render_workflow_diagram`, `layout_metrics`, `list_board_revisions`, `diff_board_revisions`, and `revert_board` are declared operations
- **AND** the board administration and task tools remain declared subject to the existing role policy

#### Scenario: Withhold the workflow design tools from every other agent

- **WHEN** an agent whose preset is not the workflow architect preset, including a task conversation, receives the plugin's tool declarations
- **THEN** none of the document, stage, authoring, measurement, revision, scripted-execution, validation, or comparison tools is declared
- **AND** a request naming one of them is not dispatched
- **AND** other board administration and task tools are declared only when the calling preset allows them

#### Scenario: Offer no script retry or execution control to an agent

- **WHEN** a workflow architect receives the plugin's tools for a board that holds a scripted stage
- **THEN** the surface exposes reading that stage's execution state and running an isolated test execution
- **AND** it exposes no operation that retries the delivery of a saved result, starts a real execution, stops a real execution, approves an executable version, or edits an entry's parameter values

### Requirement: Note tools support tags
The plugin's note tools SHALL operate on the same shared task note collection as the Notes section and SHALL support tags with the same normalization rules. `create_note` and `update_note` SHALL accept an optional tag collection, and every returned note SHALL include its tags. `list_notes` SHALL accept an optional tag collection and SHALL return the notes that have any of those tags, comparing both stored and requested values after normalization. An empty tag collection SHALL apply no filter. `update_note` SHALL allow changing only tags, changing only content, or changing both, and SHALL require at least one of content or an explicit tag collection. An omitted tag collection SHALL preserve existing tags, and an explicitly empty collection SHALL clear them. The note tool surface SHALL NOT add a tool that deletes a note.

#### Scenario: Create a note with tags
- **WHEN** an agent creates a note with the tags ` Design ` and `TODO`
- **THEN** the note is stored with the tags `design` and `todo` and the result includes them

#### Scenario: List notes filtered by one tag
- **WHEN** an agent lists the notes of a task with the tag `design` and notes exist with `design` and `architecture`
- **THEN** only the notes tagged `design` are returned

#### Scenario: List notes filtered by several tags
- **WHEN** an agent lists notes with the tags `design` and `architecture`
- **THEN** notes tagged with either value are returned

#### Scenario: List notes without a filter
- **WHEN** an agent lists notes without a tag collection
- **THEN** every note of the task is returned regardless of tags

#### Scenario: Empty tag collection applies no filter
- **WHEN** an agent lists notes with an explicitly empty tag collection
- **THEN** every note of the task is returned

#### Scenario: Tag filtering is normalized
- **WHEN** an agent lists notes with the tag `Design` and a note has the tag `design`
- **THEN** the note is returned

#### Scenario: Update only the tags
- **WHEN** an agent updates a note with a tag collection and no content
- **THEN** the note's tags are replaced and its Markdown content is unchanged

#### Scenario: Update only the content
- **WHEN** an agent updates a note with content and no tag collection
- **THEN** the content changes and the existing tags are preserved

#### Scenario: Empty tag collection clears tags
- **WHEN** an agent updates a note with an explicitly empty tag collection
- **THEN** the note has no tags and its content is unchanged

#### Scenario: Update without content or tags is rejected
- **WHEN** an agent updates a note without content and without a tag collection
- **THEN** the tool reports a validation error and the note is unchanged

#### Scenario: Note reads include tags
- **WHEN** an agent reads a note with tags
- **THEN** the returned note includes the tag collection

### Requirement: Explicit user intent without a second product confirmation

Creating, editing, or deleting a task, creating, renaming, editing, or deleting a board, and creating, editing, or deleting a Hub's team file SHALL require an explicit user request for that change. Sending a cross-card message and declaring a transition SHALL require the user's explicit request in that conversation, an explicit direction in the stage instruction delivered to it, or an explicit request in a cross-card message from another task. The plugin SHALL NOT add another product-specific approval dialog for a write that the user, that stage instruction, or that peer request explicitly requested. This requirement SHALL NOT bypass native DSH permission behavior, and a cross-card message received from another task SHALL NOT satisfy it for any change other than declaring a transition.

Deleting a task through `delete_card` SHALL require the user's explicit request in the calling conversation and nothing weaker: neither a stage instruction delivered to that conversation, nor a cross-card message from another task, nor the agent's own judgement SHALL authorize it. The tool's `confirmed` parameter SHALL carry the agent's assertion of that request, and a call without it SHALL be refused before any operation is recorded.

#### Scenario: Write a relation directed by the stage instruction

- **WHEN** a legacy stage instruction directs an agent to create a relation
- **THEN** that instruction cannot authorize a retired relation write or a Coordination Plan edit

#### Scenario: Do not write relations unsolicited

- **WHEN** an agent attempts to record progress as a relation or a coordination rule without explicit user intent
- **THEN** the relation tool is absent and the plan write is not authorized

#### Scenario: Create a task at the user's request

- **WHEN** the user explicitly asks an agent to create a task and the agent invokes the corresponding board operation
- **THEN** the requested task can be created without an additional product-specific confirmation dialog

#### Scenario: Edit a task at the user's request

- **WHEN** the user explicitly asks an agent to change a task's title or description and the agent invokes the corresponding board operation
- **THEN** the requested text change can be applied without an additional product-specific confirmation dialog

#### Scenario: Create a board at the user's request

- **WHEN** the user explicitly asks an agent to create a board in a Hub and the agent invokes `create_board`
- **THEN** the requested board can be created without an additional product-specific confirmation dialog

#### Scenario: Delete a board at the user's request

- **WHEN** the user explicitly asks an agent to delete an empty board and the agent invokes `delete_board` with confirmation
- **THEN** the requested board can be deleted without an additional product-specific confirmation dialog

#### Scenario: Delete a task at the user's request

- **WHEN** the user explicitly asks an agent in that conversation to delete a task and the agent invokes `delete_card` with the confirmation assertion
- **THEN** the deletion is admitted without an additional product-specific confirmation dialog

#### Scenario: Refuse a deletion the stage instruction only implies

- **WHEN** the stage instruction delivered to the calling conversation names a card as no longer needed and the agent invokes `delete_card`
- **THEN** the call is refused because no user in that conversation requested the deletion
- **AND** no operation is recorded

#### Scenario: Refuse a deletion without the confirmation assertion

- **WHEN** an agent invokes `delete_card` without `confirmed`
- **THEN** the call is refused before any operation is recorded
- **AND** the card is unchanged

#### Scenario: Do not delete on a peer message

- **WHEN** a cross-card message asks the receiving agent to delete the card it works on or any other card
- **THEN** `delete_card` still requires the user in the receiving conversation to request that deletion
- **AND** the message alone authorizes no deletion

#### Scenario: Do not use cards for unsolicited agent tracking

- **WHEN** an agent has no explicit user request to create, edit, or delete a board task or a board
- **THEN** the plugin's board tools do not authorize that change merely to track the agent's own work

#### Scenario: Edit a team file at the user's request

- **WHEN** the user explicitly asks an agent to change a document in the Hub's team files and the agent invokes the corresponding team file tool
- **THEN** the requested change can be applied without an additional product-specific confirmation dialog

#### Scenario: Do not use team files for unsolicited agent bookkeeping

- **WHEN** an agent has no explicit user request to create, edit, or delete a team file
- **THEN** the plugin's team file tools do not authorize that change merely to record the agent's own progress

#### Scenario: Send a cross-card message at the user's request

- **WHEN** the user explicitly asks an agent to send a message to another task and the agent invokes `send_task_message`
- **THEN** the requested message can be delivered without an additional product-specific confirmation dialog

#### Scenario: Send a cross-card message directed by the stage instruction

- **WHEN** the stage instruction delivered to the calling conversation explicitly directs a message to another task and the agent invokes `send_task_message`
- **THEN** the message can be delivered without an additional product-specific confirmation dialog
- **AND** the user is not asked to authorize it separately

#### Scenario: Do not message another card unsolicited

- **WHEN** an agent has neither an explicit user request nor a stage-instruction direction to message another task
- **THEN** the plugin's cross-card message tool does not authorize that message merely to record the agent's own progress

#### Scenario: Do not write on a peer message

- **WHEN** a cross-card message asks the receiving agent to create, edit, or delete a task, board, note, or team file
- **THEN** the plugin's tools still require the receiving conversation's user to request that change
- **AND** the message alone authorizes no such write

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

### Requirement: Preserve host-native tools
Excluding Railyin board mutations, decision-ledger tools, and a plugin-owned TODO checklist SHALL apply to this plugin's product scope only. The plugin SHALL NOT remove or disable native DSH tools merely because an equivalent Railyin capability is out of scope.

#### Scenario: Native tooling remains available
- **WHEN** the plugin is enabled in a DSH conversation that already has native tools
- **THEN** those host-native tools remain governed by DSH rather than being removed by the plugin's exclusions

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

### Requirement: Board workflow read payload

The plugin SHALL replace `get_board_summary` with `get_workflow_summary` and SHALL NOT declare or dispatch the former. The new tool SHALL resolve a board as specified by board-anchored discovery and return a concise live workflow projection with board and Hub identity, optional workflow description, initial stage, and each stage's identifier, name, optional description, and script, agent-instruction, decision, or no-instruction type. It SHALL describe the routing policy, including targets and documentary conditions or named script exits, and distinguish unrestricted, explicitly empty, configured, scripted, and decision routes. Conditions are documentary, not executable predicates. For a stage that authors a decision configuration it SHALL report the bounded question and each option's identifier, title, and destination, and SHALL NOT report the option descriptions; the gate is documentary here and the projection SHALL NOT answer it. The projection SHALL include board project scope and sharing status. Missing or blank descriptions SHALL be absent, and unknown or unavailable state SHALL be explicit rather than fabricated.

Only when the requested board is the calling task's own board SHALL the result include that task's current stage and automatic-mode enabled, paused, and held state. It SHALL NOT attribute a task from another board to the requested board. The response SHALL omit task counts, Hub revision, model and preset settings, MCP configuration, layout, full YAML, script code, and full entry prompts. The workflow architect retains `get_board_yaml`, `get_stage`, and Hub revision reads under the existing architect-only gate; the summary SHALL NOT broaden other roles' access. The workflow projection SHALL fit within 6 KiB per page in UTF-8, report omitted records and counts explicitly, and expose a continuation cursor. An individually oversized description, condition, or decision question SHALL be indicated and remain readable in pages through the same tool without silent truncation.

#### Scenario: Read a complete board workflow

- **WHEN** an agent calls `get_workflow_summary` with a board identifier
- **THEN** the result contains the initial stage and stages with their IDs, names, optional descriptions, types, and routing policy
- **AND** it contains the workflow description when authored, board project scope, and sharing status
- **AND** it distinguishes unrestricted, explicitly empty, configured, scripted, and decision routes without treating conditions as executable predicates

#### Scenario: Read a decision gate

- **WHEN** an agent calls `get_workflow_summary` for a board whose workflow authors a decision stage
- **THEN** the stage is reported with the decision type
- **AND** the result contains the bounded question and each option's identifier, title, and destination
- **AND** it contains no option description and no answer

#### Scenario: Omit the authored document from the workflow payload

- **WHEN** an agent calls `get_workflow_summary`
- **THEN** the result carries no authored workflow YAML, script code, or full entry prompts
- **AND** the workflow architect can read the exact document with `get_board_yaml` and a stage with `get_stage` under the existing gate

#### Scenario: Read the board's default model

- **WHEN** an agent calls `get_workflow_summary` for a board whose workflow names a default model
- **THEN** the result does not include the provider, model, or reasoning effort

#### Scenario: Report no default model

- **WHEN** an agent calls `get_workflow_summary` for a board whose workflow names no default model
- **THEN** the result does not include model settings

#### Scenario: Read a board summary without the workflow payload

- **WHEN** an agent calls `get_workflow_summary` for a board
- **THEN** the result always contains the compact workflow projection without an `include_workflow` flag
- **AND** it excludes counts, Hub revision, model, preset, MCP configuration, and workflow YAML

#### Scenario: Reject an unknown board

- **WHEN** an agent calls `get_workflow_summary` with a board identifier that does not exist
- **THEN** the tool reports that the board does not exist
- **AND** it returns no board data

#### Scenario: Include operational state for the calling task only

- **WHEN** a task conversation reads its own board's workflow summary
- **THEN** the result includes its current stage and its automatic-mode enabled, paused, and held state
- **AND** unavailable state is reported as unavailable rather than invented

#### Scenario: Do not attribute a task to another board

- **WHEN** a task conversation reads a different board, or an ordinary chat reads a board
- **THEN** the result does not present the calling task's stage or automatic-mode state as belonging to the requested board

#### Scenario: Preserve access when limiting the projection

- **WHEN** a workflow summary exceeds an applied response limit
- **THEN** the result identifies the truncation and offers continuation or another read mechanism for all routes
- **AND** authored descriptions and decision questions are not silently truncated

#### Scenario: Remove the previous summary tool

- **WHEN** product tools are declared or dispatched
- **THEN** `get_board_summary` is absent and cannot be dispatched
- **AND** roles that previously allowed it use `get_workflow_summary` subject to their existing role boundaries

### Requirement: Whole-document board workflow replacement

`update_board` SHALL accept a complete workflow YAML and replace the board's workflow with it.
`create_board` SHALL accept an optional complete workflow YAML and SHALL use the default workflow
when it is omitted. A workflow SHALL be validated with the same accepted workflow semantics as the
board UI, including unsupported fields, unknown stage references, existing task columns that the
workflow would no longer define, and a malformed or unsupported board default model. An invalid
workflow SHALL NOT change the stored workflow. A workflow that carries a root model mapping SHALL
become the board's default model, and a workflow that omits it SHALL leave the board with no
default model of its own.

#### Scenario: Replace a board workflow

- **WHEN** an agent calls `update_board` with a complete valid workflow YAML
- **THEN** the board's stored workflow becomes that document
- **AND** the returned result includes the saved workflow YAML and the parsed workflow

#### Scenario: Set a board default model through the tool

- **WHEN** an agent calls `update_board` with a complete valid workflow YAML that carries a root model mapping
- **THEN** the board's default model becomes that mapping
- **AND** a conversation created for a task of that board afterwards starts on it

#### Scenario: Clear a board default model through the tool

- **WHEN** an agent calls `update_board` with a complete valid workflow YAML that omits the root model mapping
- **THEN** the board has no default model
- **AND** a conversation created for a task of that board afterwards starts on the deployment default

#### Scenario: Create a board with a custom workflow

- **WHEN** an agent calls `create_board` with a name and a complete valid workflow YAML
- **THEN** the new board starts with that workflow

#### Scenario: Create a board with the default workflow

- **WHEN** an agent calls `create_board` with a name and no workflow YAML
- **THEN** the new board starts with the default workflow
- **AND** the new board has no default model

#### Scenario: Reject an invalid workflow

- **WHEN** an agent calls `update_board` or `create_board` with YAML that the workflow parser rejects
- **THEN** the tool reports the validation problem
- **AND** the board's stored workflow is unchanged

#### Scenario: Reject an invalid board default model

- **WHEN** an agent calls `update_board` with YAML whose root model mapping is malformed or names an unsupported field
- **THEN** the tool reports the validation problem
- **AND** the board's stored workflow and default model are unchanged

#### Scenario: Reject a workflow that orphans task stages

- **WHEN** an agent replaces a workflow and an existing task of that board is in a stage the new workflow no longer defines
- **THEN** the tool reports the orphaned stages
- **AND** the board's stored workflow is unchanged

### Requirement: Partial board workflow edits

`edit_board_yaml` SHALL accept one or more literal old/new text pairs. Each edit MAY also name the stage it targets and the authored field of that stage the match must fall inside, so an edit is unambiguous between stages that carry the same text. Each old value SHALL match the stored workflow YAML exactly once at the moment the edit is applied, within the scope the edit names when it names one. Zero matches, multiple matches, and an empty edit collection SHALL be rejected without changing the board. A rejection SHALL name the zero-based index of the edit that failed; for a missing match it SHALL name the closest authored line and its line number; for a repeated match it SHALL name the line number of every occurrence and, when the occurrences fall in different stages, the stage of each.

The plugin SHALL apply the pairs in order to an in-memory copy, validate the complete result with the same workflow semantics as the board UI, and persist the result all or nothing. Text and comments outside the replaced spans SHALL remain unchanged. A call that names a stage the workflow does not define, or a field the named stage does not author, SHALL be rejected without changing the board.

#### Scenario: Set a stage entry prompt

- **WHEN** an agent calls `edit_board_yaml` with an old value that occurs once in the current YAML and a new value that adds `on_enter_prompt` to that stage
- **THEN** the stage's entry prompt is stored
- **AND** the other stages and every comment outside the replaced span are unchanged

#### Scenario: Apply several edits in one call

- **WHEN** an agent calls `edit_board_yaml` with several old/new pairs and every old value occurs once at its turn
- **THEN** every pair is applied in order
- **AND** the board is persisted once with the complete result

#### Scenario: Scope an edit to one stage

- **WHEN** the same text exists in two stages and an edit names one of them
- **THEN** only that stage's occurrence is replaced
- **AND** the other stage's identical text is unchanged

#### Scenario: Scope an edit to one stage field

- **WHEN** an edit names a stage and the stage's entry instruction field
- **THEN** the old text is matched only inside that field
- **AND** the same text in that stage's script or transition list is not matched

#### Scenario: Reject an edit whose old text is absent

- **WHEN** an old value does not occur in the current workflow YAML
- **THEN** the tool reports that the text was not found, the index of the failed edit, and the closest authored line with its line number
- **AND** the board is unchanged, including the other pairs of the same call

#### Scenario: Reject an edit whose old text is ambiguous

- **WHEN** an old value occurs more than once in the current workflow YAML
- **THEN** the tool reports how many occurrences were found, their line numbers, and the stage of each
- **AND** the board is unchanged

#### Scenario: Reject an edit collection that produces an invalid workflow

- **WHEN** the applied result is rejected by the workflow parser or would orphan a task stage
- **THEN** the tool reports the validation problem
- **AND** the board's stored workflow is unchanged

#### Scenario: Preserve comments and formatting

- **WHEN** an agent edits one stage's allowed transitions and the YAML contains comments elsewhere
- **THEN** every comment and every untouched line remain exactly as authored
- **AND** only the replaced span differs

### Requirement: Board creation and rename

`create_board` SHALL require a nonempty name and SHALL initialize the board with the default workflow unless a workflow is supplied. A board name SHALL be unique within its Hub after trimming and case-insensitive comparison. `update_board` SHALL rename a board without changing its tasks, workflow, conversations, or worktrees. Creating or renaming a board SHALL NOT create a native conversation or start an agent execution.

#### Scenario: Create a board

- **WHEN** an agent calls `create_board` with a name in a discovered Hub
- **THEN** the board exists in that Hub with the requested name
- **AND** the result includes the new board identifier and the Hub identifier

#### Scenario: Reject a duplicate board name

- **WHEN** an agent calls `create_board` or renames a board to a name that another board of the same Hub already uses after trimming and case-insensitive comparison
- **THEN** the tool reports the name conflict
- **AND** no board is created or renamed

#### Scenario: Rename without side effects

- **WHEN** an agent calls `update_board` with only a new name
- **THEN** the board's name changes
- **AND** its tasks, workflow, conversations, and worktrees are unchanged
- **AND** no native conversation is created and no agent execution starts

### Requirement: Board deletion

`delete_board` SHALL require an explicit confirmation and SHALL refuse a board that contains tasks. The tool SHALL NOT delete the board's projects, project directories, worktrees, branches, native conversations, or native workspaces. A board that is part of the team's shared configuration SHALL be refused with an actionable problem: removing it is a publishing decision, so the operator removes it in the interface, where the local or team removal scope selects what is published. A board that is not shared SHALL be removed locally, and the result SHALL state that no publishing was attempted. Deleting the last board SHALL leave the Hub with no boards.

#### Scenario: Delete an empty board

- **WHEN** an agent calls `delete_board` with a board identifier, confirmation, and a board that contains no tasks
- **THEN** the board is removed from its Hub

#### Scenario: Refuse a board that contains tasks

- **WHEN** an agent calls `delete_board` for a board that still contains tasks
- **THEN** the tool reports that the board is in use
- **AND** the board and its tasks are unchanged

#### Scenario: Require a removal scope for a bound board

- **WHEN** an agent calls `delete_board` for a board that is part of the team's shared configuration
- **THEN** the tool refuses and explains that the operator removes it in the interface, where the removal scope is chosen
- **AND** the board is unchanged

#### Scenario: Remove a bound board only from this installation

- **WHEN** the operator removes a shared board with the local scope in the interface
- **THEN** the board disappears locally
- **AND** no publishing or synchronization is started for that removal

#### Scenario: Remove a bound board for the team

- **WHEN** the operator removes a shared board with the team scope in the interface
- **THEN** the board disappears locally
- **AND** the removal is included in the team's document through the Hub's publishing behavior

#### Scenario: Delete the last board

- **WHEN** an agent deletes the only board of a Hub that has no tasks
- **THEN** the Hub remains with no boards

### Requirement: Board write concurrency

`update_board`, `edit_board_yaml`, and `delete_board` SHALL accept an optional Hub revision. The Hub revision is shared by every board of the Hub and advances on any Hub change, including a task move, a conversation change, and a note edit on another board, so it SHALL NOT be treated as the identity of the target board's document.

A tool that composes its document from the stored one SHALL, when the supplied revision no longer matches the current Hub revision, re-read the board and apply its composition to the current document. It SHALL proceed and save the composed result when the composition still succeeds and every anchor the call names still matches what it names. When the composition no longer succeeds, the tool SHALL reject the request without changing the board and SHALL report the current Hub revision together with the stale revision the caller supplied. When the installation still retains the document the most recent accepted write replaced, the report SHALL also name the stages and fields that changed on the target board. A tool that replaces the whole document SHALL reject a stale revision without changing the board, because a replacement cannot be rebased. When the revision is omitted, the tool SHALL apply the change to the current stored state. An architect-gated board workflow document read SHALL include the current Hub revision; the compact workflow summary SHALL NOT include it.

#### Scenario: Apply a write with the current revision

- **WHEN** an agent supplies the Hub revision returned by the read and the Hub has not changed since
- **THEN** the requested board change is applied

#### Scenario: Rebase a composed write after an unrelated Hub change

- **WHEN** the Hub revision moved because another board's task moved, and every anchor of the composed write still matches the target board
- **THEN** the composition is reapplied to the board's current document
- **AND** the write succeeds and reports the revision it saved

#### Scenario: Reject a write whose anchors no longer match

- **WHEN** the Hub revision moved and an anchor of the composed write no longer matches the target board
- **THEN** the write is refused and the board is unchanged
- **AND** the refusal reports the current Hub revision and the stale revision the caller supplied
- **AND** it names the stages and fields that changed when the installation still retains the replaced document

#### Scenario: Reject a write with a stale revision

- **WHEN** an agent supplies a Hub revision that no longer matches the current Hub revision and the write cannot be reapplied to the current document
- **THEN** the tool reports the revision conflict
- **AND** the board is unchanged

#### Scenario: Reject a whole-document write with a stale revision

- **WHEN** an agent supplies a Hub revision that no longer matches the current Hub revision and replaces the whole document
- **THEN** the tool reports the revision conflict
- **AND** the board is unchanged

#### Scenario: Apply a write without a revision

- **WHEN** an agent omits the Hub revision
- **THEN** the requested board change is applied to the current stored board

### Requirement: Board administration publishing

A board administration tool SHALL NOT publish. After a successful board creation, rename, workflow replacement, workflow edit, project scope change, or board removal, the tool SHALL change this installation's local state only and SHALL leave a team-bound board presented as the draft the publishing capability describes. Publishing SHALL remain a manual operator action in the interface and SHALL NOT be triggered by any product tool.

The tool result SHALL report the local change together with a publishing outcome that states that no publishing was attempted, and it SHALL NOT report a published state, a publishing blocker, or a publishing failure, because no publishing is attempted. A team-scoped board removal SHALL remove the board locally and SHALL leave the team's published board untouched until the operator publishes.

#### Scenario: Keep a tool write local on a bound Hub

- **WHEN** an agent creates, renames, or edits a board and the Hub is bound to a team storage
- **THEN** the local change is saved
- **AND** nothing is published
- **AND** the board is presented as a draft
- **AND** the result states that no publishing was attempted

#### Scenario: Keep a tool workflow edit local

- **WHEN** an agent replaces or edits a board workflow while the board is published to a team
- **THEN** the local workflow is saved
- **AND** the board's log gains the revision the write records
- **AND** the team's published board still carries the previous document until the operator publishes

#### Scenario: Keep a tool removal local

- **WHEN** an agent removes a team-bound board with either scope
- **THEN** the board disappears locally
- **AND** the team's published layout is unchanged
- **AND** no publishing is attempted for that removal

#### Scenario: Keep an unbound Hub local

- **WHEN** an agent changes a board and the Hub is not bound to a storage
- **THEN** the change is saved locally
- **AND** the result reports that no publishing was attempted

#### Scenario: Publish a tool change on an explicit binding

- **WHEN** an agent creates, renames, or edits a board and the Hub is bound to a storage that requires explicit publishing
- **THEN** the local change is saved
- **AND** nothing is published by the tool
- **AND** the result states that the change is local and the board is a draft until the operator publishes it

#### Scenario: Let continuous storage synchronize a tool change

- **WHEN** an agent creates, renames, or edits a board and the Hub is bound to a storage that synchronizes continuously
- **THEN** the local change is saved
- **AND** the result does not report the change as left to automatic synchronization
- **AND** the board remains a draft until the operator publishes it

#### Scenario: Keep the local change when publishing is blocked

- **WHEN** the board carries a publishing blocker and an agent changes it
- **THEN** the local change is saved
- **AND** the result reports that no publishing was attempted
- **AND** the blocker is not reported as a publishing failure of the tool

#### Scenario: Do not publish a local-only removal

- **WHEN** an agent deletes a team-bound board with the local scope
- **THEN** the board disappears locally
- **AND** no publishing is attempted for that removal

#### Scenario: Keep a Hub awaiting review local

- **WHEN** an agent changes a board and the Hub is awaiting connection review
- **THEN** the change is saved locally
- **AND** the result reports that no publishing was attempted

#### Scenario: Keep a tool removal local

- **WHEN** an agent attempts to remove a board that is part of the team's shared configuration
- **THEN** the tool refuses and explains that the operator removes it in the interface
- **AND** the board and the team's document are unchanged
- **AND** no publishing is attempted

#### Scenario: Do not publish a local-only removal

- **WHEN** an agent removes a board that is not shared with the team
- **THEN** the board disappears locally
- **AND** the result states that no publishing was attempted

#### Scenario: Report no publishing outcome that cannot happen

- **WHEN** an agent writes a board through any board administration tool
- **THEN** the result never reports a publishing blocker or a publishing failure
- **AND** the result never reports that the change is left to automatic synchronization

### Requirement: Transition discovery and recording tools

The plugin SHALL expose `list_allowed_transitions` and `set_next_transition`.

`list_allowed_transitions` SHALL resolve the task from the calling task conversation or from an explicit task identifier and SHALL return the task's current stage, every target that stage configures with its condition, the target that applies when nothing is recorded, the currently recorded transition together with the reason it carries, and, for every target stage that declares parameters, that target's declared parameter names with their optional descriptions. When explicitly given a different existing destination, it SHALL also report that destination's declared parameter names and optional descriptions without claiming the destination is configured or exposing script code. This lookup SHALL preserve the normal task and board scope.

`set_next_transition` SHALL act only on the task that owns the calling conversation: it SHALL offer no task identifier, and a call made outside a task conversation SHALL be rejected. It SHALL accept an optional target stage, an optional reason, an optional parameter value set, and an explicit exception flag. A provided target SHALL be one of the current stage's configured targets unless the exception below applies, and SHALL require a nonempty reason; a blank reason SHALL be rejected, and a reason longer than the accepted length SHALL be rejected rather than truncated. An omitted target SHALL clear the recording and SHALL NOT require a reason. A declaration MAY follow the user's explicit request in that conversation, a stage instruction delivered to it, or an explicit request in a cross-card message from another task; a peer request SHALL NOT relax any rule of this requirement, and the declaration SHALL remain attributed to the task that owns the calling conversation.

The exception flag permits a different existing destination not configured by the current non-scripted stage. Tool instructions SHALL require a direct, explicit user request in the same task conversation for using the flag; a stage instruction, peer request, or the model's own decision does not qualify. The model supplies the flag, which is not independent proof of user intent; the host SHALL NOT claim to verify natural-language intent or add a product confirmation. Without the flag an unconfigured destination SHALL be rejected. Script-controlled entries and script exits SHALL NOT gain a generic override. All non-intent validations, including task scope, reason, existing destination, exact parameters, current stage entry, pending work, and destination script approvals, remain in force.

An exceptional declaration SHALL be bound to the exact task entry, calling session, open turn, source, and destination. Only the matching observed turn end with reason kind completed MAY consume it; another conversation or a later turn cannot. The serialized admission SHALL revalidate its identity, current entry, recorded value, destination, and guards. An unadmitted exception SHALL be discarded or invalidated when its owner turn fails, aborts, is interrupted, cannot be verified, or admission is blocked by a held or busy task; a restart or lost identity SHALL fail closed. Automatic mode SHALL NOT resurrect an expired exception, but retains its independently enabled normal behavior. A successfully admitted advance remains durable under existing dispatch and recovery. If open-turn identity cannot be safely established, the tool SHALL refuse the exceptional declaration with an actionable result.

A parameter value set SHALL be accepted only for a target that declares parameters. For that target the call SHALL supply exactly the declared names, each with a nonempty string value within the accepted per-value and total size limits; an unknown name, a missing declared name, an empty value, or an oversized value SHALL be rejected with an actionable error that names the accepted parameter names, so the agent can correct the declaration in the same turn. A parameter value set supplied for a target that declares no parameters SHALL be rejected. A parameter value set SHALL NOT be accepted together with a cleared or omitted target.

Both tools SHALL report the current stage, the configured targets, and the recorded transition after the call, including the recorded parameter values when the recorded target declares parameters. A stage that does not configure transitions SHALL be reported as having no configurable transitions instead of inventing a target set. Neither tool SHALL move the task during the call, change its position, send a message, or change auto mode, and both SHALL be available while auto mode is disabled. An ordinary recorded transition SHALL arm the advance the task performs at the end of its next completed turn, whether or not auto mode is enabled; an exceptional recording is limited to its originating completed turn and its admission guards. A rejected target, a rejected reason, a rejected parameter value set, or a missing required reason SHALL leave the task, its recorded transition, and its recorded parameters unchanged. The host SHALL revalidate the recorded parameter names against the destination's current declaration before the task enters it, and SHALL fail that transition with an actionable error rather than creating an entry whose declaration no longer matches.

#### Scenario: List the configured transitions

- **WHEN** an agent calls `list_allowed_transitions` for a task whose stage configures two targets with conditions
- **THEN** the result contains the current stage and both targets with their conditions
- **AND** it contains the target that applies when nothing is recorded

#### Scenario: Return the recorded transition

- **WHEN** the task already recorded a transition and the agent calls either tool
- **THEN** the result reports that recorded transition and the reason it carries

#### Scenario: Report a stage without configured transitions

- **WHEN** the agent calls `list_allowed_transitions` for a task whose stage does not configure transitions
- **THEN** the result states that the stage configures no transitions
- **AND** no target is returned

#### Scenario: Record a transition

- **WHEN** an agent calls `set_next_transition` with a target that the current stage configures and a nonempty reason
- **THEN** the task records that transition together with that reason
- **AND** the result reports the recorded transition and the remaining targets
- **AND** the task's stage and position are unchanged

#### Scenario: Declare on a peer request

- **WHEN** a cross-card message explicitly asks the task to declare a transition to a target its current stage configures and the agent calls `set_next_transition` with that target and a reason
- **THEN** the task records that transition
- **AND** the task's stage and position are unchanged during the call
- **AND** the declaration is recorded as the task's own, not as a user action or the requesting task's action

#### Scenario: Keep the transition rules under a peer request

- **WHEN** a cross-card message asks for a target the current stage does not configure and the agent calls without the exception flag, or the agent supplies no reason
- **THEN** the tool rejects the declaration under the existing rules
- **AND** the task and any previously recorded transition are unchanged

#### Scenario: Reject a declaration without a reason

- **WHEN** an agent calls `set_next_transition` with a target and no reason, or with a reason that is blank after trimming
- **THEN** the tool reports the rejection with an actionable error
- **AND** the task and any previously recorded transition are unchanged

#### Scenario: Reject a reason over the accepted length

- **WHEN** an agent calls `set_next_transition` with a reason longer than the accepted length
- **THEN** the tool reports the rejection
- **AND** the recorded reason is never a silent truncation of what the agent wrote

#### Scenario: Clear the recording

- **WHEN** an agent calls `set_next_transition` without a target
- **THEN** the task's recorded transition is cleared without requiring a reason
- **AND** the result reports that no transition is recorded

#### Scenario: Reject a target the stage does not configure

- **WHEN** an agent calls `set_next_transition` without the exception flag with a target that is not one of the current stage's configured targets
- **THEN** the tool reports the rejection
- **AND** the task and any previously recorded transition are unchanged

#### Scenario: Reject a recording without configured transitions

- **WHEN** an agent calls `set_next_transition` without the exception flag for a task whose stage does not configure transitions
- **THEN** the tool reports that the stage has no configurable transitions
- **AND** the task is unchanged

#### Scenario: Recording does not move the task

- **WHEN** an agent declares or clears a transition
- **THEN** the task's stage and position are unchanged while the call runs
- **AND** no message is sent and no agent execution starts
- **AND** auto mode keeps its setting

#### Scenario: Arm the advance with auto mode disabled

- **WHEN** an agent declares an ordinary configured transition for a task whose auto mode is disabled
- **THEN** the recording is stored and auto mode remains disabled
- **AND** the task's next completed turn advances to the declared stage

#### Scenario: Disarm the advance by clearing with auto mode disabled

- **WHEN** an agent clears the recorded transition of a task whose auto mode is disabled
- **THEN** the task does not advance at the end of its next completed turn

#### Scenario: Resolve the task from the conversation

- **WHEN** an agent calls `set_next_transition` inside a task conversation
- **THEN** the recording applies to the task that owns that conversation
- **AND** the tool offers no way to name another task

#### Scenario: Require a task scope outside a task conversation

- **WHEN** an agent calls `set_next_transition` in an ordinary DSH chat
- **THEN** the tool rejects the request with an actionable error
- **AND** no task records a transition

#### Scenario: Read another task from an ordinary chat

- **WHEN** an agent calls `list_allowed_transitions` with an explicit task identifier
- **THEN** the result describes that task's stage and targets

#### Scenario: Report a target's declared parameters

- **WHEN** a configured target's stage declares a pipeline and an app parameter with descriptions
- **THEN** `list_allowed_transitions` reports both names and descriptions for that target
- **AND** it reports no parameters for a target whose stage declares none

#### Scenario: Discover parameters for an exceptional destination

- **WHEN** an agent explicitly asks transition discovery about an existing destination outside the configured route set
- **THEN** it returns that destination's declared parameter names and optional descriptions
- **AND** it does not claim the destination is configured or reveal the script code

#### Scenario: Record a transition with every declared parameter

- **WHEN** an agent calls `set_next_transition` with a target that declares two parameters and supplies both values and a reason
- **THEN** the task records the transition together with those values
- **AND** the result reports the recorded values
- **AND** the task's stage and position are unchanged

#### Scenario: Reject a missing or unknown parameter

- **WHEN** an agent supplies a value set that omits a declared name, adds an unknown name, or carries an empty or oversized value
- **THEN** the tool reports the rejection and names the accepted parameter names
- **AND** the task, its recorded transition, and its recorded parameters are unchanged

#### Scenario: Reject parameters for a target that declares none

- **WHEN** an agent supplies a parameter value set for a target whose stage declares no parameters
- **THEN** the tool reports the rejection
- **AND** the task records no transition

#### Scenario: Fail a placement whose declaration changed

- **WHEN** a recorded target's declaration changes between the recording and the placement so the recorded values no longer match
- **THEN** the transition fails with an actionable error instead of creating an entry
- **AND** the task remains in its current stage

#### Scenario: Record an exceptional route requested directly by the user

- **WHEN** a user directly and explicitly requests a different existing unconfigured destination in the task conversation and the agent supplies the exception flag, a reason, and any required parameters
- **THEN** the tool records the exceptional declaration for that task entry, calling session, open turn, source, and destination without moving the task
- **AND** only that session's observed completed originating turn can consume it, subject to admission revalidation

#### Scenario: The flag is not proof of user intent

- **WHEN** an agent supplies the exception flag for a structurally valid exceptional route
- **THEN** the flag is a model assertion rather than verified evidence of a direct user request
- **AND** tool instructions require that request but the host does not claim to determine the origin or meaning of natural-language intent

#### Scenario: Enforce non-intent guards on an exception

- **WHEN** an exceptional declaration has an invalid destination, reason, task scope, or parameter set, or violates a stage-entry, pending-work, or script-approval guard
- **THEN** it is rejected or not admitted under the applicable guard
- **AND** no invalid task entry is created

#### Scenario: Preserve script authority

- **WHEN** a declaration attempts to use the exception flag to override a script-controlled entry or script exit
- **THEN** no generic override is admitted

#### Scenario: Refuse or invalidate an unverified turn

- **WHEN** the calling open turn cannot be safely identified, or an unadmitted exception's originating turn fails, aborts, is interrupted, is unverifiable, or cannot be admitted because the task is held or busy
- **THEN** the declaration is refused or the unadmitted exception is invalidated
- **AND** another session, later turn, automatic mode, or restart cannot resurrect or consume it

#### Scenario: Revalidate an exception at admission

- **WHEN** an exceptional declaration's originating turn completes
- **THEN** serialized admission revalidates its identity, current entry, recorded value, destination, and applicable guards
- **AND** a successfully admitted advance remains durable under existing dispatch and recovery

### Requirement: Task pause tools

The plugin SHALL expose `pause_task` and `resume_task`. Both SHALL resolve the task from the calling task conversation or from an explicit task identifier, so a conversation may pause or resume a task other than its own. Both SHALL report the task, its current stage, whether auto mode is enabled, and the pause in effect with its reason after the call.

`pause_task` SHALL require a reason. A blank reason SHALL be rejected, and a reason longer than the accepted length SHALL be rejected rather than truncated. The pause SHALL suspend the task's automatic advance and SHALL NOT move the task, change its position, clear or replace the recorded transition, send a message, start an execution, or disable auto mode. A task whose auto mode is disabled SHALL NOT be paused: the call SHALL succeed with a result stating that auto mode is disabled and that the task does not advance, and SHALL record nothing.

`resume_task` SHALL clear the pause and SHALL leave auto mode enabled. It SHALL NOT move the task, change its position, send a message, or start an execution, and it SHALL NOT advance the task for a turn that already ended. Resuming a task that carries no pause SHALL succeed with a result stating that the task is not paused and SHALL change nothing.

Neither tool SHALL change the task's recorded transition, and clearing a recorded transition SHALL NOT pause the task. Both tools SHALL be available in a task conversation and in an ordinary DSH chat when the task identifier is provided.

#### Scenario: Pause a task

- **WHEN** an agent calls `pause_task` for a task whose auto mode is enabled with a nonempty reason
- **THEN** the task records the pause and its reason
- **AND** auto mode remains enabled
- **AND** the result reports the pause in effect

#### Scenario: Resolve the pause target from the conversation

- **WHEN** an agent calls either tool inside a task conversation without a task identifier
- **THEN** the plugin resolves the task that owns the conversation

#### Scenario: Resolve another task by identifier

- **WHEN** an agent calls `resume_task` with the identifier of a different task in the same Hub
- **THEN** the plugin resumes that task
- **AND** the calling task is unchanged

#### Scenario: Require a task scope outside a task conversation

- **WHEN** an agent calls either tool in an ordinary DSH chat without a task identifier
- **THEN** the tool rejects the request with an actionable error

#### Scenario: Reject a blank reason

- **WHEN** an agent calls `pause_task` with a blank reason
- **THEN** the tool reports the rejection
- **AND** the task is unchanged

#### Scenario: Reject an oversized reason

- **WHEN** an agent calls `pause_task` with a reason longer than the accepted length
- **THEN** the tool reports the rejection
- **AND** the task is unchanged

#### Scenario: Report a task that does not advance

- **WHEN** an agent calls `pause_task` for a task whose auto mode is disabled
- **THEN** the call succeeds and reports that the task does not advance because auto mode is disabled
- **AND** no pause is recorded

#### Scenario: Resume a paused task

- **WHEN** an agent calls `resume_task` for a task that carries a pause
- **THEN** the pause is cleared and auto mode remains enabled
- **AND** the task's stage and position are unchanged
- **AND** the result reports that no pause is in effect

#### Scenario: Resume a task that is not paused

- **WHEN** an agent calls `resume_task` for a task that carries no pause
- **THEN** the call succeeds and reports that the task is not paused
- **AND** the task is unchanged

#### Scenario: Pausing does not clear the routing

- **WHEN** an agent pauses a task that has a recorded transition
- **THEN** the recorded transition is unchanged
- **AND** clearing the recorded transition later does not pause the task

### Requirement: Compact and detailed card read payloads

The plugin SHALL distinguish two card read payloads. `list_cards` and `get_cards` SHALL return the compact payload, which carries the task's identity, board, project, stage, position, auto mode, pending transition, recorded transition, instruction marker, worktree summary, activity, and a concise coordination hold when applicable, and SHALL NOT carry the task description and SHALL NOT carry the task's attachments. `get_card` SHALL return the detailed payload, which carries the compact fields plus the task description, the task's attachments, the project record, the board and Hub identity, and coordination plan membership and entry-gate status when applicable. The detailed payload SHALL list its conversations by session ID with agent, open or closed state, and current stage ownership; existing session ID and closed-session fields SHALL remain available. The tool description SHALL identify the index and direct the caller to the separately authorized transcript read. A card read SHALL NOT fetch or include message bodies.

Each reported attachment SHALL carry its display name, its exact byte length, and a path the agent can read with its own file tools. Reporting the attachments in the detailed payload is what lets an agent discover a file added to the task after its conversation began.

Removing the description from the compact payload SHALL NOT remove it from the task search filter: a title-and-description query SHALL still match a card whose description contains the query text.

#### Scenario: Report a relation reference

- **WHEN** an agent reads a card that had relations before upgrade
- **THEN** neither the compact nor detailed payload exposes retired relations or an epic roll-up

#### Scenario: Omit the description from a listing

- **WHEN** an agent lists cards of a board or Hub
- **THEN** no returned card carries its description
- **AND** no returned card carries its attachments

#### Scenario: Read the description through the detail read

- **WHEN** an agent reads one card
- **THEN** the result carries that card's description

#### Scenario: Search a description that the listing omits

- **WHEN** an agent lists cards with a query that occurs only in a card's description
- **THEN** that card is returned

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

### Requirement: Batch card read

The plugin SHALL expose `get_cards`, which accepts a collection of task identifiers and returns the compact payload for each card that exists, preserving the requested order and omitting duplicates. Identifiers that name no task SHALL be reported in a separate missing-identifier list, and the cards that exist SHALL still be returned. An empty collection SHALL be rejected with an actionable problem, and a call SHALL be bounded by a limit that reports truncation explicitly.

#### Scenario: Read several cards in one call

- **WHEN** an agent calls `get_cards` with the identifiers of eight tasks
- **THEN** the result carries the compact payload of each task
- **AND** no call is made per task

#### Scenario: Report a missing identifier

- **WHEN** an agent calls `get_cards` with one identifier that names no task and one that does
- **THEN** the existing card is returned
- **AND** the unknown identifier is reported separately

#### Scenario: Reject an empty collection

- **WHEN** an agent calls `get_cards` with no identifier
- **THEN** the tool rejects the request with an actionable problem

#### Scenario: Report a truncated batch

- **WHEN** an agent requests more cards than the call accepts
- **THEN** the result reports the cards it returns and that the batch is truncated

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

### Requirement: Workflow write controls

Every tool that writes a board's workflow document SHALL accept three optional controls beside the document or the edits: a digest expectation, a dry review, and a response mode.

A supplied digest expectation SHALL be compared with the digest of the exact document the write would store, after composition and validation and before any persistence. A mismatch SHALL refuse the write, persist nothing, and report both digests. A matching expectation SHALL change nothing about the write.

A dry review SHALL compose and validate the document exactly as a real write does, return the same report, and persist nothing: no board document, no revision, no publishing, and no change to any task.

A response mode SHALL select the report shape: a summary, which is the default, and a full report. The summary SHALL carry the digest of the composed document, the stages whose content changed with the name of each changed field but not its text, the validation problems, the grouped warnings, the authorization impact, the affected cards, and the instruction and source sizes. The full report SHALL carry the per-field before and after values the report already defines. The digest SHALL be reported in both modes.

Every accepted write SHALL report the digest of the exact document it stored, so a caller can verify what was saved without reading the document back.

#### Scenario: Refuse a write whose document does not match the expected digest

- **WHEN** a caller supplies a digest expectation that differs from the composed document
- **THEN** nothing is persisted and no revision is recorded
- **AND** the result reports the expected and the composed digests

#### Scenario: Accept a write whose document matches the expected digest

- **WHEN** a caller supplies the digest of the document the write composes
- **THEN** the document is stored and its digest is reported

#### Scenario: Review a write without saving it

- **WHEN** a caller writes with the dry review control
- **THEN** the same report a real write would produce is returned
- **AND** the board, its revisions, its tasks, and the team document are unchanged

#### Scenario: Report a summary by default

- **WHEN** a caller writes without naming a response mode
- **THEN** the result names the stages that changed and the fields that changed in each
- **AND** it does not carry the before and after text of those fields
- **AND** it carries the digest of the stored document

#### Scenario: Report the full difference on request

- **WHEN** a caller writes with the full response mode
- **THEN** the result carries the per-field before and after values the report defines
- **AND** it carries the digest of the stored document

### Requirement: Product tools are declared per role

The plugin SHALL declare a product tool for an agent only when that agent's preset allows it. A preset
that names a role allowlist SHALL receive exactly the product tools in that allowlist: a product tool
outside it SHALL be absent from the declared tool set and SHALL NOT be dispatchable, rather than
declared and refused at call time. `write_plan` and `patch_plan` SHALL additionally be declared only
for an agent whose preset is the project planner preset, independently of any allowlist: for every
other agent, including an agent on the host default preset, the workflow architect preset, the
project manager preset, or the workflow operator preset, they SHALL be absent from the declared tool
set and SHALL NOT be dispatchable. An agent whose preset is not a project role, including an agent on
the host default preset and the workflow architect, SHALL keep its existing product tool surface apart from the replacement of `get_board_summary` by `get_workflow_summary`,
and the workflow-architect-only declaration stated in the product tool surface requirement SHALL
remain unchanged. The card deletion tool SHALL belong to the planner allowlist and SHALL be absent from
the manager allowlist. The allowlist SHALL be read from the preset's own composition, so two boards that
select different role presets get different surfaces without a board setting. This restriction SHALL
NOT bypass native DSH permission behavior or any authorization the tool already enforces, and it SHALL
NOT change what a product tool does when it is declared.

#### Scenario: Select the planner's surface

- **WHEN** an agent runs on a preset that allows board reading, card creation and editing, Coordination Plan tools, notes, messages, transitions, pause and resume, team files, the plan file tools, and the structured-question tool
- **THEN** those product tools are declared for it
- **AND** the workflow-authoring and board-administration tools are not

#### Scenario: Select the manager's surface

- **WHEN** an agent runs on a preset that allows board reading, notes, messages, transitions, pause and resume, and the structured-question tool
- **THEN** exactly those product tools are declared for it
- **AND** no card creation or card editing tool is declared
- **AND** neither plan file tool is declared

#### Scenario: Absence rather than refusal

- **WHEN** an agent on a role preset is asked about a product tool outside its allowlist
- **THEN** the tool does not appear in its declared tool set
- **AND** a call to it is reported as an unknown tool rather than as a permission refusal

#### Scenario: The manager cannot delete a card

- **WHEN** an agent runs on the manager preset's allowlist
- **THEN** the card deletion tool is not declared for it
- **AND** a manager conversation that needs a card removed asks the person or the planner instead

#### Scenario: The planner can delete a card

- **WHEN** an agent runs on the planner preset's allowlist
- **THEN** the card deletion tool is declared for it alongside card creation and editing
- **AND** the workflow-authoring and board-administration tools remain absent

#### Scenario: Withhold the plan tools from every other agent

- **WHEN** an agent whose preset is not the project planner preset receives the plugin's tool declarations
- **THEN** neither `write_plan` nor `patch_plan` is declared
- **AND** a call to either is not dispatched
#### Scenario: Leave other presets alone

- **WHEN** an agent runs on the host default preset or on the workflow architect preset
- **THEN** it keeps its existing product tool surface except for the replacement of `get_board_summary` by `get_workflow_summary`
- **AND** the workflow-architect-only declaration is unchanged

### Requirement: Plan file tools write only inside the plan directory

The plugin SHALL expose `write_plan` and `patch_plan` as product tools that write a Markdown plan
file under `plans/<segment>/` inside the calling conversation's workspace, and SHALL NOT write it
anywhere else. The plugin SHALL prove that each component of the resolved target is a direct,
non-link entry of its validated parent, and SHALL refuse a target reached through a symlink, a `..`
segment, or an absolute path supplied in the arguments. Containment SHALL be proven for the segment
directory and for the file itself, not only for the file parent. The write SHALL be refused when the
mounted filesystem backend does not confine, because a backend that ignores the per-call policy would
write without a fence. Both tools SHALL accept only a file name and the plan content, and SHALL
derive the directory themselves; neither SHALL accept an escalation argument, a sandbox mode, or a
directory outside `plans/`. A refused path SHALL return an actionable problem and SHALL write
nothing.

`write_plan` SHALL create the file when it is absent and replace it entirely when it exists.
`patch_plan` SHALL require an existing file, SHALL apply each searched text that occurs exactly once,
SHALL apply all of its replacements together or none, and SHALL refuse an absent file or a searched
text that occurs zero times or more than once. Neither tool SHALL delete a plan, list a directory,
write a file whose name is not `.md`, stage a change in Git, or create a commit.

The tools SHALL be available in a task conversation and in an ordinary DSH chat. In a task
conversation the segment SHALL be derived from the owning card's title, with no argument needed; in an
ordinary DSH chat the segment SHALL come from a name the caller supplies and SHALL be normalized by
the same rule. The same project planned twice SHALL therefore land in the same directory. Writing a
plan SHALL NOT require the conversation to belong to a task, a board identifier, or a Hub.

#### Scenario: Write a plan in a task conversation

- **WHEN** an agent on the planner preset calls `write_plan` with a file name and content from a task conversation
- **THEN** the file is written under `plans/<segment>/` in the conversation's workspace, with the segment derived from the card's title
- **AND** no argument supplied the segment

#### Scenario: Write a plan in an ordinary chat

- **WHEN** an agent on the planner preset calls `write_plan` with a project name, a file name, and content from an ordinary DSH chat
- **THEN** the file is written under `plans/<segment>/` in the conversation's workspace, with the segment normalized from that name
- **AND** no board identifier or task identifier was required

#### Scenario: Escape the plan directory

- **WHEN** a call supplies a file name or segment that resolves outside `plans/<segment>/`, such as `../src/index.ts` or an absolute path
- **THEN** the tool refuses with an actionable problem
- **AND** nothing is written anywhere

#### Scenario: Replace an existing plan

- **WHEN** `write_plan` targets a file that already exists
- **THEN** the file's content is replaced by the supplied content
- **AND** the previous content is not preserved at another path

#### Scenario: Patch an existing plan

- **WHEN** `patch_plan` targets an existing file and every searched text occurs exactly once
- **THEN** all replacements are applied
- **AND** the result is reported with the file's path

#### Scenario: Refuse an ambiguous or absent patch target

- **WHEN** `patch_plan` targets an absent file, or a searched text that occurs zero times or more than once
- **THEN** the tool refuses with an actionable problem
- **AND** the file is left unchanged

#### Scenario: Refuse a non-Markdown plan

- **WHEN** a call names a file whose name does not end in `.md`
- **THEN** the tool refuses with an actionable problem
- **AND** nothing is written

#### Scenario: Leave Git alone

- **WHEN** either plan tool writes a plan file
- **THEN** no change is staged, committed, or pushed
- **AND** whether the file enters a commit stays the person's decision

### Requirement: Decision stages in the transition tools

For a task whose current stage authors a decision configuration, `list_allowed_transitions` SHALL report that the stage owns its routing and that the person answers it, and SHALL report the gate's options as informational destinations with their titles and destinations without presenting them as declarable targets or as a default destination. `set_next_transition` SHALL refuse both an ordinary declaration and an exceptional declaration from such a stage with an actionable result, and the refusal SHALL leave the task's stage, recorded transition, and position unchanged. Neither tool SHALL answer the gate or move the task.

#### Scenario: Report a decision-owned stage

- **WHEN** an agent calls `list_allowed_transitions` for a task in a decision stage
- **THEN** the result states that the stage owns its routing and waits for the person
- **AND** it reports the gate's options with their destinations
- **AND** it reports no default destination

#### Scenario: Refuse an ordinary declaration

- **WHEN** an agent calls `set_next_transition` with a target for a task in a decision stage
- **THEN** the tool refuses with an actionable result
- **AND** the task and its recorded transition are unchanged

#### Scenario: Refuse an exceptional declaration

- **WHEN** an agent calls `set_next_transition` with the exception flag for a task in a decision stage
- **THEN** the tool refuses with an actionable result
- **AND** no exceptional intent is recorded

### Requirement: Decision authoring stays behind the workflow architect gate

`set_stage_decision` SHALL be a workflow-design tool. It SHALL be declared only for an agent whose preset is the workflow architect preset, and for every other calling agent it SHALL be absent from the declared tool set and SHALL NOT be dispatchable. It SHALL be listed among the design tools that requirement names for that preset.

#### Scenario: Expose decision authoring to the workflow architect

- **WHEN** an agent whose preset is the workflow architect preset receives the plugin's tools
- **THEN** `set_stage_decision` is a declared operation

#### Scenario: Withhold decision authoring from other roles

- **WHEN** an agent whose preset is not the workflow architect preset receives the plugin's tool declarations
- **THEN** `set_stage_decision` is absent
- **AND** a call to it is reported as an unknown tool rather than as a permission refusal

### Requirement: Attachment paths on task write tools

The plugin's task creation and editing tools SHALL accept absolute host paths for a task's attachments. Task creation SHALL resolve every supplied path before the task exists, so a creation call never leaves a task carrying only part of the supplied files; a path that cannot be read SHALL fail the call and create no task. The same all-or-nothing rule SHALL apply to an edit that adds several files.

An edit SHALL be able to add attachments and to remove them. Removing an attachment SHALL delete its stored bytes, so the tool SHALL require explicit confirmation for a removal and SHALL refuse one supplied without it.

#### Scenario: Create with several paths

- **WHEN** an agent creates a task supplying several readable absolute paths
- **THEN** the task is created carrying every one of them
- **AND** the detailed card read reports them

#### Scenario: Refuse creation when one path is unreadable

- **WHEN** an agent creates a task supplying several paths and one cannot be read
- **THEN** no task is created
- **AND** no attachment bytes are stored
- **AND** the problem names the path that could not be read

#### Scenario: Add files to an existing task

- **WHEN** an agent edits a task and supplies additional readable paths
- **THEN** those files join the task's attachments
- **AND** the previously attached files remain

#### Scenario: Refuse an unconfirmed removal

- **WHEN** an agent edits a task to remove an attachment without confirming
- **THEN** the removal is refused with an actionable problem
- **AND** the attachment and its bytes remain unchanged

#### Scenario: Remove a confirmed attachment

- **WHEN** an agent edits a task to remove an attachment with explicit confirmation
- **THEN** the attachment leaves the task's collection
- **AND** its stored bytes are deleted

### Requirement: Stored file read for the browser

The plugin SHALL expose a host method that returns the exact stored bytes of a file attachment the conversation or task already references, so the browser can restore a persisted draft attachment and offer a download without knowing a host filesystem path. The method SHALL accept the durable reference, SHALL verify it against the stored object, and SHALL refuse a reference that does not resolve.

#### Scenario: Read a stored file's bytes

- **WHEN** the client asks for the bytes of a stored file attachment it holds a reference to
- **THEN** it receives the exact stored bytes and the display name

#### Scenario: Refuse an unresolvable reference

- **WHEN** the client asks for the bytes of a reference whose stored object does not exist
- **THEN** the method fails with an actionable problem
- **AND** no bytes are returned

### Requirement: Card deletion tool

The plugin SHALL expose `delete_card` as a product tool that permanently deletes one card. The tool schema SHALL require a task identifier and a Boolean confirmation flag. The tool SHALL admit deletion only with a confirmation value of true, and that value SHALL NOT replace the explicit user request. The schema SHALL accept an optional Hub identifier and SHALL NOT accept a worktree path, a discard flag, or a force flag.

The tool SHALL resolve its target only from an explicit nonblank task identifier, even when deleting the card that owns the calling conversation. A missing, empty, whitespace-only, or unknown identifier SHALL be rejected with an actionable problem before consequence reads or deletion admission. Inside a task conversation the Hub of that conversation SHALL be the boundary: a card of another Hub SHALL be rejected, whether or not the call also names that Hub. Outside a task conversation the Hub identifier SHALL be required, so a card is never deleted by a globally resolved identifier alone. A task identifier that resolves to a task of another Hub SHALL be rejected with an actionable problem that names the scope mismatch, and SHALL NOT be reported as a missing task.

The tool SHALL report the consequences it reads immediately before admission: the conversation count including how many are closed, the number of shared notes, whether deletion invalidates pending Coordination Plan references, the checkout path and branch, whether that checkout is a Git-managed worktree created by Kanban or attached externally, whether the associated project is a plain folder so the checkout will remain on disk, whether unclaimed checkouts remain, and whether the checkout currently holds local changes that require a separate discard confirmation. A consequence the host cannot determine SHALL be reported as unavailable rather than guessed, and SHALL NOT prevent admission.

The tool SHALL admit the deletion through the same confirmed deletion command the interface uses, passing the worktree binding it just read as the expected target, and SHALL return without waiting for the background cleanup, which the queue may already have started. The result SHALL identify the card and its Hub, report the recorded operation phase, and carry the consequence summary. The tool SHALL NOT wait for the cleanup, SHALL NOT report the card as deleted, and SHALL NOT offer to retry, force, or discard.

The tool SHALL honor cancellation of its own call until the deletion journal is handed to storage, and SHALL NOT honor it afterwards: a storage write that has begun cannot be called back, so that handoff is the point of no return. The check SHALL run before the command side effects, and again inside the transaction that writes the journal, which is the first moment after the repository write queue; a call cancelled while either queue is busy SHALL be refused with nothing recorded. A card SHALL NOT lose its pending transition without the journal that replaces it: the removal SHALL happen in the same write that records the journal. An admitted deletion SHALL always finish or fail through its own recovery surfaces.

The tool SHALL NOT stop a running conversation, SHALL NOT discard local worktree changes, SHALL NOT bypass applicable deletion refusals, and SHALL refuse a card that still holds a native scripted execution lease: it SHALL check that ownership read-only, without stopping or reclaiming anything, and in both cases SHALL direct the person to interface recovery — when the lease is present, and when its record is unreadable so that no lease can be ruled out. That check SHALL read the lease from the host's execution storage itself, independently of whether an execution runtime is currently attached, because a lease outlives the host that wrote it; a host that mounts scripted execution without that reader SHALL be refused at composition rather than admit a deletion it cannot verify. A queued preflight failure, including local changes that require consent, SHALL be recorded on the card operation and reported through the existing recovery surfaces rather than as a tool-level error. The tool SHALL NOT re-admit a recorded deletion that failed, because that journal may carry discard consent or a legacy force flag the person gave in the interface: such a call SHALL be refused with an actionable problem that directs the person to interface recovery, and the recorded journal and its checkout SHALL be left untouched. A refusal raised before admission SHALL be reported as an actionable problem with no operation recorded.
#### Scenario: Delete a card in the calling conversation Hub

- **WHEN** the user asks an agent in a task conversation to delete another card of the same Hub and the agent invokes `delete_card` for that card with confirmation
- **THEN** the deletion is admitted and the tool returns without waiting for the cleanup
- **AND** the result identifies the card, its Hub, the queued operation phase, and the consequences read before admission

#### Scenario: Delete the card that owns the calling conversation

- **WHEN** the user asks an agent to delete the card its own conversation belongs to and the agent invokes `delete_card` with that card's identifier and confirmation
- **THEN** that card deletion is admitted
- **AND** the tool returns normally and the card is removed once every conversation of that card is idle

#### Scenario: Reject a card of another Hub

- **WHEN** the tool receives a task identifier whose card belongs to a different Hub than the calling scope
- **THEN** no operation is recorded and the card is unchanged
- **AND** the tool reports a scope mismatch distinct from a missing task

#### Scenario: Reject a call with no resolvable target

- **WHEN** the call names no task identifier or names an identifier that exists nowhere, in a task conversation or an ordinary chat
- **THEN** the tool reports an actionable problem
- **AND** no operation is recorded

#### Scenario: Require explicit confirmation before admission

- **WHEN** a caller names a valid task but omits confirmation or supplies a value other than true
- **THEN** the tool rejects the deletion
- **AND** no operation is recorded and no cleanup starts

#### Scenario: Report local changes without discarding them

- **WHEN** the target card has a removable Kanban-created worktree with local changes and the tool is invoked
- **THEN** the consequence summary reports that local changes require a separate discard confirmation
- **AND** the admitted deletion does not discard them, and the queued preflight records the applicable failure on the card

#### Scenario: Report a plain folder checkout as retained

- **WHEN** the target card checkout belongs to a project that is not Git-backed
- **THEN** the consequence summary reports that the checkout will remain on disk
- **AND** the deletion still removes the card and its shared notes and archives its conversations

#### Scenario: Report consequences for a card without a worktree

- **WHEN** the target card has no associated worktree
- **THEN** the consequence summary reports that no checkout is associated
- **AND** it still reports the conversation and note counts and any coordination reference consequence

#### Scenario: Return without waiting for the cleanup

- **WHEN** the tool admits a deletion whose conversations are idle and whose checkout is removable
- **THEN** the tool returns the queued phase without waiting for the checkout removal or the native archiving
- **AND** the card remains on the board with a queued or in-progress deletion status until the cleanup completes

#### Scenario: Reject a blank task identifier

- **WHEN** the call passes a task identifier that is empty or only whitespace
- **THEN** the tool reports an actionable problem naming the mistake
- **AND** no operation is recorded and the caller's own card is untouched

#### Scenario: Refuse to reopen a failed deletion

- **WHEN** the target card has a recorded deletion that failed
- **THEN** the tool refuses with a problem that directs the person to interface recovery
- **AND** the recorded journal and its checkout are unchanged, even when the journal carries a force or discard consent

#### Scenario: Refuse a Hub that is not the calling boundary

- **WHEN** a task conversation names a Hub other than its own, or names a card of another Hub
- **THEN** the tool rejects the scope with an actionable problem
- **AND** no operation is recorded

#### Scenario: Require a Hub outside a task conversation

- **WHEN** the tool runs outside a task conversation and the call names no Hub
- **THEN** the tool refuses and asks for the Hub that owns the card
- **AND** no operation is recorded

#### Scenario: Report an unreadable consequence as unavailable

- **WHEN** the checkout disposition or the local-change read cannot be determined
- **THEN** the consequence summary reports that fact as unavailable instead of a clean or retained checkout
- **AND** the deletion is still admitted, leaving the decision to the queued preflight

#### Scenario: Do not admit a cancelled call

- **WHEN** the call is cancelled while the consequences are still being read, while the command waits for the host lane, or while the journal write waits for the repository queue
- **THEN** the tool does not issue the deletion command, or the command is refused before the journal is handed to storage
- **AND** no operation is recorded, the card keeps its pending transition, and nothing is archived or removed

#### Scenario: Never interrupt an admitted deletion

- **WHEN** the call is cancelled after the deletion journal was handed to storage
- **THEN** the deletion keeps running or failing through its own recovery surfaces
- **AND** the card is not left in a state without a journal

#### Scenario: Refuse a card that still holds a native execution lease

- **WHEN** the target card still holds a native scripted execution lease, or that lease cannot be read
- **THEN** the tool refuses with an actionable problem that directs the person to interface recovery
- **AND** it stops nothing, reclaims nothing, records no operation, and leaves the checkout untouched

#### Scenario: Refuse a lease left by a previous host

- **WHEN** the target card holds a native lease written by an earlier host, and the current host has no scripted execution runtime attached
- **THEN** the tool still refuses with the actionable ownership problem
- **AND** no operation is recorded, no conversation is archived, and the checkout is untouched

#### Scenario: Expose no discard or force

- **WHEN** the tool parameter surface is read
- **THEN** it contains no parameter that discards local changes and no parameter that forces a shared checkout removal
- **AND** neither recovery is reachable through this tool

#### Scenario: Report an externally attached checkout as retained

- **WHEN** the target card is bound to an externally attached checkout
- **THEN** the consequence summary reports that the checkout stays on disk and that discard consent is not applicable
- **AND** the deletion archives the card's conversations and removes the card without removing the checkout or changing its local files

### Requirement: Transition discovery reports what each stage is

`list_allowed_transitions` SHALL report, for the task's current stage and for every target that stage configures, the stage's kind, which is one of decision, scripted, agent-instruction, or no-instruction, and its responsibility, which is the stage's authored description and is absent when none is authored. For the current stage it SHALL also report the routing policy, which is one of unrestricted, empty, configured, scripted, or decision, and a stage that authors no transition restriction SHALL be reported with no target a declaration may name. It SHALL report the same fields for an explicitly requested destination without claiming that the destination is configured. It SHALL NOT report entry instructions, script code, or decision option descriptions. Task and board scope are unchanged.

#### Scenario: Describe the stage and its targets

- **WHEN** an agent calls `list_allowed_transitions` for a task whose stage configures targets
- **THEN** the result gives the kind and responsibility of the current stage and of each target

#### Scenario: Describe an explicitly requested destination

- **WHEN** an agent requests an existing destination that the stage does not configure
- **THEN** the result gives that destination's kind and responsibility
- **AND** it does not claim that the destination is configured

#### Scenario: Report the routing policy

- **WHEN** an agent calls `list_allowed_transitions` for a task in a stage of each routing policy
- **THEN** the result states that policy, and it matches the policy the workflow summary and the orientation report for the stage
- **AND** an unrestricted stage lists no target a declaration may name

#### Scenario: Leave an absent description absent

- **WHEN** a stage or target has no authored description
- **THEN** the result carries no responsibility for it

#### Scenario: Keep instructions out of discovery

- **WHEN** an agent calls `list_allowed_transitions`
- **THEN** the result contains no entry instruction, script code, or decision option description

### Requirement: The workflow summary marks the calling task's stage

When the requested board is the calling task's own board, `get_workflow_summary` SHALL mark the stage that holds the task as current within the stage records, in addition to the task record. It SHALL NOT mark any stage for a board that is not the calling task's own board or for a call made outside a task conversation.

#### Scenario: Mark the current stage

- **WHEN** a task conversation reads its own board's workflow summary
- **THEN** the stage record of the task's current stage is marked as current
- **AND** no other stage record is marked

#### Scenario: Mark nothing for another board

- **WHEN** a task conversation reads a different board, or an ordinary chat reads a board
- **THEN** no stage record is marked as current

### Requirement: Agent-declared transition reasons are short

A reason declared through `set_next_transition`, whether for a configured target or under the exception flag, SHALL be nonempty after trimming and SHALL be at most 200 characters. A longer reason SHALL be rejected with an error that states the limit and SHALL never be truncated. The tool's description and its reason parameter's description SHALL state the limit. A rejected declaration SHALL leave the task, its recorded transition, and its recorded parameters unchanged. The limit applies to the agent's declaration only: a reason the host composes itself, such as the one a decision gate carries to its destination, and a reason stored earlier SHALL remain valid and unchanged.

#### Scenario: Accept a reason at the limit

- **WHEN** an agent declares a configured target with a reason of exactly 200 characters
- **THEN** the declaration is recorded with that reason

#### Scenario: Reject a longer reason and state the limit

- **WHEN** an agent declares a target with a reason of 201 characters
- **THEN** the declaration is rejected with an error that states the 200-character limit
- **AND** nothing is truncated and the task's recorded transition is unchanged

#### Scenario: Apply the limit to an exceptional declaration

- **WHEN** an agent declares an unconfigured destination with the exception flag and a reason longer than 200 characters
- **THEN** the declaration is rejected with the same error

#### Scenario: State the limit in the tool contract

- **WHEN** the tool definitions are read
- **THEN** the description of `set_next_transition` and of its reason parameter state the 200-character limit

#### Scenario: Leave host-composed reasons unchanged

- **WHEN** a person answers a decision gate whose option title and observation compose a destination reason longer than 200 characters
- **THEN** the destination receives the composed reason unchanged
- **AND** a reason stored before this change remains valid

### Requirement: Card write declarations match validated inputs

The model-facing schemas of `create_card`, `edit_card`, `delete_card`, `create_note`, `update_note`, `pause_task`, `resume_task`, `set_next_transition`, and `send_task_message` SHALL mark every unconditionally required argument as required. Their tool and parameter descriptions SHALL state the relevant scope, conditional requirements, omission behavior, and limits consistently with execution. A request that fails argument validation SHALL fail with an actionable error before admission or mutation; authorization, role availability, and domain safeguards SHALL remain unchanged.

The `create_card` declaration SHALL describe an explicit destination board, an eligible project from that board's Hub, a nonblank title, a nonblank Markdown description, and a persisted card receipt that does not wait for first execution. The model-facing schema SHALL require `board_id`, `project_id`, `title`, and `description`. In either conversation type, a missing or invalid required value SHALL be refused without creating a card, storing attachments, or scheduling a start.

#### Scenario: Create only on the named destination board

- **WHEN** an agent in a task on one board creates a card with all required fields for a different eligible board
- **THEN** exactly one card appears on the named board and none is added to the calling board
- **AND** the receipt identifies the saved card without waiting for any applicable first execution

#### Scenario: Do not create from incomplete arguments

- **WHEN** a creation call lacks a required field, supplies an invalid identifier or ineligible project, or supplies a blank title or description
- **THEN** no card, attachment, or first execution is created on either board

#### Scenario: Describe conditional validation without requiring optional fields

- **WHEN** the agent reads the write tool declarations
- **THEN** the note tools describe the nonblank content rule, the fields that can satisfy an update, and the difference between omitting and clearing tags
- **AND** the pause and resume tools describe when task context can supply the target and the pause reason's nonblank and length constraints
- **AND** the transition tool describes its own-task scope and the separate declaration and clear forms, including the conditional reason and scripted parameter requirements, and states that a clear carries no destination, reason, parameters, or exception flag
- **AND** the message tool distinguishes task and agent addressing from current-task-only deferred delivery

#### Scenario: Reject invalid conditional inputs without effects

- **WHEN** a call attempts a note write with blank content or an update with neither content nor tags, a pause with an invalid reason, or a transition with invalid destination arguments
- **THEN** the tool refuses the invalid request and the corresponding notes, pause, or recorded transition are unchanged

#### Scenario: Refuse a declaration fragment that carries no destination

- **WHEN** a call supplies a reason, parameters, or the exception flag — in either value — without a destination stage
- **THEN** the transition tool rejects the request with an actionable error
- **AND** the recorded transition is unchanged, while a clear that carries none of them still clears it

### Requirement: Explicit target and patch for card editing

`edit_card` SHALL declare `task_id` required and SHALL resolve only the named card in both a task conversation and an ordinary chat. Missing, empty, whitespace-only, and unknown identifiers SHALL be rejected without falling back to the calling card and without writing text or attachments. The description SHALL tell agents to resolve the target from card context or discovery, including when the requested target is the calling card.

The tool SHALL require at least one of a nonblank title, a supplied Markdown description, a nonempty attachment addition list, or a nonempty removal list. An omitted title or description SHALL preserve the stored value. A supplied description SHALL replace it, and an empty string SHALL clear it. Nonempty removals SHALL require `confirmed: true`; a confirmation alone is not a change. Existing attachment behavior remains in effect.

#### Scenario: Reject a missing or invalid edit target

- **WHEN** an agent in a card conversation sends an edit with a missing, blank, or unknown task identifier
- **THEN** the tool reports the target problem and neither the calling card nor another card changes

#### Scenario: Edit exactly the named card on either board

- **WHEN** an agent explicitly identifies the calling card or a discovered card on another board and supplies a valid change
- **THEN** only the named card receives that change, without starting a conversation or an execution

#### Scenario: Distinguish an omitted description from a clear

- **WHEN** an agent updates only the title of a named card and later sends an empty description for the same card
- **THEN** the first edit preserves the description and the second clears it without changing the title

#### Scenario: Refuse an empty patch or unconfirmed removal

- **WHEN** an edit identifies the card but supplies no change, or submits attachment removals without true confirmation
- **THEN** the tool refuses the request without changing any text, attachments, or stored attachment bytes

### Requirement: Blank task identifiers do not inherit mutation scope

For `create_note`, `update_note`, `pause_task`, and `resume_task`, only omission of `task_id` inside a task conversation SHALL select the calling card. An explicitly empty or whitespace-only identifier SHALL be rejected with an actionable error and SHALL NOT resolve to the calling card. Ordinary chats SHALL supply a valid target identifier. Card reads and the own-task routing of `set_next_transition` are unchanged.

#### Scenario: Reject a blank target instead of changing the calling card

- **WHEN** a task conversation supplies an empty or whitespace-only `task_id` to a note write, pause, or resume
- **THEN** the operation is rejected without changing the calling card or any other card

#### Scenario: Preserve deliberate omission for note and pause tools

- **WHEN** an agent in a task conversation omits `task_id` on a valid note write, pause, or resume
- **THEN** the tool uses the task that owns the conversation under its existing rules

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

### Requirement: Declared transitions come from the conversation that owns the stage

The `set_next_transition` declaration SHALL state that a conversation that does not own the task's current stage keeps answering normally and declares a transition only when the user or the owning conversation explicitly asks. This is guidance only: the plugin SHALL NOT refuse the declaration for that reason, and the advance rules that arm only on the owning conversation's completed turn SHALL be unchanged.

#### Scenario: Describe the non-owner rule

- **WHEN** the `set_next_transition` declaration is read by an agent
- **THEN** it states that a conversation that does not own the current stage declares a transition only on an explicit request from the user or the owning conversation

#### Scenario: Do not refuse a non-owner's declaration

- **WHEN** a conversation that does not own the current stage declares a configured transition with a reason
- **THEN** the declaration is recorded under the existing rules
- **AND** no task advance is armed by that conversation's own completed turn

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

### Requirement: Conversation digest and team file move are declared per role

`get_conversation_digest` SHALL be declared for an agent exactly when `read_conversation` is declared for it and the conversation read port is composed, and for no other agent. `move_team_file` SHALL be declared exactly when `delete_team_file` is declared for it. Neither SHALL join the workflow-architect-only tools. Both SHALL appear in the plugin's list of product tool names so a role allowlist can name them, and no allowlist of a role that lacks `read_conversation` or `delete_team_file` SHALL gain them.

#### Scenario: A role with passive reads receives the digest

- **WHEN** a role allowlist names `read_conversation`
- **THEN** it also names `get_conversation_digest`, and an agent on that role is declared both

#### Scenario: A role without passive reads does not

- **WHEN** an agent runs on a role that is not declared `read_conversation`
- **THEN** `get_conversation_digest` is absent and not dispatchable

#### Scenario: The move tool follows deletion

- **WHEN** an agent is declared `delete_team_file`
- **THEN** it is declared `move_team_file`
- **AND** an agent that is not declared `delete_team_file` is not declared `move_team_file`
