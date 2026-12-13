# Product Tools Delta

## MODIFIED Requirements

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

### Requirement: Compact and detailed card read payloads

The plugin SHALL distinguish two card read payloads. `list_cards` and `get_cards` SHALL return the compact payload, which carries the task's identity, board, project, stage, position, auto mode, pending transition, recorded transition, instruction marker, worktree summary, activity, and a concise coordination hold when applicable, and SHALL NOT carry the task description and SHALL NOT carry the task's attachments. `get_card` SHALL return the detailed payload, which carries the compact fields plus the task description, the task's attachments, the project record, the board and Hub identity, and coordination plan membership and entry-gate status when applicable.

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

## ADDED Requirements

### Requirement: Scoped coordination plan tool surface
The planner SHALL receive create, list, get, validate, patch, start, and stop coordination plan tools. Writes SHALL require explicit user intent and normal host permissions. Start SHALL require explicit approval of the named revision. Other roles SHALL NOT receive plan writes. Reads SHALL NOT mutate or dispatch.

#### Scenario: Review and manage a plan
- **WHEN** the planner inspects its declared tools
- **THEN** it has `create_coordination_plan`, `list_coordination_plans`, `get_coordination_plan`, `validate_coordination_plan`, `patch_coordination_plan`, `start_coordination_plan`, and `stop_coordination_plan`
- **AND** reads report revision, state and relevant gates or validation findings; list is project-scoped and bounded
- **AND** the manager has no plan mutation tool and no relation tool is declared to any role

#### Scenario: Patch exactly the intended revision
- **WHEN** a caller supplies a nonempty batch of member or gate operations by stable identifiers with `expected_revision`
- **THEN** every operation, including a change to only `unlock_context`, is applied atomically or an actionable refusal names the offending operation

#### Scenario: Create a card for planned first execution
- **WHEN** an authorized planner calls `create_card` with `coordination_plan_id` for an editable plan in the destination card's Hub and project
- **THEN** the card and plan membership become visible together and creation does not start execution
- **AND** an invalid or conflicting plan leaves no new card or execution
- **AND** omitting the parameter preserves ordinary card creation

#### Scenario: Report a gate without moving the card
- **WHEN** an agent lists routes or declares a configured destination targeted by a plan gate
- **THEN** the receipt distinguishes a gate or actual hold from a missing workflow route
- **AND** the call does not move the card or send the paragraph

## REMOVED Requirements

### Requirement: Relation write tools

**Reason**: Active typed links are retired in favor of explicit stage-entry gates.

**Migration**: Retain the old links inertly; author Coordination Plan rules explicitly.
