# Product Tools Delta

## ADDED Requirements

### Requirement: Card write declarations match validated inputs

The model-facing schemas of `create_card`, `edit_card`, `delete_card`, `create_note`, `update_note`, `create_relation`, `delete_relation`, `pause_task`, `resume_task`, `set_next_transition`, and `send_task_message` SHALL mark every unconditionally required argument as required. Their tool and parameter descriptions SHALL state the relevant scope, conditional requirements, omission behavior, and limits consistently with execution. A request that fails argument validation SHALL fail with an actionable error before admission or mutation; authorization, role availability, and domain safeguards SHALL remain unchanged.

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
- **AND** the relation tools describe nonempty batches and their validated limits and scope
- **AND** the pause and resume tools describe when task context can supply the target and the pause reason's nonblank and length constraints
- **AND** the transition tool describes its own-task scope and the separate declaration and clear forms, including the conditional reason and scripted parameter requirements, and states that a clear carries no destination, reason, parameters, or exception flag
- **AND** the message tool distinguishes task and agent addressing from current-task-only deferred delivery

#### Scenario: Reject invalid conditional inputs without effects

- **WHEN** a call attempts a note write with blank content or an update with neither content nor tags, a relation write with an empty batch, a pause with an invalid reason, or a transition with invalid destination arguments
- **THEN** the tool refuses the invalid request and the corresponding notes, relations, pause, or recorded transition are unchanged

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

## MODIFIED Requirements

### Requirement: Card deletion tool

The plugin SHALL expose `delete_card` as a product tool that permanently deletes one card. The tool schema SHALL require a task identifier and a Boolean confirmation flag. The tool SHALL admit deletion only with a confirmation value of true, and that value SHALL NOT replace the explicit user request. The schema SHALL accept an optional Hub identifier and SHALL NOT accept a worktree path, a discard flag, or a force flag.

The tool SHALL resolve its target only from an explicit nonblank task identifier, even when deleting the card that owns the calling conversation. A missing, empty, whitespace-only, or unknown identifier SHALL be rejected with an actionable problem before consequence reads or deletion admission. Inside a task conversation the Hub of that conversation SHALL be the boundary: a card of another Hub SHALL be rejected, whether or not the call also names that Hub. Outside a task conversation the Hub identifier SHALL be required, so a card is never deleted by a globally resolved identifier alone. A task identifier that resolves to a task of another Hub SHALL be rejected with an actionable problem that names the scope mismatch, and SHALL NOT be reported as a missing task.

The tool SHALL report the consequences it reads immediately before admission: the conversation count including how many are closed, the number of shared notes, the number of relations that join the card to another, the checkout path and branch, whether that checkout is a Git-managed worktree created by Kanban or attached externally, whether the associated project is a plain folder so the checkout will remain on disk, whether unclaimed checkouts remain, and whether the checkout currently holds local changes that require a separate discard confirmation. A consequence the host cannot determine SHALL be reported as unavailable rather than guessed, and SHALL NOT prevent admission.

The tool SHALL admit the deletion through the same confirmed deletion command the interface uses, passing the worktree binding it just read as the expected target, and SHALL return without waiting for the background cleanup, which the queue may already have started. The result SHALL identify the card and its Hub, report the recorded operation phase, and carry the consequence summary. The tool SHALL NOT wait for the cleanup, SHALL NOT report the card as deleted, and SHALL NOT offer to retry, force, or discard.

The tool SHALL honor cancellation of its own call until the deletion journal is handed to storage, and SHALL NOT honor it afterwards: a storage write that has begun cannot be called back, so that handoff is the point of no return. The check SHALL run before the command side effects, and again inside the transaction that writes the journal, which is the first moment after the repository write queue; a call cancelled while either queue is busy SHALL be refused with nothing recorded. A card SHALL NOT lose its pending transition without the journal that replaces it: the removal SHALL happen in the same write that records the journal. An admitted deletion SHALL always finish or fail through its own recovery surfaces.

The tool SHALL NOT stop a running conversation, SHALL NOT discard local worktree changes, SHALL NOT bypass any existing deletion refusal, and SHALL refuse a card that still holds a native scripted execution lease: it SHALL check that ownership read-only, without stopping or reclaiming anything, and in both cases SHALL direct the person to interface recovery — when the lease is present, and when its record is unreadable so that no lease can be ruled out. That check SHALL read the lease from the host's execution storage itself, independently of whether an execution runtime is currently attached, because a lease outlives the host that wrote it; a host that mounts scripted execution without that reader SHALL be refused at composition rather than admit a deletion it cannot verify. A queued preflight failure, including local changes that require consent, SHALL be recorded on the card operation and reported through the existing recovery surfaces rather than as a tool-level error. The tool SHALL NOT re-admit a recorded deletion that failed, because that journal may carry force or discard consent the person gave in the interface: such a call SHALL be refused with an actionable problem that directs the person to interface recovery, and the recorded journal and its checkout SHALL be left untouched. A refusal raised before admission SHALL be reported as an actionable problem with no operation recorded.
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

- **WHEN** the target card has a worktree with local changes and the tool is invoked
- **THEN** the consequence summary reports that local changes require a separate discard confirmation
- **AND** the admitted deletion does not discard them, and the queued preflight records the applicable failure on the card

#### Scenario: Report a plain folder checkout as retained

- **WHEN** the target card checkout belongs to a project that is not Git-backed
- **THEN** the consequence summary reports that the checkout will remain on disk
- **AND** the deletion still removes the card and its shared notes and archives its conversations

#### Scenario: Report consequences for a card without a worktree

- **WHEN** the target card has no associated worktree
- **THEN** the consequence summary reports that no checkout is associated
- **AND** it still reports the conversation and note counts and the relation count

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
