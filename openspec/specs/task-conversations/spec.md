# Task Conversations Specification

## Purpose

Provide a task-centered drawer that contains continuous native DSH conversations while keeping every conversation aligned with the task's effective project directory and aware of its Hub and board context.

## Requirements

### Requirement: Consistent task drawer header actions

The task drawer header SHALL present its advance, Auto, delete, and close actions with consistently sized and aligned icons and consistent spacing between adjacent controls. Icon-only actions SHALL have matching interactive dimensions. The Auto action SHALL retain its text label, state indication, accessible name, tooltip, and behavior. Actions SHALL retain their existing availability, accessible names, tooltips, and keyboard operation. The header SHALL continue to wrap without hiding controls at supported narrow widths. The embedded native conversation header SHALL NOT be changed by this requirement.

#### Scenario: Inspect the header actions
- **WHEN** the drawer presents its header actions
- **THEN** their icons are consistently sized and aligned, and adjacent controls are consistently spaced
- **AND** icon-only actions have matching interactive dimensions
- **AND** Auto retains its text and state indication

#### Scenario: Use a narrow drawer
- **WHEN** the drawer is too narrow for a single header row
- **THEN** the header wraps without hiding actions or overflowing
- **AND** the actions remain keyboard operable with their accessible names and tooltips

### Requirement: Task drawer sections

Opening a task card SHALL display a task drawer with a header and Conversations, Info, Git, Notes, and History sections. The header SHALL present the task title on one line with an ellipsis when it does not fit, the task's project as a chip beside the title, the section navigation, the workflow stage control, and the task's remaining header actions. The title's full text SHALL remain available through its tooltip, and the project SHALL NOT be repeated on a second header line. Conversations SHALL contain the task's native DSH chats, Info SHALL expose the task's title and Markdown description, Git SHALL expose its simplified worktree controls, Notes SHALL expose its shared task notes, and History SHALL present the task's recorded flow as defined by the History table in the task drawer requirement in `task-history`.

The section navigation SHALL be presented in the header as icon-only tabs. Each tab SHALL keep the section name in its accessible name and SHALL expose that name as a tooltip; the Conversations tab SHALL extend both with the activity facts defined by Drawer conversation activity indicator. The selected section SHALL be visibly distinguishable, and the tabs SHALL keep their keyboard navigation. The drawer SHALL keep the task title, the section navigation, and the conversation controls visible at every supported drawer width; when the available width cannot present them in one row, the header SHALL wrap into two rows instead of hiding a control.

The workflow stage control SHALL be presented in the drawer header and SHALL list every workflow stage in workflow order, including the current stage. Stages that the active board's workflow does not permit from the current stage SHALL remain selectable and SHALL be presented with lower visual emphasis than permitted stages, with the restriction also available to assistive technology. Selecting a permitted stage SHALL move the task immediately; when the task has no conversation and the destination has an entry instruction, the worktree question defined by Execution preparation before a task's first execution in `kanban-board` SHALL be presented first, the task SHALL move once that question is answered, and the remaining preparation SHALL continue in the background without holding the task. Selecting a restricted stage SHALL require the explicit confirmation defined by the Explicit confirmation for a restricted transition requirement; when the confirmed destination would start the task's first execution, that question SHALL follow the confirmation and precede the move. An instructed destination SHALL arm the timed stage instruction defined by the Timed stage instruction after a move requirement in `kanban-board`; the drawer SHALL present that countdown notice above its section panel and SHALL expose the same cancel action. The drawer SHALL NOT insert text into the composer for a stage change.

The header SHALL also present the task's auto-mode control defined by Auto mode on a task card in `kanban-board`, with the same pressed state, effect, indication, and enabled or disabled behavior as the card control, including the held state while the task has pending user work. The auto-mode control's accessible name and tooltip SHALL carry the automatic-advance state, including the destination stage while an advance is admitted, the failure when an admitted advance failed, and the pause reason when auto mode is paused. The drawer SHALL NOT add a separate automatic-advance notice above its section panel, SHALL NOT add a separate entry for the held state, and SHALL NOT make reading or acknowledging a conversation clear a pause. An admitted or failed advance SHALL remain presented through the task's transition status as before.

The drawer SHALL additionally expose the current scripted execution state and its applicable Stop and Play controls as defined by `scripted-steps`, independently of Auto mode and of whether a native conversation exists. These controls and their action-local progress SHALL remain available without selecting a conversation or changing the current section. Their execution ownership SHALL follow the durable activation or control state of the current entry rather than a later saved stage mode; an owned active run SHALL keep Stop after a saved agent/manual mode change. Play SHALL not substitute an agent instruction when the latest configuration is no longer valid scripted configuration and SHALL instead explain the configuration or new-entry action required. A script failure or trust request SHALL NOT be presented as a failed or unread conversation turn. A stage change through the header SHALL revoke the prior scripted run when the move is accepted and SHALL admit a scripted destination's entry subject to its own authorization, without an agent countdown, model preparation, or composer mutation. The section list, ordinary agent countdown, conversation controls, and automatic-advance status behavior SHALL otherwise remain unchanged.

#### Scenario: Open a task from the board

- **WHEN** a user opens a card on the Kanban board
- **THEN** the drawer header shows the task title, its project as a chip beside the title, and the section navigation
- **AND** the workflow stage control is part of that header
- **AND** the drawer provides Conversations, Info, Git, Notes, and History without replacing the card interaction with a separate main-chat navigation flow
- **AND** History is presented after Notes
- **AND** the project is not repeated on a second header line

#### Scenario: Keep the header compact at a narrow width

- **WHEN** the drawer is narrow enough that the title, section navigation, and conversation controls cannot share one row
- **THEN** the header wraps into two rows
- **AND** no header control or section is hidden
- **AND** the title truncates with an ellipsis instead of wrapping

#### Scenario: Present icon-only section navigation

- **WHEN** the user inspects the drawer header
- **THEN** each section is an icon-only tab
- **AND** each tab keeps its section name in its accessible name and tooltip
- **AND** the Conversations tab extends both with its activity facts
- **AND** the selected section is visibly distinguishable
- **AND** arrow-key navigation between the tabs keeps working

#### Scenario: List the complete workflow

- **WHEN** the user opens the drawer for a task
- **THEN** the stage control lists every workflow stage in workflow order
- **AND** the current stage is included

#### Scenario: Present restricted stages with lower emphasis

- **WHEN** the active board's workflow does not permit a transition from the current stage to another listed stage
- **THEN** that stage is presented with lower visual emphasis than permitted stages
- **AND** it remains selectable
- **AND** its restriction is available to assistive technology without adding visible explanatory text

#### Scenario: Change stage from the drawer

- **WHEN** the user selects a permitted destination from the drawer's stage control
- **THEN** the same workflow transition rules apply as for a board drop
- **AND** the task moves immediately after any required worktree question is answered
- **AND** the drawer stays in its current section
- **AND** an instructed destination presents the countdown notice with the stage and remaining time once the task's first conversation exists
- **AND** the composer is not changed

#### Scenario: Prepare the first execution from the drawer

- **WHEN** the user selects a permitted instructed destination for a task that has no conversation
- **THEN** the worktree question is presented before the task moves
- **AND** the task remains in its current stage while that question is open
- **AND** canceling leaves the task in its current stage and the drawer in its current section
- **AND** answering it moves the task and continues the preparation in the background

#### Scenario: Change to a restricted stage from the drawer
- **WHEN** the user selects a destination that the workflow does not permit from the current stage
- **THEN** the same explicit confirmation applies as for a restricted board drop
- **AND** the task remains in its current stage until the user confirms
- **AND** canceling leaves the task in its current stage and the stage control at its current value
- **AND** after confirmation, the worktree question is presented before the move when the destination would start the task's first execution
- **AND** after confirmation, an instructed destination presents the countdown notice instead of writing to the composer

#### Scenario: Cancel a drawer countdown
- **WHEN** the user cancels from the drawer's countdown notice
- **THEN** no instruction is sent
- **AND** the task stays in the destination stage at the same position
- **AND** the drawer stays in its current section
- **AND** the card exposes the stage run action for the unresolved entry

#### Scenario: Change to an uninstructed stage
- **WHEN** the user selects a destination without an entry instruction
- **THEN** the task moves after any required confirmation
- **AND** the drawer stays in its current section
- **AND** no countdown is armed
- **AND** no composer draft is created by the change

#### Scenario: Execution status stays visible across sections
- **WHEN** the open task is running an owned agent or owns unsettled background work and the user switches between the drawer's sections
- **THEN** the conversation activity indicator remains visible on the Conversations section tab on every section

#### Scenario: Execution status follows a delegated subagent
- **WHEN** the task's assistant turn ends while an owned subagent descendant is still running
- **THEN** the conversation activity indicator keeps presenting the agent execution state

#### Scenario: Execution status clears when the turn ends
- **WHEN** the last owned agent and the last background activity of the open task have settled
- **THEN** the conversation activity indicator stops presenting that state without a reload

#### Scenario: Toggle auto mode from the drawer
- **WHEN** the user activates the auto-mode control in the drawer header
- **THEN** the setting changes exactly as the card control changes it
- **AND** the drawer stays in its current section
- **AND** the task's stage and position are unchanged

#### Scenario: Mirror the held auto-mode state
- **WHEN** the open task has auto mode enabled and pending user work
- **THEN** the drawer's auto-mode control presents the held state
- **AND** the control's accessible name states what the user still owes the task
- **AND** no separate entry for that state is added above the section panel

#### Scenario: Present an admitted automatic advance
- **WHEN** an automatic advance is admitted for the open task
- **THEN** the auto-mode control's accessible name and tooltip name the destination stage
- **AND** the drawer does not add a separate notice above the section panel
- **AND** the drawer does not change sections

#### Scenario: Present a paused automatic advance
- **WHEN** auto mode is paused for the open task
- **THEN** the auto-mode control's accessible name and tooltip carry the pause reason
- **AND** the drawer does not add a separate notice above the section panel
- **AND** reading the conversation does not clear it

#### Scenario: Present a failed automatic advance
- **WHEN** an admitted automatic advance fails for the open task
- **THEN** the auto-mode control carries the failure state
- **AND** the task transition status keeps presenting the failure
- **AND** the stage run action remains available for an unresolved destination entry

#### Scenario: Control a script from the current drawer section

- **WHEN** the user inspects Info, Git, Notes, or History for a task in a scripted stage
- **THEN** the current scripted state and applicable Stop or Play action remain reachable
- **AND** invoking that action does not change the selected section, insert a composer draft, or create a conversation

### Requirement: Drawer conversation activity indicator

The drawer SHALL present the task's agent execution status and unsettled background activity through a single activity indicator on the Conversations section tab. The indicator SHALL remain visible while the user inspects any of the drawer's sections. It SHALL be presented as a dot without text, and it SHALL pulse while at least one agent owned by the task's conversations is running or while the task owns unsettled background work. The indicator SHALL NOT visually distinguish agent execution from background activity. Its accessible name and tooltip SHALL name the facts behind the indicator, including the labels of the task's unsettled background activities, and SHALL stop reporting background activity when none remains. Agent execution SHALL include the task conversations' own assistant turns and their owned subagent descendants, and a running owned subagent SHALL NOT be reported as background activity. The drawer header SHALL NOT present a separate Working or Background line, and the indicator SHALL NOT introduce a second live region for this state.

A directly owned active scripted script SHALL be included among the task's non-agent activity facts even when no native conversation exists. The indicator's tooltip and accessible name SHALL identify that script activity without calling it an assistant turn or creating a conversation tab. When no other activity remains, a stopped, failed, or untrusted scripted entry SHALL NOT keep the indicator pulsing merely because it needs an action; its scripted status SHALL remain available through the drawer controls.

#### Scenario: Show the indicator while an agent runs
- **WHEN** the user opens the drawer for a task whose conversation is running an owned agent
- **THEN** the Conversations section tab presents a pulsing activity dot

#### Scenario: Keep the indicator visible from another section
- **WHEN** the user selects Info, Git, or Notes while the task is running an owned agent
- **THEN** the Conversations section tab keeps presenting the pulsing activity dot

#### Scenario: Name the background activity in the tooltip
- **WHEN** the user opens the drawer for a task that owns unsettled jobs or schedules
- **THEN** the activity indicator pulses
- **AND** its accessible name and tooltip name the labels of those activities

#### Scenario: A running subagent is execution, not background activity
- **WHEN** the main assistant turn has ended and an owned subagent descendant is still running
- **THEN** the activity indicator keeps presenting the execution state
- **AND** the subagent is not named as background activity

#### Scenario: Clear the indicator when the task settles
- **WHEN** the last owned agent and the last background activity of the open task have settled
- **THEN** the activity indicator stops presenting that state without a reload

#### Scenario: Do not duplicate the status as header text
- **WHEN** the task is running an owned agent and also owns background activity
- **THEN** the drawer header presents neither a Working line nor a Background line
- **AND** the single activity indicator carries both facts

#### Scenario: Represent a script without a conversation tab

- **WHEN** a task with no native conversation is running a scripted script
- **THEN** the drawer activity indicator reports the task-owned script activity
- **AND** no native conversation tab, agent execution, or conversation attention is fabricated
- **AND** stopping the only active script clears the activity indicator without hiding its stopped status

### Requirement: Next-stage action in the drawer header

The drawer header SHALL offer an action that moves the task to the destination that resolves for its current stage: the task's recorded transition while that transition resolves, otherwise the stage that follows the current stage in workflow order. The action SHALL follow the same move rules as the drawer's stage control: a restricted transition SHALL require the same explicit confirmation, a first execution SHALL present the same worktree question before the move, and an instructed destination SHALL arm the same timed stage instruction and present the same countdown notice with its cancel action. A recorded transition that no longer resolves SHALL make the action refuse without moving the task, presenting the same explanation used for the `transition-stale` pause. The action SHALL be unavailable while the task has an unresolved operation or confirmed transition or while a move is in flight. The action SHALL NOT be presented when no destination resolves. Its accessible name and tooltip SHALL name the destination stage and SHALL identify a destination that requires confirmation.

#### Scenario: Advance to the next stage

- **WHEN** the user activates the next-stage action on a task that records no transition and is not in the last workflow stage
- **THEN** the task moves to the next stage in workflow order
- **AND** the drawer stays in its current section
- **AND** an instructed destination presents the countdown notice instead of writing to the composer

#### Scenario: Use the recorded transition

- **WHEN** the user activates the next-stage action on a task whose recorded transition still resolves
- **THEN** the task moves to the stage of that recorded transition
- **AND** the drawer stays in its current section

#### Scenario: Refuse a recorded transition that no longer resolves

- **WHEN** the user activates the next-stage action on a task whose recorded transition no longer resolves
- **THEN** the move is refused and the failure is presented in the drawer
- **AND** the task remains in its current stage and position
- **AND** no instruction is sent

#### Scenario: Name the recorded destination

- **WHEN** the next-stage action is presented for a task with a recorded transition that resolves
- **THEN** its accessible name and tooltip name the recorded destination stage

#### Scenario: Confirm a restricted next stage

- **WHEN** the destination requires confirmation and the user activates the next-stage action
- **THEN** the same explicit confirmation is presented as for a restricted board drop
- **AND** the task remains in its current stage until the user confirms or cancels
- **AND** canceling leaves the task in its current stage

#### Scenario: Prepare a first execution before advancing

- **WHEN** the task has no conversation and the destination stage has an entry instruction
- **THEN** the worktree question is presented before the task moves
- **AND** the task remains in its current stage while that question is open
- **AND** answering it moves the task and continues the preparation in the background

#### Scenario: Hide the action in the last stage

- **WHEN** the task is in the last workflow stage and records no transition that resolves
- **THEN** the next-stage action is not presented

#### Scenario: Disable the action during an unresolved operation

- **WHEN** the task has an unresolved context operation or confirmed transition, or a move is in flight
- **THEN** the next-stage action is unavailable

#### Scenario: Name the destination for assistive technology

- **WHEN** the next-stage action is presented
- **THEN** its accessible name and tooltip name the destination stage
- **AND** a destination that requires confirmation is identified as such

### Requirement: Read-only task information with inline editing
The Info section SHALL display the task title and the Markdown-rendered description as read-only content by default. An Edit action SHALL turn both title and description into editable inputs with Save and Cancel actions. Saving SHALL use the existing task edit behavior, SHALL NOT message any conversation or start an agent, and SHALL preserve the current revision-conflict handling. The Info section SHALL NOT duplicate the project already shown in the drawer header, SHALL NOT show the explanatory editing sentence, and SHALL NOT show the effective agent directory.

#### Scenario: Read task information
- **WHEN** the user opens the Info section for a task with a Markdown description
- **THEN** the title and rendered Markdown description are shown as read-only content
- **AND** the project is visible in the drawer header rather than duplicated in Info

#### Scenario: Edit and save task information
- **WHEN** the user activates Edit, changes the title or description, and selects Save
- **THEN** the task text is updated without messaging a conversation or starting an agent

#### Scenario: Cancel editing
- **WHEN** the user activates Edit, changes a field, and selects Cancel
- **THEN** the displayed values return to the saved task content without a write

#### Scenario: Preserve an unsaved Info draft
- **WHEN** the user edits Info without saving and switches to another drawer section or closes the drawer
- **THEN** reopening that task's Info section restores the unsaved draft for that task

### Requirement: Conversation tab titles and rename
Each conversation tab SHALL display its native DSH session title when one exists and `Agent N` otherwise. Renaming a tab SHALL rename the native session and update the tab, and SHALL NOT create a plugin-owned label. Closed-conversation entries SHALL use the same title or fallback.

#### Scenario: Rename a conversation tab
- **WHEN** the user renames a conversation tab
- **THEN** the native session title is updated and the tab shows the accepted title
- **AND** the native DSH session list reflects the same title

#### Scenario: Use the fallback title
- **WHEN** a conversation has no native session title
- **THEN** its tab shows `Agent N` based on its position in the task

#### Scenario: Preserve a title for a closed conversation
- **WHEN** a conversation with a native title is closed and later listed for reopening
- **THEN** the closed entry uses that title rather than a new plugin label

### Requirement: Drawer resizing, dismissal, and draft retention
The task drawer SHALL be resizable within defined minimum and maximum bounds and SHALL persist its width across reloads. Clicking the board background SHALL close the drawer, while clicks inside a native overlay or portal, or on the resize handle, SHALL NOT close it. Escape SHALL close the drawer unless a conversation popover is open, in which case Escape SHALL dismiss that popover without closing the drawer. Closing SHALL preserve unsaved Info drafts for that task. Selecting another task card SHALL switch the drawer to that task.

#### Scenario: Resize and persist the drawer
- **WHEN** the user drags the drawer's resize handle to a new width
- **THEN** the drawer uses that width within its bounds
- **AND** the width is restored after a reload

#### Scenario: Close by clicking the board background
- **WHEN** the drawer is open and the user clicks the board background outside the drawer
- **THEN** the drawer closes

#### Scenario: Interact with a native overlay
- **WHEN** the drawer is open and the user interacts with a native menu, picker, or overlay outside the drawer panel
- **THEN** the drawer remains open

#### Scenario: Close with Escape
- **WHEN** the drawer is open and no conversation popover is open and the user presses Escape
- **THEN** the drawer closes and any unsaved Info draft for that task is retained

#### Scenario: Switch tasks
- **WHEN** the drawer is open and the user activates another task card
- **THEN** the drawer displays the newly selected task without a separate chat navigation flow

### Requirement: Nested native conversation tabs

A task SHALL begin with no native DSH conversation in its Conversations section. The section SHALL provide an explicit start action, presented as the agent-preset cards, that creates the first distinct native DSH conversation as a tab within the same task, and a plus action that opens the same preset choice to create another distinct native DSH conversation. The first conversation SHALL be created only by that explicit choice, by the execution preparation that follows a first-execution move or run action and its worktree question, including the automatic first-execution preparation on task creation, by a stage instruction that needs a conversation and finds none open, including a stage instruction dispatched from a card, a confirmed transition, or an automatic advance, or by a cross-card message delivery that needs a conversation and finds none open. When an execution preparation creates the first conversation, it SHALL do so after the worktree is ready and after the move or run action is applied, and the conversation SHALL use that directory. For a Git-backed task without a worktree, the explicit start action SHALL remain unavailable until the worktree choice is resolved as defined by `worktree-management`. The first conversation SHALL use the task's current effective directory at creation time. A conversation created from a card SHALL receive the card's preset. A conversation created for a stage that names an agent SHALL use that agent's preset and model, and SHALL be created only when the host offers that preset. The remaining conversations — created by the execution preparation for a stage that names no agent, by a stage instruction that names no agent, or by a cross-card message delivery — use the board's default model when the board names one and the deployment default otherwise, and SHALL use the board's default agent preset when the board names one and the host default preset otherwise.

A scripted entry SHALL NOT create a conversation, select a preset or model, or start a model turn solely to execute code. A task whose first execution is scripted SHALL remain able to have zero native conversations. When that execution later selects an agent destination whose instruction needs a conversation, the host SHALL create or resolve only the conversation required by that instruction using the normal directory and board-model and board-preset rules; the scripted handoff SHALL accompany the instruction. A script or manual destination SHALL receive or retain its handoff without creating a conversation.

#### Scenario: Open a newly created task

- **WHEN** a user opens a newly created task's Conversations section and its creation did not start the first execution
- **THEN** no native conversation tab exists
- **AND** the agent-preset cards and the plus action are available, subject to the worktree choice

#### Scenario: Open a created task that started

- **WHEN** a user opens a newly created task whose creation started the agent first-execution preparation
- **THEN** the first native DSH conversation created by the preparation is present as a tab once its worktree is ready
- **AND** it uses the task's effective directory resolved by the preparation

#### Scenario: Start the first conversation

- **WHEN** the user selects a preset card as the first conversation's start action
- **THEN** a native DSH conversation tab is added
- **AND** the card's preset is selected on that conversation
- **AND** its native session uses the task's current effective directory

#### Scenario: Add another continuous conversation

- **WHEN** the user selects the plus action in a task that already has a conversation and then selects a preset card
- **THEN** a new native DSH conversation is added as another tab associated with that same task
- **AND** the card's preset is selected on that conversation

#### Scenario: Prepare the first conversation

- **WHEN** an execution preparation runs for a task that has no conversation and its worktree question is answered
- **THEN** the first native DSH conversation is created after the worktree is ready
- **AND** it is created after the move or run action is applied
- **AND** it uses the task's current effective directory

#### Scenario: Prepare the first conversation on task creation

- **WHEN** the automatic first execution on task creation prepares a task with no conversation
- **THEN** the first native DSH conversation is created after the default worktree is ready
- **AND** it uses the worktree directory, or the project directory for a folder project
- **AND** no preset selector and no model selector are presented
- **AND** the conversation uses the board's default agent preset when the board names one and the host default preset otherwise

#### Scenario: A stage instruction creates the first conversation

- **WHEN** a stage instruction needs a conversation, the task has no open conversation, and no execution preparation applies, for example a dispatched confirmed transition or an automatic advance
- **THEN** the first native DSH conversation is created in the task's current effective directory
- **AND** the stage instruction is sent to it

#### Scenario: An automatic advance creates the first conversation

- **WHEN** an automatic advance needs a conversation and the task has no open conversation
- **THEN** one native DSH conversation is created
- **AND** the destination instruction is sent to it

#### Scenario: A cross-card message creates the first conversation

- **WHEN** a cross-card message delivery needs a conversation and the target task has no open conversation
- **THEN** the first native DSH conversation is created after the task's worktree or base-project preparation completes
- **AND** the cross-card message is delivered to that conversation
- **AND** the conversation uses the board's default model when the board names one and the deployment default otherwise, rather than a card preset
- **AND** it uses the board's default agent preset when the board names one and the host default preset otherwise

#### Scenario: Withhold the explicit start until the worktree choice

- **WHEN** the user requests the explicit first start for a Git-backed task with no worktree, no recorded base-project choice, and no conversation
- **THEN** no conversation is created
- **AND** the Conversations section presents the pending worktree choice

#### Scenario: Start the first conversation after a worktree choice

- **WHEN** the task has a ready worktree, an attached worktree, or a recorded base-project choice
- **THEN** the card start creates the first conversation at the task's current effective directory

#### Scenario: Run a scripted first stage without creating a chat

- **WHEN** a newly created task enters a scripted initial stage
- **THEN** its script-only execution has no native conversation tab
- **AND** the normal explicit native conversation actions remain available under their existing preconditions

#### Scenario: Create the agent conversation of an instructed stage

- **WHEN** a stage instruction names an agent and the task has no conversation for that agent
- **THEN** one native DSH conversation is created in the task's current effective directory
- **AND** it runs that agent's preset and model
- **AND** the stage instruction is sent to it

#### Scenario: Create a conversation only for a downstream agent instruction

- **WHEN** a scripted output enters an agent stage and the task has no open conversation
- **THEN** one conversation is created in the task's effective directory for that agent instruction
- **AND** the instruction includes the identified scripted handoff
- **AND** no conversation was required for the source script

### Requirement: Continuous sessions retain separate histories
Each conversation tab SHALL represent a continuous native DSH session with its own retained identity and history. Switching between task conversation tabs or reopening the task drawer SHALL return to those existing sessions instead of replacing them with newly created sessions. Within a mounted task drawer, returning to a conversation that was already visited SHALL reuse its already-open native Session without opening it or downloading its history again.

#### Scenario: Return to a previous conversation tab
- **WHEN** a user switches from one task conversation tab to another and then returns
- **THEN** the original tab still represents the same session with its prior messages

#### Scenario: Reopen a task containing multiple conversations
- **WHEN** a user closes and later reopens a task drawer containing multiple conversations
- **THEN** the task still provides its existing conversation sessions and their histories

#### Scenario: Reuse a warm conversation without reopening it
- **WHEN** a user returns to a conversation tab that was already visited while the same task drawer stayed open
- **THEN** the tab still represents the same session with its prior messages
- **AND** the conversation is not opened again from its history before it is presented

### Requirement: Shared effective task directory
Every conversation associated with a task SHALL use the same effective task directory, resolved from its base project path or equivalent project subdirectory within its worktree. A newly added conversation SHALL inherit the task's current effective directory. A successful directory migration SHALL update the existing sessions without replacing them or discarding their histories.

#### Scenario: Add a tab after worktree activation
- **WHEN** a task is using /worktrees/task-42/services/api and the user adds another conversation tab
- **THEN** that new conversation uses /worktrees/task-42/services/api as its effective agent directory

#### Scenario: Preserve sessions across a directory migration
- **WHEN** all task conversations are idle and a requested directory migration successfully completes
- **THEN** every conversation uses the new task directory and retains the same native session identity and prior history

### Requirement: Reuse the native DSH conversation experience

Task conversation tabs SHALL render the host's public native conversation window — its Session header, View tabs, transcript, composer, Session statistics, and execution — rather than introducing a replacement shell or agent runtime. Embedding the window in a drawer SHALL preserve the host's applicable tools, execution, permissions, mode selection, View selection, and the host's own composition of its subagent catalog, lineage, and branch actions.

#### Scenario: Render the native conversation surface
- **WHEN** a user opens a task conversation in the drawer
- **THEN** the drawer presents the host's native conversation window
- **AND** it does not present a plugin-owned replacement for the header, transcript, or composer

#### Scenario: Use native chat inside a task tab
- **WHEN** a user sends a message through a task's embedded native conversation
- **THEN** the request is handled as a native DSH conversation turn subject to the host's applicable execution and permission behavior

#### Scenario: Follow native subagent navigation
- **WHEN** the user selects a subagent in the window's native lineage or subagent catalog
- **THEN** the drawer follows that navigation and presents the descendant inside itself
- **AND** the host's main-panel navigation is not used for a target the open task owns
- **AND** no plugin-owned replacement of the catalog or lineage is rendered

### Requirement: No new bidirectional main-chat shortcuts
The plugin SHALL NOT add dedicated task-card-to-main-chat or main-chat-to-task-card navigation shortcuts as part of this capability. This exclusion SHALL NOT remove or disable existing native DSH navigation or the approved product tools in ordinary DSH chats.

#### Scenario: Access a task without a new main-chat shortcut
- **WHEN** the plugin exposes the task drawer and its conversation tabs
- **THEN** it provides no new dedicated action to open those task conversations in the main chat or jump from the main chat back to their card

#### Scenario: Preserve ordinary native chat access
- **WHEN** a user uses an ordinary DSH chat outside a task drawer
- **THEN** native chat navigation remains available and this capability does not disable approved board tools or structured question forms there

### Requirement: First-turn task context

The plugin SHALL inject a durable task-context message into the first model step of a task conversation before the first message of the conversation, whatever that message's source. The context SHALL contain the task title, task identifier, description, workflow stage at first contact, the owning Hub name, and the owning board name. It SHALL also contain the workflow map defined by `stage-orientation`, including task-specific state for this task, as a first-contact snapshot, regardless of the conversation's preset. The durable message SHALL identify the stage entry it describes when the task has one. It SHALL NOT require a startup tool call. The context SHALL distinguish absent descriptions from authored text and SHALL NOT include other stages' full instructions, scripts, or the exact YAML. The message SHALL be a plugin-sourced native message, SHALL NOT be a user-authored chat message or a system prompt, and SHALL NOT start a turn.

The conversation SHALL present the context as an inline visible context row using the host's native context-row presentation. If that presentation is unavailable, an inline fallback row SHALL preserve the context text. The row SHALL be part of the transcript flow, SHALL appear at the injected message's position, and SHALL scroll with the transcript rather than remaining fixed over it. It SHALL be visible wherever the task conversation is rendered, including the drawer and ordinary native DSH chat. The context SHALL be injected at most once per conversation; later turns and stage instructions SHALL NOT repeat it. Each new conversation SHALL receive its own first-turn context. A conversation with existing messages SHALL NOT receive a new first-turn context, and conversations whose first message predates this behavior SHALL NOT be backfilled.

#### Scenario: First question in the initial column

- **WHEN** the user sends the first message in a task conversation while the task is in the initial stage
- **THEN** the first model request contains the injected task-context message before the user's message
- **AND** the context identifies the task's Hub and board
- **AND** the conversation shows the inline context row at the injected message's position
- **AND** the user's message contains only the text the user sent
- **AND** the task-context message does not start a turn

#### Scenario: First stage instruction in a blank conversation

- **WHEN** a stage instruction is delivered as the first message of a task conversation
- **THEN** the first model request contains the injected task-context message before the instruction
- **AND** the stage-instruction context message contains the orientation block defined by `stage-orientation`, the stage instruction and, when the stage configures two or more transition targets, the transition briefing defined by `kanban-board`
- **AND** both the task-context row and the stage-instruction row are visible in the conversation

#### Scenario: Use the task's board context

- **WHEN** an agent reads the first-turn task context
- **THEN** it can identify the task's board and Hub without inferring them from the native workspace
- **AND** board-scoped tools can resolve the task's board from the conversation

#### Scenario: Scroll with the transcript

- **WHEN** the user scrolls the conversation containing the task-context row
- **THEN** the row moves with the transcript content
- **AND** it does not remain pinned over the transcript

#### Scenario: Visible in ordinary native chat

- **WHEN** a task conversation containing the injected task context is opened in ordinary native DSH chat
- **THEN** the inline context row is visible there as well
- **AND** the presentation is the same as in the drawer

#### Scenario: Later stage instruction

- **WHEN** the user runs or sends a stage instruction after the conversation's first message
- **THEN** the instruction is delivered without repeating the task context
- **AND** the task-context row is not added again

#### Scenario: New conversation after an existing one

- **WHEN** the user creates another task conversation and sends its first message
- **THEN** that conversation receives its own first-turn task-context message
- **AND** the existing conversation is unchanged

#### Scenario: Resume a conversation with history

- **WHEN** a task conversation whose first message already exists is resumed
- **THEN** no new task-context message is injected
- **AND** the durable history and existing context row remain

#### Scenario: Preserve access to an oversized snapshot

- **WHEN** the workflow map exceeds the 16 KiB first-contact budget
- **THEN** the context names each omitted stage and omits it whole without truncating an authored description or condition
- **AND** the summary tool provides authorized continuation or paginated record reads

#### Scenario: Inject workflow context for every task preset

- **WHEN** the first model step of a task conversation starts using any preset
- **THEN** the existing task-context message contains the workflow map for the task's board
- **AND** it identifies the current stage, stage descriptions and route conditions, project scope, sharing state, and automatic-mode state available at first contact
- **AND** the agent does not need to call a summary tool to obtain that initial context

#### Scenario: Do not pretend the first-contact snapshot is current

- **WHEN** the workflow or task changes after the first context message was delivered
- **THEN** the original context remains labeled as a first-contact snapshot and is not silently replaced
- **AND** current transition choices are read through the transition discovery tool before a routing decision

### Requirement: Fork adoption into the task conversation

When a native DSH conversation fork is created or resumed on a host that records the fork's direct parent session, the plugin SHALL adopt it as another conversation of the task that retains that parent when the fork does not record `origin: subagent`, is not already associated with a task, and its direct parent is a retained conversation of that task. A host that records no lineage leaves an unclaimed fork foreign; the drawer's own branch navigation is covered by the proof in Fork claimed from the task drawer. The plugin SHALL NOT adopt a fork of a subagent descendant, a fork of a session that no task retains, or a session already associated with a task. Adoption SHALL be idempotent and SHALL NOT attach the same session to a task twice.

Adoption SHALL align the fork's effective directory with the task's effective directory before associating it. When that alignment fails, the plugin SHALL NOT associate the fork and SHALL report the failure. Adoption SHALL associate the fork through the same conversation-retention path as an explicit conversation creation, so the new conversation appears as an open conversation tab after the task's existing conversations and receives the task's normal conversation behavior. Adoption itself SHALL NOT change the native DSH navigation that follows a fork. Whether an adopted conversation becomes the active tab is decided by the drawer that claimed it, as defined by Fork claimed from the task drawer; an adoption the drawer did not claim SHALL be appended without becoming the active conversation.

When the task has a pending context operation at adoption time, the plugin SHALL retry adoption for a bounded interval and SHALL report the failure when the task remains unavailable. An adoption failure SHALL NOT fail, cancel, or roll back the native fork.

#### Scenario: Adopt a fork of a task conversation
- **WHEN** a user branches a retained conversation of a task
- **THEN** the fork is associated with that same task as a new conversation
- **AND** the task drawer shows it as an open conversation tab after the existing conversations

#### Scenario: Adopt a fork when its session is resumed
- **WHEN** a fork of a task conversation that is not yet associated with any task is resumed
- **THEN** the plugin adopts it into that task

#### Scenario: Do not adopt a fork of a subagent descendant
- **WHEN** a user branches a native subagent descendant of a task conversation
- **THEN** the fork remains foreign
- **AND** the task conversation tabs, session IDs, and closed-conversation list are unchanged

#### Scenario: Do not adopt a fork with no task-retained direct parent
- **WHEN** a fork's direct parent session is not a retained conversation of any task
- **THEN** the plugin does not associate the fork with a task

#### Scenario: Do not adopt the same session twice
- **WHEN** an adoption is announced again for a session already associated with a task
- **THEN** the plugin leaves the task conversation list unchanged

#### Scenario: Align the fork directory before associating it
- **WHEN** a fork of a task conversation has an effective directory that differs from the task's effective directory
- **THEN** the plugin moves the fork to the task's effective directory before associating it
- **AND** the adopted conversation can execute in the task directory

#### Scenario: A failed directory alignment leaves the fork foreign
- **WHEN** the plugin cannot move a fork to the task's effective directory
- **THEN** the plugin does not associate the fork with the task
- **AND** it reports the failure without canceling the native fork

#### Scenario: Retry while the task is busy
- **WHEN** a fork is created while the task has a pending context operation
- **THEN** the plugin retries adoption for a bounded interval
- **AND** it associates the fork if the task becomes available within that interval
- **AND** it reports the failure and leaves the fork foreign when the task remains unavailable

#### Scenario: Do not select the adopted conversation automatically
- **WHEN** a fork is adopted without a claim from the open drawer, including a fork created from the window's session action
- **THEN** the adopted conversation is appended without changing the active conversation
- **AND** only a fork the drawer claimed becomes active, as defined by Fork claimed from the task drawer

#### Scenario: Adopt a fork of a closed conversation as open
- **WHEN** a user branches a closed conversation of a task
- **THEN** the fork is adopted as an open conversation tab
- **AND** the original closed conversation remains closed

### Requirement: Visible operation status and recovery

The task drawer SHALL show the task's current context operation above its section tabs for every operation kind, including create, attach, return, remove, and delete. The status SHALL distinguish queued, waiting, in progress, and failed states; SHALL state which steps completed and which remain; and SHALL offer Retry when the recorded operation can resume. It SHALL offer Return only when returning the task's conversations to the base project is permitted; it SHALL NOT offer Return once native conversation archiving has begun. It SHALL offer a force action only when a worktree-only removal failed the sharing preflight with `SHARED_WORKTREE`. It SHALL offer a discard action for a failed creation whose checkout is incomplete, and a cancel action while a worktree-scoped Git command is running. The status SHALL name the checkout state among the steps it reports: absent, empty, incomplete, or registered. It SHALL present a failure that the last action produced without recording it as a failure of the recorded operation, labeled as not saved. The status SHALL remain visible from the Conversations, Info, Git, and Notes sections and SHALL use user-facing language rather than a raw error code as its primary explanation. A destructive confirmation SHALL close when the host accepts the operation; if that operation later fails, reopening the confirmation SHALL present the recorded failure and its recovery instead of presenting the task as deleted.

#### Scenario: A failed deletion is visible from every section

- **WHEN** a deletion fails before moving any conversation, removing the worktree, or archiving a conversation
- **THEN** opening the task drawer shows the failed operation above the tabs from any section
- **AND** the status states that no chats were moved and no worktree or archive change completed
- **AND** Retry and Return are available when their preconditions permit

#### Scenario: Waiting for idle is visible

- **WHEN** a context operation is waiting for every task conversation to become idle
- **THEN** the status explains that it is waiting and remains visible outside Conversations and Git
- **AND** it does not present the operation as failed

#### Scenario: Queued deletion is visible

- **WHEN** an accepted deletion is waiting for its turn in the destructive-operation queue
- **THEN** the status identifies the operation as queued rather than waiting for idle or in progress
- **AND** the status remains visible outside Conversations and Git

#### Scenario: Return is unavailable after archiving starts

- **WHEN** a failed deletion has already archived at least one native conversation
- **THEN** the status does not offer Return as a recovery action
- **AND** it directs the user to retry the recorded deletion instead

#### Scenario: Force recovery is offered for a shared checkout

- **WHEN** a worktree-only removal failed with `SHARED_WORKTREE`
- **THEN** the operation status offers the force action
- **AND** the force confirmation lists the affected tasks and conversations before the action can proceed

#### Scenario: Confirmation reopens with the recorded failure

- **WHEN** an accepted destructive operation later failed and the user reopens its confirmation
- **THEN** the confirmation presents the recorded failure and recovery actions
- **AND** it does not present the operation as completed

#### Scenario: Operation copy follows the operation kind

- **WHEN** the current operation is a worktree creation, attachment, return, removal, or task deletion
- **THEN** the status uses copy and recovery actions appropriate to that kind and phase
- **AND** it does not describe a deletion as a "worktree operation" or report a "conversations switched" count as the primary explanation

#### Scenario: An incomplete checkout offers discard

- **WHEN** a worktree creation failed and the recorded checkout state is present without a registration
- **THEN** the status offers the discard action together with the other recovery actions
- **AND** a confirmation lists the destination, the empty parents, and the reused branch before anything is removed

#### Scenario: A running checkout can be cancelled

- **WHEN** a worktree-scoped Git command is running for a task
- **THEN** the status offers a cancel action
- **AND** cancelling records the failure with `OPERATION_CANCELLED` and keeps the recovery actions available

#### Scenario: The last action's failure is not read as recorded

- **WHEN** an action fails while the operation already records a failure
- **THEN** the status presents the last action's failure as not saved
- **AND** it does not present the two failures as the same epoch

#### Scenario: The checkout state is named

- **WHEN** a failed creation reports which steps completed
- **THEN** the status names the checkout state as absent, empty, incomplete, or registered
- **AND** it does not report a partial checkout as "not completed" alone

### Requirement: Conversation tab attention indicators

Each open conversation tab in the Conversations section SHALL present that conversation's blue unread, orange awaiting-reply, and red failure indicators, with the same meaning as the attention indicators defined by Coexisting attention indicators across task conversations in `kanban-board`. The indicators SHALL be scoped per conversation so a task with several conversations shows which conversation is pending, SHALL update live while the drawer is open, and SHALL be available to assistive technology as part of the tab's accessible name. Updates SHALL reflect the final state after a burst of activity, including while many conversations run concurrently; a bounded coalescing delay of no more than a few hundred milliseconds is permitted, and no update may be dropped. Closed-conversation entries SHALL NOT present attention indicators.

#### Scenario: Show which conversation is pending
- **WHEN** a task has several open conversation tabs with different attention states
- **THEN** each tab presents its own conversation's attention indicators
- **AND** a tab without attention presents none

#### Scenario: Update the tab live
- **WHEN** an open conversation gains an unread, awaiting-reply, or failure state while the drawer is open
- **THEN** its tab presents the corresponding indicator without a reload

#### Scenario: Present the final state after a burst
- **WHEN** several conversations change attention state in quick succession while the drawer is open
- **THEN** every affected tab eventually presents that conversation's final attention state without a reload
- **AND** a bounded delay before the final state is presented is acceptable

#### Scenario: Clear the read indicators on the viewed tab
- **WHEN** the active conversation is read and its blue and red indicators clear
- **THEN** its tab stops presenting those indicators
- **AND** the other conversation tabs keep their own indicators

#### Scenario: Expose the indicators to assistive technology
- **WHEN** assistive technology reads a conversation tab with pending attention
- **THEN** the tab's accessible name includes the applicable unread, awaiting-reply, or failure states

#### Scenario: Closed entries show no indicators
- **WHEN** a conversation tab is closed, including one whose turn settles after the close
- **THEN** its closed-conversation entry presents no attention indicators

### Requirement: Conversation attention acknowledgment
The drawer SHALL acknowledge a conversation's last settled assistant turn when the conversation's native content is mounted in the Conversations section and the page is visible, and when the conversation's tab is closed. While the content remains mounted and the page visible, a turn that settles SHALL be acknowledged when it settles. The active board's mark-all-read action defined by Board-wide mark all as read in `kanban-board` SHALL also acknowledge the last settled turn of every conversation of every task on that board, without displaying those conversations. Acknowledgment SHALL be per conversation, SHALL NOT acknowledge another conversation of the same task unless the board's mark-all-read action requests it, and SHALL persist across reloads and plugin restarts. Closing a tab SHALL acknowledge only the turn settled at the moment of closing; a turn that settles after the close SHALL remain unread at the task level. Content that is not visible SHALL NOT acknowledge a turn that settles while it is not being read.

#### Scenario: Acknowledge the viewed conversation

- **WHEN** a conversation with an unread or failed settled turn is displayed in the Conversations section
- **THEN** that conversation's blue and red indicators clear
- **AND** the acknowledgment persists after a reload

#### Scenario: Keep the other conversations unread

- **WHEN** two conversations have unread settled turns and only one is displayed
- **THEN** only the displayed conversation is acknowledged
- **AND** the other conversation stays unread

#### Scenario: A settle while watching is acknowledged

- **WHEN** a turn settles while its conversation content is mounted and the page is visible
- **THEN** the conversation does not present unread or failure indicators for that turn

#### Scenario: Do not acknowledge while the page is hidden

- **WHEN** the page is hidden while the conversation content is mounted and a turn settles
- **THEN** the conversation presents its unread or failure indicator until the page becomes visible again

#### Scenario: Close acknowledges the current settled turn

- **WHEN** the user closes a conversation tab
- **THEN** that conversation's last settled turn is acknowledged

#### Scenario: A turn after the close stays unread

- **WHEN** a closed conversation settles another turn after its tab was closed
- **THEN** the task-level attention presents that turn as unread or failed
- **AND** the closed-conversation entry presents no attention indicators

#### Scenario: Acknowledge a whole board without reading it

- **WHEN** the board's mark-all-read action acknowledges every conversation of every task on the active board
- **THEN** each of those conversations records the sequence of its own last settled turn
- **AND** the acknowledgment persists after a reload even though none of those conversations was displayed

#### Scenario: A board acknowledgment leaves other boards untouched

- **WHEN** the mark-all-read action acknowledges one board
- **THEN** conversations of tasks on other boards keep their recorded acknowledgment
- **AND** their indicators do not change

### Requirement: Closed conversations stay out of the conversation flow
The Conversations section SHALL NOT reserve space in the conversation body for closed conversations. Closed conversations SHALL be reachable from a compact control at the end of the open-conversation tab strip, before the new-conversation action. The control SHALL be presented only when the task has at least one closed conversation and SHALL show a small history icon and the closed-conversation count. Its accessible name SHALL state the number of closed conversations.

Activating the control SHALL open an anchored, non-modal popover listing the task's closed conversations. Each entry SHALL be a button whose visible label is the native DSH session title when one exists and `Agent N` otherwise. Activating an entry SHALL reopen that conversation and select it. A reopen failure SHALL be presented inside the popover and SHALL NOT close it. The popover SHALL close on Escape, on an outside click, and after a successful reopen. While a reopen is pending, Escape and an outside click SHALL NOT dismiss the popover, so that a failure can be presented there. While the popover is open, Escape SHALL dismiss only the popover and SHALL NOT close the task drawer. Escape and an outside click SHALL return focus to the closed-conversations control. A successful reopen SHALL move focus to the reopened conversation tab, falling back to the control when that tab is not available. The popover SHALL be scrollable when its list exceeds the available height.

When every conversation is closed, the section SHALL present a short empty state that points to the closed-conversations control without duplicating the closed list or adding a second reopen action.

#### Scenario: Show the closed-conversations control only when needed
- **WHEN** a task has no closed conversations
- **THEN** the Conversations section does not present the closed-conversations control
- **AND** the conversation body keeps its full height

#### Scenario: Open the closed-conversation list
- **WHEN** a task has closed conversations and the user activates the closed-conversations control
- **THEN** an anchored popover lists those conversations
- **AND** each entry shows the native session title or `Agent N`
- **AND** the conversation body is not resized by the list

#### Scenario: Reopen from the list
- **WHEN** the user activates a closed conversation entry
- **THEN** the conversation is reopened and selected
- **AND** its session and history are preserved
- **AND** the popover closes
- **AND** focus moves to the reopened conversation tab

#### Scenario: Reopen failure stays in the popover
- **WHEN** reopening a closed conversation fails
- **THEN** the failure is presented inside the popover
- **AND** the popover remains open for another attempt

#### Scenario: Keep the popover open while reopening
- **WHEN** a reopen is pending and the user presses Escape or clicks outside the popover
- **THEN** the popover remains open
- **AND** the pending entry is presented as unavailable

#### Scenario: Dismiss the closed-conversation list
- **WHEN** the popover is open and the user presses Escape, or clicks outside it but inside the task drawer
- **THEN** the popover closes
- **AND** focus returns to the closed-conversations control
- **AND** the task drawer remains open

#### Scenario: Empty state points to the control
- **WHEN** every task conversation is closed
- **THEN** the Conversations section presents a short empty state that points to the closed-conversations control
- **AND** it does not repeat the closed list or add a second reopen action

### Requirement: Immediate native conversation opening

Opening a task conversation SHALL present the host's native conversation window without waiting for a Session-catalog refresh or for history opening to settle. The drawer SHALL acquire the native Session and present the hosted window and the conversation close action immediately; history settling SHALL be presented through the host window's native settling state rather than a plugin-owned blocking placeholder. A Session-catalog refresh SHALL be attempted only when the requested Session is unknown to the client catalog, and SHALL be attempted at most once per opening attempt before a failure is reported. A failed history or session opening SHALL be reported by the drawer with the close action available, presenting the diagnosis defined by `session-diagnostics`, and the drawer SHALL NOT present a plugin-owned message that instructs the person to close and reopen the conversation as a remedy.

#### Scenario: Open a conversation that is already open in DSH

- **WHEN** a user opens a task conversation whose native Session is already open in the DSH main panel
- **THEN** the drawer presents the hosted conversation window immediately
- **AND** it does not acquire the session through a Session-catalog refresh
- **AND** it does not make the history wait again before presenting the conversation

#### Scenario: Open a conversation that is not open anywhere

- **WHEN** a user opens a task conversation that no DSH surface has open
- **THEN** the drawer presents the hosted window and the host's native settling state immediately
- **AND** the transcript is presented when history settles
- **AND** the conversation tab and close action remain available while history settles

#### Scenario: Open a Session missing from the client catalog

- **WHEN** a requested task Session is unknown to the client catalog
- **THEN** the drawer refreshes the catalog once and acquires the Session
- **AND** it presents the hosted conversation window instead of an indefinite placeholder
- **AND** if the Session still cannot be acquired, the failure is reported without trapping the conversation tab

#### Scenario: Close a conversation whose history failed

- **WHEN** the native conversation reports that its history could not open
- **THEN** the drawer presents the diagnosis defined by `session-diagnostics` in the conversation area
- **AND** it does not replace that diagnosis with a plugin-owned instruction to close and reopen the conversation
- **AND** the conversation's close action remains available in its tab

### Requirement: Attention indicators fill after the drawer's first paint

The drawer SHALL present the conversation tabs and the selected conversation without waiting for every conversation of the task to resolve its attention facts. A tab whose conversation facts are still resolving MAY present no indicator until they resolve. The conversations of the task whose drawer is open SHALL be resolved before unrelated historical conversations. Indicators SHALL appear without a reload, and the final state of a burst of activity SHALL NOT be dropped. Acknowledgment and read behavior SHALL be unchanged.

#### Scenario: Drawer first, indicators later

- **WHEN** the user opens a task drawer while its conversations' attention facts are still resolving
- **THEN** the conversation tabs and the selected conversation are presented
- **AND** each tab presents its indicators as its facts resolve, without a reload

#### Scenario: Prioritize the open task's conversations

- **WHEN** the open task's conversations and other tasks' historical conversations are both unresolved
- **THEN** the open task's conversations are resolved first

#### Scenario: A late indicator does not acknowledge a turn

- **WHEN** a tab presents its unread or failure indicator after the drawer's first paint
- **THEN** presenting that indicator does not itself acknowledge the conversation's settled turn
- **AND** the turn remains unread or failed until the conversation is displayed as defined by Conversation attention acknowledgment

#### Scenario: Keep the final state after a burst

- **WHEN** several conversations of the open task change attention in quick succession
- **THEN** every affected tab eventually presents that conversation's final attention state without a reload

### Requirement: Native conversation window in the task drawer

In the Conversations section, the task drawer SHALL render one occurrence of the host's public native conversation window for the active task conversation instead of assembling the conversation chrome itself. The occurrence SHALL use the embedded variant and SHALL take its Session from the retained Session area that wraps it; the plugin SHALL NOT pass a Session identity as an occurrence prop. While the transient peek defined by Transient subagent peek inside the task drawer is open, the same occurrence SHALL render the peeked descendant and the drawer SHALL keep presenting the task's conversation tabs around it.

The host window SHALL compose the complete native surface: the Session header — title ancestry, View tabs and their More menu, header actions, header utilities, and the right-bar corner — and the conversation body — the active View, transcript, composer, and Session statistics, including the composer statistics footer. The drawer SHALL NOT mount, register, or fabricate any header component, header input, View roster, or pin state. Contributions registered by the host and its plugins SHALL render through the window without per-occurrence registration. The drawer MAY render its own agent-preset card picker outside the window, as defined by Agent-preset cards start task conversations.

View facts SHALL remain per-Session and shared with the main panel: the View roster, unpinned View choices, the active View, and the composer draft SHALL NOT be duplicated by the drawer occurrence. The body SHALL use the View selected for that Session; the plugin SHALL NOT force a View or a conversation phase. An embedded occurrence SHALL omit the leading global-navigation seat and the application window-drag marker, and SHALL NOT inherit the main conversation column's frame clearance.

The drawer SHALL keep the conversation-surface gates around the occurrence: it SHALL track the displayed task conversation for read state, SHALL refuse to mount a second live composer for a Session that already has one, and SHALL report an open failure with the close action available. A peeked descendant SHALL NOT be acknowledged as a task conversation for read state or task attention. A header contribution that fails SHALL be reported and contained by the host's slot composition; the drawer SHALL NOT substitute a plugin-owned header or fallback row.

The window SHALL follow the active task conversation tab, including switching between root conversations, and SHALL NOT appear in the Info, Git, or Notes sections.

#### Scenario: Show the native window for the active conversation
- **WHEN** the user opens the Conversations section for a task conversation
- **THEN** the drawer renders the host's native conversation window
- **AND** the window shows the Session title and ancestry, View tabs and their More menu, header actions, header utilities, and the right-bar corner
- **AND** the window shows the transcript, composer, and Session statistics footer

#### Scenario: Bind the Session from the retained area
- **WHEN** the drawer renders the window occurrence for a retained conversation or a peeked descendant
- **THEN** the occurrence renders that Session's window without receiving a Session identity in its props

#### Scenario: Render the peeked descendant through the same occurrence
- **WHEN** the drawer presents a transient subagent peek
- **THEN** the same window occurrence renders the descendant with its own native header and body
- **AND** the task conversation tabs remain around it

#### Scenario: Render the host header extension points
- **WHEN** a host plugin has registered an entry in a header action, utility, View More, or corner extension point
- **THEN** that entry renders in the drawer's window through the host composition
- **AND** the plugin registers no second copy of that entry for the drawer

#### Scenario: Share Views with the main panel
- **WHEN** the user selects a View tab in the drawer's window and the main panel shows the same Session
- **THEN** the main panel shows that View selected as well
- **AND** the drawer mounts no second View roster or stored selection

#### Scenario: Keep the selected View
- **WHEN** the user opens a task conversation whose Session has a selected View other than Chat
- **THEN** the drawer renders that View
- **AND** the plugin does not force the Chat View

#### Scenario: Contain a failing header contribution
- **WHEN** a host header contribution throws while the drawer's window renders
- **THEN** the host composition reports the failure and retires that contribution
- **AND** the rest of the window keeps rendering
- **AND** the drawer does not replace the header with a plugin-owned fallback

#### Scenario: Keep task sections free of the window
- **WHEN** the user opens the Info, Git, or Notes section
- **THEN** the conversation window is not shown

### Requirement: Host compatibility for the conversation window

The client SHALL render the public `conversation.window` occurrence when the running host declares it. When the Factory is not declared, the drawer SHALL present an explicit notice that the DSH version must be updated and SHALL NOT render a blank conversation area, a manually assembled header, or a plugin-owned replica of the window. The plugin SHALL use the supported DSH 0.2.2 compatibility baseline defined by `plugin-distribution` and SHALL NOT retain 0.2.1-rc.2 as an installation constraint or require a DSH patch. The absence of this public window capability SHALL remain an explicit update diagnostic rather than justification for a plugin-owned replica.

#### Scenario: Render on a supported host

- **WHEN** the plugin runs on a DSH host that declares `conversation.window`
- **THEN** the drawer renders the host window without a DSH patch

#### Scenario: Report an unsupported host

- **WHEN** the running DSH host does not declare `conversation.window`
- **THEN** the drawer presents an explicit notice that the DSH version must be updated
- **AND** it does not present an empty conversation area as if the conversation were unavailable

#### Scenario: Do not resurrect the manual header

- **WHEN** the Factory is unavailable
- **THEN** the drawer does not fall back to a hand-assembled native header or a plugin-owned header replica

### Requirement: Close the active conversation from its tab

The Conversations section SHALL present the close action for the active task conversation inside that conversation's tab, to the right of its title. The action SHALL be a control separate from the tab's selection target and SHALL NOT change the selected conversation when activated. It SHALL close the active root conversation and SHALL be disabled while a conversation command is pending. Its accessible name SHALL identify the conversation being closed.

The action SHALL remain reachable while the native conversation body is loading or has failed to open, so that the tab can still be closed. Closing SHALL only hide the conversation from the open-tab strip; it SHALL NOT archive the native session, delete its history, or change the task's session identifiers.

#### Scenario: Close the active conversation

- **WHEN** the user activates the close action in the active conversation's tab
- **THEN** that conversation moves to the closed state
- **AND** its native session and history remain
- **AND** the drawer selects the next open conversation or presents the all-closed empty state

#### Scenario: Keep the selection unchanged

- **WHEN** the user activates the close action inside the active tab
- **THEN** the close action does not first select a different conversation
- **AND** the tab's own selection target remains separate from the close control

#### Scenario: Show the close action only on the active tab

- **WHEN** the task has several open conversation tabs
- **THEN** only the active conversation's tab presents the close action

#### Scenario: Keep the close action available when the native body fails

- **WHEN** the active conversation's native body is loading or fails to open
- **THEN** the close action remains available in the conversation tab
- **AND** activating it closes the conversation rather than trapping the user in the failed view

#### Scenario: Disable the close action while a command is pending

- **WHEN** a conversation close, reopen, or create command is pending
- **THEN** the close action is disabled
- **AND** it becomes available again when the command settles

### Requirement: Agent-preset cards start task conversations

In the Conversations section, when the task has no open conversation, or when the user requests a new
conversation with the plus action, the drawer SHALL present the host's native agent-preset roster as
selectable cards in the conversation area. The cards SHALL replace the standalone start-conversation
button. Activating a card SHALL create a native conversation for the task, select that preset on the
created session through the host's native preset selection, and open that conversation.

When the task's board names a default agent preset and the roster offers it, the drawer SHALL mark
that card as the board default and SHALL give it initial focus. Activating a card SHALL remain
required, and no conversation SHALL be created without an activation. When the roster does not offer
the board's default preset, no card SHALL be marked.

The roster SHALL use the host's native preset list and selection behavior, excluding presets the
native picker would hide: broken presets, and coding-tools-gated presets while developer tools are
disabled. The plugin SHALL NOT store a task-level default mode and SHALL NOT own or define a preset;
the board's default agent preset is a board configuration, and the host roster remains the only
source of available presets.

When the preset selection fails after the conversation was created, the conversation SHALL remain
open with the board's default agent preset when the board names one and the host default preset
otherwise, the drawer SHALL report the failure in the conversation area, and the card choice SHALL
remain available to retry the selection on that same conversation. A failed roster load SHALL be
reported with a retry action. Canceling the plus action's choice SHALL create no conversation;
selecting another conversation tab SHALL discard the choice. The drawer SHALL NOT depend on the
host's own blank-conversation preset seat or read-only mode label, which remain host-owned and may be
absent outside the main panel.

#### Scenario: Show the preset cards for a task without conversations

- **WHEN** the user opens the Conversations section for a task with no open conversation
- **THEN** the drawer shows the host's agent-preset roster as selectable cards in the conversation area
- **AND** it does not show a standalone start-conversation button

#### Scenario: Mark and focus the board default preset

- **WHEN** the task's board names a default agent preset that the roster offers
- **THEN** that card is marked as the board default
- **AND** it receives initial focus
- **AND** no conversation is created until a card is activated

#### Scenario: Do not mark a preset the roster lacks

- **WHEN** the task's board names a default agent preset that the roster does not offer
- **THEN** no card is marked as the board default

#### Scenario: Start a conversation from a card

- **WHEN** the user activates a preset card for a task with no open conversation
- **THEN** a native conversation is created for the task
- **AND** the chosen preset is selected on that conversation through the host's preset selection
- **AND** the drawer opens that conversation's window

#### Scenario: Open the preset choice from the plus action

- **WHEN** the task already has an open conversation and the user activates the plus action
- **THEN** the drawer presents the preset cards in the conversation area
- **AND** activating a card creates another native conversation with that preset and opens it

#### Scenario: Keep the conversation after a preset selection failure

- **WHEN** the preset selection fails after the conversation was created from a card
- **THEN** the conversation remains open with the board's default agent preset when the board names one and the host default preset otherwise
- **AND** the drawer reports the failure in the conversation area
- **AND** the card choice remains available to retry the selection on that same conversation

#### Scenario: Cancel the plus action's choice

- **WHEN** the user cancels the preset choice opened from the plus action
- **THEN** no conversation is created
- **AND** the previously active conversation remains displayed

#### Scenario: Report a roster failure with retry

- **WHEN** the host's agent-preset roster cannot be loaded
- **THEN** the drawer reports the failure in the conversation area
- **AND** it offers a retry action

#### Scenario: Do not persist a task default

- **WHEN** the user starts conversations with different card choices
- **THEN** each conversation uses the preset selected for it
- **AND** the plugin has not written a task-level mode field

### Requirement: Task conversation lineage and ownership

The plugin SHALL treat a task's native conversation lineage as its retained top-level conversation sessions plus their direct and nested native subagent descendants whose session header records `origin: subagent`. A top-level conversation session SHALL include a conversation created for the task and a fork the task adopted. It SHALL use this lineage for ownership decisions, including shared-worktree protection and owned worktree-workspace cleanup. It SHALL NOT add subagent descendants to the task's conversation tabs, retained session IDs, or closed-conversation list, and SHALL NOT attempt to move or archive them through generic session operations. A transient peek of a descendant SHALL retain that Session only while the peek is displayed and SHALL NOT change lineage ownership or any persisted conversation fact.

Archiving a parent conversation SHALL gate its descendant sessions according to native DSH behavior. A fork the plugin has not adopted — including a fork of a subagent descendant and a fork of a session that no task retains — SHALL NOT be treated as owned by this lineage.

#### Scenario: A subagent descendant is not a conversation tab
- **WHEN** a task conversation has a native subagent child
- **THEN** the task drawer still shows only the task's retained top-level conversation tabs
- **AND** the child is not persisted as a task session ID or closed-conversation entry

#### Scenario: An in-drawer peek does not persist the child
- **WHEN** the user peeks an owned subagent descendant inside the task drawer
- **THEN** the descendant is retained only while the peek is displayed
- **AND** the task's tabs, session IDs, closed-conversation list, and ownership are unchanged when the peek ends

#### Scenario: A direct or nested subagent descendant is owned
- **WHEN** a task conversation spawns a subagent child, and that child spawns another subagent child
- **THEN** both descendants belong to the task's conversation lineage for ownership decisions

#### Scenario: An adopted fork is a top-level task conversation
- **WHEN** the plugin has adopted a fork of a task conversation
- **THEN** the fork is one of the task's retained top-level conversation sessions
- **AND** it is owned for lineage, task deletion, and shared-worktree protection

#### Scenario: A fork remains foreign
- **WHEN** a fork was created from a subagent descendant or from a session that no task retains
- **THEN** the plugin does not treat the fork as an owned descendant or conversation

#### Scenario: Archiving a parent gates its descendants
- **WHEN** task deletion archives a top-level task conversation that has subagent descendants
- **THEN** the plugin does not archive or move those descendants individually
- **AND** native archived-parent behavior gates their execution until the native lifecycle changes

### Requirement: Warm task conversation surfaces within the open drawer

While a task drawer remains mounted, a conversation tab that has been opened SHALL remain retained when the user switches conversation tabs or moves between the Conversations, Info, Git, and Notes sections. Returning to a visited conversation within that drawer SHALL present the same native Session and its already-open history without re-opening the Session or downloading its history again. Warm retention SHALL start lazily at each conversation's first visit; a tab that was never opened SHALL NOT open its Session in the background. Closing the task drawer or closing the conversation tab SHALL release that retained conversation. Warm retention SHALL NOT acknowledge a settled turn for a conversation whose content is not visible.

#### Scenario: Return to a visited conversation tab

- **WHEN** the user switches from one task conversation tab to another and then back to the first
- **THEN** the first tab presents the same native Session and its prior messages
- **AND** its history is not opened again before the transcript is presented

#### Scenario: Return from another drawer section

- **WHEN** the user opens a task conversation, moves to Info, Git, or Notes, and returns to Conversations
- **THEN** the previously active conversation is presented with its prior messages
- **AND** its history is not opened again before the transcript is presented

#### Scenario: Warm lazily on first visit

- **WHEN** a task has several open conversation tabs and the user has visited only one of them
- **THEN** only the visited conversation is retained while the drawer remains mounted
- **AND** an unvisited tab opens its Session when the user selects it

#### Scenario: Release on drawer close

- **WHEN** the user closes the task drawer and later reopens the task
- **THEN** the task still provides its existing conversation sessions and histories
- **AND** the conversations are acquired again for the reopened drawer

#### Scenario: Release on tab close

- **WHEN** the user closes a visited conversation tab and later reopens it from the closed-conversation list
- **THEN** the reopened conversation keeps the same native Session identity and history
- **AND** its content is acquired again when it becomes active

#### Scenario: Keep an unread turn while warm but not visible

- **WHEN** a retained conversation is not visible because another drawer section is open and its turn settles
- **THEN** the conversation's unread or failure indicator remains
- **AND** the hidden content does not acknowledge the settled turn

### Requirement: Stage instruction delivery as context

When a task's current stage has an entry instruction and the host delivers that instruction to a task conversation, the host SHALL deliver exactly one plugin-sourced native message and SHALL NOT send it as a user prompt. The message SHALL start the turn that executes the instruction. Its durable source SHALL identify the stage-instruction producer, the delivery identity, and the stage entry it follows when the task has one. Its model-facing content SHALL be the orientation block defined by `stage-orientation`, then the entry instruction, then the reason the recorded transition carried when the advance consumed one, then an identified scripted handoff block when one is pending for this entry, then the transition briefing defined by `kanban-board` when that briefing applies.

The reason SHALL appear only when the delivery follows a transition the agent declared for the stage the task left, and SHALL be presented as its own block that names the stage the task came from and quotes the reason the agent recorded. A delivery that consumed no recorded reason SHALL contain no reason block.

The message SHALL declare the host's notice context form with a one-line summary. The summary SHALL name the entering stage and, when a transition destination applies, that destination — the task's recorded transition while it resolves, otherwise the first configured transition, otherwise the next stage in workflow order. A stage with no applicable destination SHALL produce a summary that names only the entering stage. The summary SHALL be bounded by the host's notice-summary limit and SHALL NOT include the reason block.

The plugin SHALL claim the message with an exclusive Chat Definition and SHALL present it with the host's native context-injection presentation as part of the transcript flow: one collapsed row that expands to the orientation block and the full instruction text, including the declared-reason block, scripted handoff block, and briefing when they apply. If that presentation is unavailable, an inline fallback row SHALL preserve the full text. The row SHALL be visible wherever the task conversation is rendered, including the task drawer and ordinary native DSH chat.

The delivery SHALL NOT be recorded as user input. It SHALL NOT be presented as a user message, SHALL NOT count as pending user work, and SHALL NOT derive a conversation title.

A delivery SHALL be admitted at most once per delivery identity. Before delivering, the host SHALL read the conversation's durable log and SHALL NOT deliver another message when a stage-instruction message with the same identity is already delivered or still pending. A delivery that has a recorded failure SHALL report the failure, SHALL leave the stage entry unresolved, and SHALL NOT be retried automatically, including after a host restart. A durable scripted handoff whose admission was interrupted or uncertain without a recorded delivery failure SHALL instead be reconciled on startup using its same delivery identity: the host SHALL first recognize already-recorded or pending context and SHALL resume only the interrupted admission when needed. This reconciliation SHALL NOT rerun the source script, duplicate accepted context, or turn a recorded failure into an automatic retry.

A scripted handoff block SHALL identify the source stage and execution, the named exit, the output message, and its delivery provenance. It SHALL remain separate from an agent-declared reason: a script result SHALL NOT fabricate a declaration or populate the agent's recorded-transition reason. The block SHALL accompany the destination's own instruction within the same identified native context message, not as a second user prompt or a second model turn. Its message SHALL NOT be included in the collapsed summary, SHALL NOT derive a conversation title, and SHALL NOT repeat the conversation's first-turn task context. Known secret values SHALL be redacted before persistence or display as defined by `scripted-steps`. A source recovery or delivery retry SHALL preserve the same delivery identity, and a handoff bound to another stage entry SHALL NOT be injected here. At actual native admission, after every awaited conversation resume, execution-context check, and durable-log read, the host SHALL confirm that both the destination entry identity and the handoff delivery identity are still authorized for the task. The final identity check and context enqueue SHALL be serialized with entry replacement. Matching only the stage identifier or finding no duplicate message SHALL NOT authorize delivery into an entry that has been replaced.

#### Scenario: Deliver the instruction as context

- **WHEN** the card run action, the timed stage instruction after a move, a confirmed transition, the automatic advance, or the first execution of a task created by an agent delivers a stage instruction
- **THEN** the conversation receives one plugin-sourced stage-instruction message
- **AND** that message starts the turn that executes the instruction
- **AND** its content is the orientation block, then the entry instruction, then the declared transition's reason when one applies, then the scripted handoff when one applies, then the transition briefing when the stage configures two or more targets

#### Scenario: Include the declared reason

- **WHEN** an advance follows a transition the agent declared and the destination stage has an entry instruction
- **THEN** the delivered message contains the reason block after the instruction
- **AND** the block names the stage the task came from and quotes the recorded reason
- **AND** the scripted handoff, when it applies, follows the reason block
- **AND** the transition briefing, when it applies, follows those context blocks

#### Scenario: Omit the reason without a declared transition

- **WHEN** a stage instruction is delivered for a move or an advance that consumed no recorded reason
- **THEN** the delivered message contains no reason block
- **AND** its content is the orientation block, then the instruction followed by any pending scripted handoff and then the briefing when that briefing applies

#### Scenario: Do not record user input

- **WHEN** a stage instruction is delivered
- **THEN** no user message records it
- **AND** the conversation's pending user work does not count it
- **AND** no conversation title is derived from it

#### Scenario: Present the native context row

- **WHEN** a delivered stage instruction is displayed in a task conversation
- **THEN** it appears as a collapsed context-injection row at its position in the transcript
- **AND** expanding the row shows the orientation block, the instruction text, the declared-reason block, scripted handoff, and briefing when they apply
- **AND** the plugin Definition delegates to the host renderer, with an inline fallback that keeps the text visible

#### Scenario: Name the stage and its target in the summary

- **WHEN** the summary is composed for a task whose stage configures transition targets and whose recorded transition resolves
- **THEN** the summary names the entering stage and the recorded target
- **AND** the summary stays within the host's notice-summary limit

#### Scenario: Keep the reason out of the summary

- **WHEN** the delivered message carries a reason block
- **THEN** the collapsed summary does not include the reason

#### Scenario: Name the default target without a recording

- **WHEN** the summary is composed for a stage that configures transition targets and the task has no recorded transition for that stage
- **THEN** the summary names the entering stage and the first configured target

#### Scenario: Name the next stage without configured transitions

- **WHEN** the summary is composed for a stage that configures no transition and a later stage exists in workflow order
- **THEN** the summary names the entering stage and that next stage

#### Scenario: Omit the target when none applies

- **WHEN** the summary is composed for a stage with no applicable destination — no recorded transition, no configured transition, and no later stage in workflow order
- **THEN** the summary names only the entering stage

#### Scenario: Visible in ordinary native chat

- **WHEN** a task conversation containing a delivered stage instruction is opened in ordinary native DSH chat
- **THEN** the context-injection row is visible there as well
- **AND** the presentation is the same as in the drawer

#### Scenario: Deliver at most once per identity

- **WHEN** a delivery is repeated with an identity already recorded or still pending in the conversation
- **THEN** no second stage-instruction message is delivered
- **AND** the conversation keeps the first message

#### Scenario: Report a failed delivery

- **WHEN** a stage-instruction delivery fails
- **THEN** the failure is reported
- **AND** the stage entry remains unresolved
- **AND** no automatic retry occurs

#### Scenario: Deliver a scripted result with the destination instruction

- **WHEN** a saved scripted result selects an agent destination while Auto mode is disabled
- **THEN** the destination conversation receives its own entry instruction and one identified handoff block in the same native context message
- **AND** the block contains the named exit and redacted message without pretending an agent declared a transition
- **AND** Auto mode remains disabled
- **AND** no user message, queued user work, or second model turn is created for the handoff

#### Scenario: Reconcile an interrupted scripted admission

- **WHEN** the host restarts with a durable scripted handoff whose native admission was interrupted and has no recorded delivery failure
- **THEN** recovery checks the same delivery identity against recorded and pending native context
- **AND** it resumes only the unfinished admission when no prior admission exists
- **AND** it does not run the source script again

#### Scenario: Keep an actual scripted delivery failure manual after restart

- **WHEN** a scripted handoff has a recorded delivery failure and the host restarts
- **THEN** the failure and unresolved destination entry remain visible
- **AND** no automatic delivery retry is performed
- **AND** a user-requested retry retains the same delivery identity

#### Scenario: Do not duplicate a recovered scripted handoff

- **WHEN** host recovery retries delivery of a scripted handoff whose native context identity is already recorded or pending
- **THEN** no second context message or handoff block is delivered
- **AND** the source script is not executed again to recover that delivery

#### Scenario: Reject combined context when admission awaits outlive the entry

- **WHEN** native instruction admission awaits conversation or log reads and the task leaves and reenters the same stage before final admission
- **THEN** the replaced destination entry identity causes the old instruction and handoff request to be rejected
- **AND** neither the stale prompt nor its context is enqueued even when the stage identifier matches and no duplicate delivery exists

### Requirement: Board default model applies to every new conversation

The system SHALL start every new conversation created for a task on the default model of that
task's board, as defined by Board default model in `kanban-board`. This SHALL cover the first
conversation created by the execution preparation, a later conversation added to a task that
already has one, the conversation created by the automatic first-execution preparation on task
creation, and a conversation created through an agent tool. A board that names no default model
SHALL leave those conversations starting on the deployment default. Applying a board's default
model SHALL select the model for that conversation only: the plugin SHALL NOT write the
installation's default model, and it SHALL NOT use an entry point that persists a default beyond
the conversation. A model or reasoning effort chosen inside a conversation SHALL apply to that
conversation and SHALL NOT be written back to the board's workflow. A schedule occurrence SHALL
NOT inherit a board's default model: a schedule targets a project rather than a board and carries
its own optional selection, and an occurrence without one keeps the deployment default.

#### Scenario: Start the first conversation on the board's model

- **WHEN** the execution preparation creates the first conversation of a task whose board names an available default model
- **THEN** that conversation runs on the board's model and reasoning effort
- **AND** the installation's default model is unchanged

#### Scenario: Start a later conversation on the board's model

- **WHEN** a task that already has a conversation is given another one and its board names a default model
- **THEN** the new conversation runs on the board's model
- **AND** the conversation created earlier keeps its own selection

#### Scenario: Use the board model without presenting a selector

- **WHEN** the automatic first execution on task creation creates the first conversation of a task whose board names a default model
- **THEN** no native model selector is presented
- **AND** the created conversation runs on the board's model

#### Scenario: Apply the board model to a tool-created conversation

- **WHEN** an agent tool creates a conversation for a task whose board names a default model
- **THEN** the created conversation runs on the board's model

#### Scenario: Keep an in-conversation change out of the board

- **WHEN** the user changes the model or reasoning effort inside a conversation of a board that names a default model
- **THEN** that conversation uses the chosen selection
- **AND** the board's workflow still names its own default model
- **AND** a conversation created afterwards uses the board's default model again

#### Scenario: Leave the installation default untouched

- **WHEN** a conversation is started on a board's default model
- **THEN** the model the installation offers by default is unchanged
- **AND** a conversation created outside that board still uses it

#### Scenario: Do not inherit a board model into a schedule occurrence

- **WHEN** a schedule without its own model selection runs while its project also hosts a board that names a default model
- **THEN** the occurrence runs on the deployment default
- **AND** the board's default model is not applied to it

### Requirement: Notice when the board default model cannot be applied

When a new conversation of a board is created and the board's default model cannot be applied —
because the host no longer offers that model or the running host cannot accept a per-conversation
selection — the conversation SHALL still be created and SHALL run on the deployment default. The
affected conversation SHALL present a notice that names the model the board asked for and the
model in use. The notice SHALL be dismissible for that conversation, and the dismissal SHALL NOT
be persisted: it SHALL last only while that conversation remains open in the current session, and
the notice SHALL appear again while the condition holds. The notice SHALL NOT block the
conversation, SHALL NOT prevent an instruction from being sent, and SHALL NOT be presented for a
conversation whose board names no default model or whose default model was applied.

#### Scenario: Fall back and announce it

- **WHEN** a conversation is created for a task whose board names a model the host does not offer
- **THEN** the conversation is created and runs on the deployment default
- **AND** that conversation presents a notice naming the requested model and the model in use

#### Scenario: Dismiss the notice for the current session

- **WHEN** the user dismisses the notice
- **THEN** the notice is no longer shown on that conversation
- **AND** the dismissal is not recorded on the task, the board, or the conversation

#### Scenario: Announce again after reopening

- **WHEN** the conversation is closed and reopened, or its task drawer is closed and reopened, while the requested model is still unavailable
- **THEN** the notice is presented again on that conversation

#### Scenario: Do not announce a model that applied

- **WHEN** a conversation is created for a task whose board names a model the host offers
- **THEN** no notice is presented
- **AND** the conversation runs on the board's model

#### Scenario: Do not announce when the board names no model

- **WHEN** a conversation is created for a task whose board configures no default model
- **THEN** no notice is presented
- **AND** the conversation runs on the deployment default

#### Scenario: Keep the conversation usable during a fallback

- **WHEN** the notice is presented on a conversation created by the automatic first-execution preparation
- **THEN** the stage instruction is still armed and can be sent
- **AND** the preparation is not reported as failed

### Requirement: Manual destination handoff before explicit conversation execution

When a scripted result enters a manual destination and preserves a handoff for that exact entry, the host SHALL inject it as identified plugin-sourced native context before the input of the next explicit native conversation execution in that entry. This SHALL cover an explicit user prompt or a turn initiated by the user's normal native preset action when that action actually executes. Merely opening a preset or conversation SHALL NOT force a turn. The handoff SHALL contain its named exit, redacted message, and source provenance and SHALL use native inline context presentation with an inline fallback. It SHALL NOT become user input, pending user work, a system prompt, or composer text, start a second turn, or derive a conversation title. First-turn task context SHALL NOT be repeated; when it also applies, that context SHALL precede the handoff and explicit input.

The handoff SHALL NOT create or select a conversation itself. Explicit conversation creation through the normal preset or plus action SHALL keep native creation and model rules unchanged; the handoff SHALL wait for that conversation's eligible execution. Native execution and permission gates SHALL run before consuming it. Rejected or canceled admission SHALL retain it unless durable native state proves the same identified context was admitted. Injection SHALL be admitted at most once for the destination entry and handoff delivery identity, including across concurrent conversations and restart. A later entry into the same stage SHALL NOT receive an unrelated old entry's handoff.

After every awaited resume, execution-context, or durable-history read, actual native admission SHALL still require the current destination entry identity and authorized handoff delivery identity. The final identity check and context enqueue SHALL be serialized with entry replacement. Neither a matching stage identifier nor message deduplication SHALL authorize injection into a replaced entry.

#### Scenario: Inject before an explicit user message in the manual destination

- **WHEN** a task remains in its manual destination entry with a pending scripted handoff and the user sends a native conversation message
- **THEN** that same execution receives the identified handoff before the user input
- **AND** the composer text and attachments are unchanged
- **AND** no additional turn is started for the handoff

#### Scenario: Wait for normal explicit conversation creation

- **WHEN** the manual destination has no native conversation and a pending handoff
- **THEN** the handoff alone creates no conversation or turn
- **AND** the user can create a conversation through the normal native preset action
- **AND** the handoff is injected only when an eligible explicit execution in that entry is admitted

#### Scenario: Preserve a handoff when execution is not admitted

- **WHEN** native execution or permission gates reject or cancel execution before handoff context is admitted
- **THEN** the handoff remains pending for the same destination entry
- **AND** no model turn or task-history handoff acceptance is fabricated

#### Scenario: Do not inject the manual handoff twice

- **WHEN** concurrent attempts or restart encounter the same already-admitted entry and handoff delivery identity
- **THEN** at most one identified handoff context is admitted
- **AND** later conversation executions in that entry do not repeat it

#### Scenario: Keep a manual handoff out of an unrelated later visit

- **WHEN** a task leaves a manual entry and later returns to the same stage with a different entry identity
- **THEN** the old entry's pending or consumed handoff is not injected into the new entry

#### Scenario: Reject a manual handoff replaced during admission

- **WHEN** manual pre-step handoff admission awaits native reads and the task moves away and returns to the same stage before final enqueue
- **THEN** the replaced entry identity invalidates the old handoff request
- **AND** no stale context is injected even if the stage identifier matches and the old delivery does not appear in the log

### Requirement: Board default agent preset applies to every new conversation

The system SHALL start every new conversation created for a task on the default agent preset of that
task's board, as defined by Board default agent preset in `kanban-board`. A conversation created for a
stage that names an agent SHALL start on that agent's preset and model instead. This SHALL cover the first
conversation created by the execution preparation, a later conversation added to a task that already
has one, the conversation created by the automatic first-execution preparation on task creation, a
conversation created through an agent tool, and a conversation created by a cross-card message
delivery that needs one. A board that names no default agent preset SHALL leave those conversations
on the host default preset. Applying a board's default preset SHALL select the preset for that
conversation only, before its first turn, and SHALL NOT change the installation's default preset. A
conversation started from a preset card SHALL receive the card's preset instead of the board's
default, applied after the conversation is created. A board default preset the host cannot apply
SHALL leave that conversation on the host default preset and SHALL NOT block its creation. A preset
chosen inside a conversation SHALL apply to that conversation and SHALL NOT be written back to the
board. A schedule occurrence SHALL NOT inherit a board's default agent preset, because a schedule
targets a project rather than a board. A conversation that already exists SHALL keep its preset.

#### Scenario: Start an agent conversation on its agent's preset

- **WHEN** a conversation is created for a stage that names an agent with a preset and a model
- **THEN** that conversation runs that agent's preset and model
- **AND** the installation's default preset is unchanged
- **AND** a conversation created afterwards for a stage that names no agent uses the board's default preset again

#### Scenario: Start the first conversation on the board's preset

- **WHEN** the execution preparation creates the first conversation of a task whose board names an available default agent preset
- **THEN** that conversation runs that preset
- **AND** the installation's default preset is unchanged

#### Scenario: Start a later conversation on the board's preset

- **WHEN** a task that already has a conversation is given another one and its board names a default agent preset
- **THEN** the new conversation runs the board's preset
- **AND** the conversation created earlier keeps its own preset

#### Scenario: Use the board preset for automatic creation

- **WHEN** the automatic first execution on task creation creates the first conversation of a task whose board names a default agent preset
- **THEN** the created conversation runs the board's preset
- **AND** no preset selector is presented

#### Scenario: Apply the board preset to a tool-created conversation

- **WHEN** an agent tool creates a conversation for a task whose board names a default agent preset
- **THEN** the created conversation runs the board's preset

#### Scenario: Apply the board preset to a cross-card conversation

- **WHEN** a cross-card message delivery creates the target task's first conversation and its board names a default agent preset
- **THEN** the created conversation runs the board's preset
- **AND** the message is delivered to it

#### Scenario: Let an explicit card choice override the board preset

- **WHEN** the user starts a conversation from a preset card whose preset differs from the board's default
- **THEN** the conversation runs the card's preset

#### Scenario: Keep an in-conversation preset change out of the board

- **WHEN** the user changes the preset inside a conversation of a board that names a default agent preset
- **THEN** that conversation uses the chosen preset
- **AND** the board's workflow still names its own default agent preset
- **AND** a conversation created afterwards uses the board's default preset again

#### Scenario: Leave the installation default untouched

- **WHEN** a conversation is started on a board's default agent preset
- **THEN** the preset the installation uses by default is unchanged
- **AND** a conversation created outside that board still uses it

#### Scenario: Do not inherit a board preset into a schedule occurrence

- **WHEN** a schedule runs while its project also hosts a board that names a default agent preset
- **THEN** the occurrence uses the host default preset
- **AND** the board's default preset is not applied to it

### Requirement: Notice when the board default agent preset cannot be applied

When a new conversation of a board is created and the board's default agent preset cannot be applied
— because the host no longer offers that preset, the preset cannot compose a session, or the running
host cannot select a preset for one conversation — the conversation SHALL still be created and SHALL
run on the host default preset. The affected conversation SHALL present a notice that names the
preset the board asked for and states that the conversation started on the host default preset. The
notice SHALL be dismissible for that conversation, and the dismissal SHALL NOT be persisted: it SHALL
last only while that conversation remains open in the current session, and the notice SHALL appear
again while the condition holds. The notice SHALL NOT block the conversation, SHALL NOT prevent an
instruction from being sent, and SHALL NOT be presented for a conversation whose board names no
default agent preset or whose preset was applied.

When a card's explicit preset selection fails after the conversation was created, the drawer SHALL
report the failure in the conversation area as before, and the conversation SHALL remain on the
board's default agent preset when the board names one, otherwise on the host default preset.

#### Scenario: Fall back and announce it

- **WHEN** a conversation is created for a task whose board names a preset the host does not offer
- **THEN** the conversation is created and runs on the host default preset
- **AND** that conversation presents a notice naming the requested preset and the preset in use

#### Scenario: Dismiss the notice for the current session

- **WHEN** the user dismisses the notice
- **THEN** the notice is no longer shown on that conversation
- **AND** the dismissal is not recorded on the task, the board, or the conversation

#### Scenario: Announce again after reopening

- **WHEN** the conversation is closed and reopened, or its task drawer is closed and reopened, while the requested preset is still unavailable
- **THEN** the notice is presented again on that conversation

#### Scenario: Do not announce an applied preset

- **WHEN** a conversation is created for a task whose board names a preset the host offers
- **THEN** no notice is presented
- **AND** the conversation runs on the board's preset

#### Scenario: Do not announce without a board default

- **WHEN** a conversation is created for a task whose board names no default agent preset
- **THEN** no preset notice is presented
- **AND** the conversation runs on the host default preset

#### Scenario: Keep the board preset after a failed card selection

- **WHEN** the explicit card selection fails after the conversation was created and the board names a default agent preset
- **THEN** the drawer reports the failure in the conversation area
- **AND** the conversation remains on the board's default preset

### Requirement: Drawer-local navigation for owned targets

While a task drawer is open, the client SHALL keep the Kanban panel selected when a native navigation targets a Session that the open task's lineage owns: one of its open top-level conversations or one of their direct or nested subagent descendants. The client SHALL observe the navigation after the host has selected the target, SHALL resolve the target against that lineage, SHALL apply the corresponding drawer outcome — select that conversation tab or open the transient peek — and SHALL re-select the Kanban panel in the same update that observed the navigation, so that the Kanban panel and the task drawer are never unmounted by it. The plugin SHALL NOT restore, clear, or otherwise change the host's main Session selection, and it SHALL NOT act when no task drawer is open.

A navigation whose target does not belong to the open task's lineage SHALL keep the host's native navigation unchanged, and the client SHALL NOT re-select the Kanban panel for it. Classification SHALL fail closed: a Session the client cannot resolve, a Session outside the lineage, a closed task conversation, and a lineage cycle SHALL all keep the native navigation. An owned navigation SHALL NOT move, close, archive, or adopt the target Session, and SHALL NOT change the task's stored conversation list, closed-conversation list, or lineage ownership.

#### Scenario: Keep the board for an owned subagent
- **WHEN** the user selects an owned subagent descendant in the drawer window's native lineage or subagent catalog
- **THEN** the Kanban panel is selected again and the task drawer remains mounted
- **AND** the descendant is presented inside the drawer instead of the main panel

#### Scenario: Keep the drawer for an owned conversation
- **WHEN** the user selects an open conversation of the task while its drawer is open, including an ancestor from the window's breadcrumb
- **THEN** that conversation becomes the active drawer tab
- **AND** the Kanban panel and the drawer remain mounted

#### Scenario: Leave a foreign target to the host
- **WHEN** the navigated Session is a conversation of another task, an ordinary DSH chat, or any Session outside the open task's lineage
- **THEN** the host's native navigation applies exactly as before
- **AND** the client does not re-select the Kanban panel

#### Scenario: Fail closed on an unresolvable target
- **WHEN** the navigated Session cannot be resolved, or its lineage cannot be walked without a cycle
- **THEN** the client does not re-select the Kanban panel
- **AND** the host's native navigation applies

#### Scenario: Keep the host selection
- **WHEN** the client re-selects the Kanban panel after an owned navigation
- **THEN** the host's main Session selection stays on the Session the navigation selected
- **AND** the plugin does not select a different Session in the main panel

#### Scenario: Do nothing without an open drawer
- **WHEN** the Kanban panel is active without an open task drawer and a native navigation happens
- **THEN** the client performs no re-selection and changes no drawer state

### Requirement: Transient subagent peek inside the task drawer

The drawer SHALL present a native navigation to an owned subagent descendant as a transient peek. The descendant's native conversation window SHALL replace the body of the active conversation, the conversation tab strip SHALL keep showing only the task's top-level conversations, and the active tab SHALL remain the task conversation from which the peek was opened. The peeked descendant SHALL be rendered through the same native window occurrence and the same conversation-surface gates as a task conversation.

A navigation to another owned descendant SHALL replace the peek, whether it comes from the window's lineage, its subagent catalog, or a nested child. A navigation to an owned top-level conversation, including the breadcrumb ancestor, SHALL end the peek and select that tab. The peek SHALL also end when the drawer closes, when another task is opened, when a top-level conversation tab is selected, when the drawer's section changes away from Conversations, and when the peeked Session is no longer available.

The peek SHALL NOT be persisted: it SHALL NOT change the task's session IDs, its closed-conversation list, its tabs, or its lineage ownership, and a reload or a reopened drawer SHALL start on a task conversation. The drawer SHALL retain the peeked Session only while the peek is shown and SHALL release it when the peek ends. The host's native composer behavior SHALL apply to the peeked descendant, including its read-only presentation for a one-shot child, and the peek SHALL NOT be acknowledged as a task conversation for task attention.

#### Scenario: Peek an owned subagent
- **WHEN** the user selects an owned subagent descendant in the drawer window's native lineage or subagent catalog
- **THEN** the drawer renders that descendant's native conversation window in place of the active conversation body
- **AND** the conversation tab strip still lists only the task's top-level conversations

#### Scenario: Return with the breadcrumb
- **WHEN** the user selects the task conversation in the peeked descendant's native breadcrumb
- **THEN** the peek ends and that conversation is the active drawer tab
- **AND** the board and the drawer remain mounted

#### Scenario: Move between descendants
- **WHEN** the user selects another owned descendant, or a nested descendant of the peeked one
- **THEN** the drawer replaces the peek with that descendant
- **AND** the active conversation tab is unchanged

#### Scenario: Peek a descendant outside the task
- **WHEN** the navigated descendant is not owned by the open task's lineage
- **THEN** the drawer does not peek it
- **AND** the host's native navigation applies

#### Scenario: Release the peek when it ends
- **WHEN** the peek ends because the drawer closed, another task was opened, a task conversation was selected, or the section changed
- **THEN** the drawer releases the descendant's retained Session
- **AND** the task's stored conversations are unchanged

#### Scenario: Do not persist the peek
- **WHEN** a task drawer with an open peek is reloaded or reopened
- **THEN** the drawer starts on a task conversation
- **AND** no descendant was added to the task's session IDs, closed-conversation list, or tabs

### Requirement: Fork claimed from the task drawer

When a native navigation caused by branching a task conversation leaves the Kanban panel for a Session the client cannot classify directly, the client SHALL refresh the session list once and re-resolve the target. When the refreshed catalog records the branch's parent as one of the open task's conversations, the client SHALL re-select the Kanban panel, SHALL ask the host to attach the fork with the adoption behavior defined by Fork adoption into the task conversation, and SHALL select the resulting conversation tab when the host reports the outcome; while that claim is pending the drawer SHALL present the task unchanged so the tab becomes active when the host reports it.

A host need not record the branch's parent, so the client SHALL also ask the host to prove the branch against the conversation the drawer was showing: the host SHALL accept it only when the branch records that conversation as its parent or inherits the start of that conversation's log, and SHALL attach it as the task's conversation in the same request. Only a proven branch SHALL re-select the Kanban panel and become the active conversation tab. A Session the host does not prove — a new chat, a branch of another conversation, a branch of a subagent descendant — SHALL attach nothing and SHALL keep the host's native navigation.

When an attach the drawer awaited fails, the client SHALL leave the task's conversations unchanged, SHALL report the failure in the drawer, and SHALL offer an action that opens the fork in the main chat. A fork created without a navigation — including the window header's session action — SHALL be adopted as defined by Fork adoption into the task conversation when the host records its lineage, and SHALL NOT become the active conversation. A fork of a Session that no task retains and a fork of another task's conversation SHALL keep the host's native navigation and SHALL NOT be attached by the claim.

#### Scenario: Claim a branch of a task conversation
- **WHEN** the user branches an open conversation of the task whose drawer is open
- **THEN** the Kanban panel is selected again and the drawer stays mounted
- **AND** the host attaches the fork to the task
- **AND** the new conversation becomes the active drawer tab

#### Scenario: Prove a branch the catalog does not describe
- **WHEN** the refreshed catalog lists the branch without its parent
- **THEN** the client asks the host to prove the branch against the open conversation
- **AND** a branch that inherits that conversation's log is attached and becomes the active tab

#### Scenario: Keep the native navigation for a Session that inherits nothing
- **WHEN** the navigated Session is a new conversation rather than a branch of the open one
- **THEN** the host attaches nothing
- **AND** the Kanban panel is not selected again and the host's native navigation applies

#### Scenario: Report a failed claim
- **WHEN** the host cannot attach a branch the drawer claimed from its catalog lineage
- **THEN** the task's conversation tabs are unchanged
- **AND** the drawer reports the failure and offers to open the fork in the main chat

#### Scenario: Leave a fork created without navigation inactive
- **WHEN** a fork of a task conversation is created from the window's session action without changing the main Session selection
- **THEN** the fork is adopted as a new conversation tab when the host records its lineage
- **AND** the active conversation does not change

#### Scenario: Leave a fork of a subagent to the host
- **WHEN** the user branches a descendant while the drawer peeks it
- **THEN** the client does not claim or attach the fork
- **AND** the host's native navigation applies

#### Scenario: Claim the same fork once
- **WHEN** a claim is repeated for a fork the task already retains
- **THEN** the task's conversation tabs are unchanged
- **AND** no second conversation is created

### Requirement: Agent conversations of a task

A task SHALL record, for a conversation created for a stage that names an agent, the agent that conversation belongs to. A conversation with no such record is the main conversation. The main conversation SHALL be the first open conversation that carries no agent record; when no such conversation is open, one SHALL be created for the board's main agent when a stage that names no agent, a cross-card message that resolves to the main conversation, or the person needs it. The task SHALL NOT record a separate primary-conversation pointer beside its conversation list, so the main conversation is always derived from the conversations the task actually owns. An agent conversation that the workflow stops declaring SHALL become an ordinary conversation of the task, keeping its history and its native identity, instead of impersonating the removed agent.

An agent conversation SHALL be an ordinary conversation of the task: it appears as a tab in the Conversations section, it carries the native session title the host sets to the agent's name at creation, it can be renamed like any tab, it is closed and reopened through the existing conversation actions, and closing it SHALL NOT remove its agent record. The section SHALL NOT present a separate agent list, an agent picker, or a badge that replaces the native conversation presentation.

#### Scenario: Derive the main conversation from the records

- **WHEN** a task owns one conversation for an agent and one conversation with no agent record
- **THEN** the conversation with no agent record is the main conversation
- **AND** the agent conversation is not treated as the main one

#### Scenario: Create the main conversation when only an agent conversation exists

- **WHEN** a stage that names no agent needs the main conversation and the task owns only agent conversations
- **THEN** the main conversation is created for the board's main agent
- **AND** the agent conversation is left unchanged

#### Scenario: Title the agent conversation with the agent name

- **WHEN** an agent conversation is created
- **THEN** its native session title is the agent's name
- **AND** the tab presents that title

#### Scenario: Close and reopen an agent conversation

- **WHEN** the person closes an agent conversation and later the task needs it again
- **THEN** the same conversation is reopened with its history
- **AND** its agent record is unchanged

#### Scenario: Present no separate agent surface

- **WHEN** the Conversations section presents a task that owns agent conversations
- **THEN** they are presented as ordinary conversation tabs
- **AND** no agent picker or separate agent list is presented


### Requirement: Stable conversation tab selection in the task drawer

The drawer SHALL select an open conversation on the first mouse or keyboard activation. While the selected conversation remains open, a task refresh, activity update, stage change, or arrival of another conversation, including a stage agent's conversation, SHALL NOT change the selected tab, replace its displayed native conversation or draft, or move focus on its own. Switching tabs SHALL NOT interrupt execution in the conversation the user left. A delayed navigation or conversation action SHALL NOT override a more recent explicit selection in the drawer or retarget a drawer opened after that action began. Intentional navigation, including navigation owned by the drawer, SHALL remain available. If the selected conversation closes or no valid selection exists, the drawer SHALL retain its existing fallback and explicit-selection-required behavior.

#### Scenario: First switch away from the running stage conversation

- **GIVEN** a task has two open conversations and the drawer is reopened on the second tab, which is the stage agent's conversation and is streaming
- **WHEN** the person selects the first tab once
- **THEN** the first tab and its native conversation remain selected across subsequent status updates without a second selection
- **AND** the second conversation continues its turn

#### Scenario: Preserve the selection during a stage change

- **GIVEN** the person selected an open conversation by mouse or keyboard and has an unsent draft in that conversation
- **WHEN** the task changes stage and a different stage agent's tab is already open or arrives later
- **THEN** the drawer keeps the selected tab, its native conversation, and its draft
- **AND** the update does not move focus
- **AND** the person can select the stage agent's tab explicitly

#### Scenario: Ignore a stale selection outcome

- **WHEN** a delayed navigation or conversation action completes after the person selected a different open conversation
- **THEN** the completion does not change the newer selection or its focus
- **AND** a later intentional navigation can still select its target

#### Scenario: The selected tab is no longer open

- **WHEN** the current tab closes
- **THEN** the drawer selects an available tab or shows the existing empty state if no tab remains open

### Requirement: Agent execution indicator on each open conversation tab

Each open conversation tab SHALL independently show a decorative 9 px open running ring immediately after its title and before existing attention dots while that conversation owns a running agent turn or running native subagent. The ring SHALL be available on selected and inactive tabs, SHALL use the Kanban running accent and a subtle pulse with at least 3:1 contrast against the tab background throughout the pulse, and SHALL remain fully visible and static when animation is unavailable or reduced motion is requested. Jobs, schedules, scripts, queued prompts, pending questions, and task-level activity alone SHALL NOT show a ring on a tab. Each ring SHALL clear when its conversation no longer owns agent execution. Existing attention indicators, read acknowledgment, and the aggregate Conversations section indicator SHALL remain unchanged.

The tab SHALL expose **Agent running** in its accessible status and hover text alongside applicable attention facts. The ring SHALL NOT add a separate focus target or announce each update. At narrow widths and with long titles, the title and indicators SHALL scroll together; keyboard selection SHALL bring the focused tab into view with visible focus. The active underline, close action, closed-conversation menu, and plus action SHALL retain their behavior. The plus action SHALL remain outside the tab scroller.

#### Scenario: Concurrent execution is scoped to the owning tabs

- **GIVEN** the selected conversation has an active turn and an inactive conversation's owned subagent is still running after its parent turn ends
- **WHEN** the drawer shows the open tabs
- **THEN** both tabs show a running ring and expose Agent running in their accessible status and hover text
- **AND** an idle conversation shows no running ring
- **WHEN** the first conversation settles but the second still owns execution
- **THEN** only the second conversation retains its ring

#### Scenario: Background activity does not masquerade as execution

- **WHEN** a conversation has no executing agent but has an unsettled background job, scheduled work, queued prompt, or pending question, or the task has unrelated activity
- **THEN** that conversation's tab shows no running ring
- **AND** existing status indicators, including the aggregate Conversations indicator, keep their current behavior

#### Scenario: A running ring does not replace an attention indicator

- **WHEN** the tab has both running and applicable attention facts
- **THEN** the ring and existing attention dots render independently in that order
- **AND** the accessible and hover status conveys both execution and the applicable attention facts
- **AND** an inactive conversation's unread marker is not cleared by observing updates in the drawer

#### Scenario: Narrow tab strip with reduced motion

- **GIVEN** the drawer has long conversation titles, more tabs than fit, at least one running tab, and a closed-conversation menu
- **WHEN** the person navigates by keyboard with reduced motion enabled
- **THEN** the newly focused tab scrolls into view with visible focus and its title and indicators intact
- **AND** the running ring remains static and fully visible
- **AND** the menu, active close action, and plus action remain available

### Requirement: Authorize a passive conversation read

An authorized agent SHALL be able to call `read_conversation` for one conversation by session ID, including an open or closed conversation. Authorization SHALL use the actual calling session, its verified lineage, and applicable tool permissions. The session ID alone is not a grant for a card caller. Reading SHALL NOT start a turn, deliver a message, resume the target agent, or require a transcript export.

#### Scenario: Read a task conversation from authorized roles

- **WHEN** a Manager in an authorized card conversation or a Workflow Architect in a standalone DSH chat discovers the executor session with `get_card` and reads it by ID
- **THEN** the tool returns the permitted page without changing execution or messaging the target
- **AND** a closed conversation can be read under the same authorization without reopening it

#### Scenario: Deny an unverified caller

- **WHEN** a caller supplies a known session ID but lacks the required permission, or its lineage cannot be verified
- **THEN** the call fails closed without fetching or returning the transcript or exposing private target metadata
- **AND** a continuation cursor does not bypass this check

### Requirement: Bind a card caller to its Hub

A caller that is a card conversation, or a verified delegated descendant of one, SHALL read only card conversations of the Hub that owns its card. A standalone target, a card conversation of another Hub, and an unknown target SHALL be refused identically before any history is read.

#### Scenario: Read a card conversation of the same Hub

- **WHEN** a card conversation or its verified delegated descendant reads another card conversation of the same Hub
- **THEN** the tool returns the permitted page

#### Scenario: Refuse another Hub and a standalone target

- **GIVEN** a card conversation of Hub A, a card conversation of Hub B, and a standalone conversation
- **WHEN** the Hub A caller reads the Hub B conversation, then the standalone conversation
- **THEN** both calls are refused with the same refusal as an unknown session ID
- **AND** no target history is read for either call

### Requirement: Let a standalone caller read conversations across Hubs

A caller whose verified lineage ends in a conversation not owned by a card SHALL be able to read any card conversation of any Hub and any other root standalone conversation. The read SHALL NOT require the caller's workspace to be associated with a Hub. A caller whose lineage cannot be verified SHALL be refused.

#### Scenario: Read cards of several Hubs from one standalone chat

- **GIVEN** a standalone chat whose workspace is recorded by projects of two Hubs, and another standalone chat whose workspace is recorded by no Hub
- **WHEN** each chat reads a card conversation of the first Hub and a card conversation of the second Hub
- **THEN** every call returns the permitted page

#### Scenario: Read another standalone conversation

- **WHEN** a standalone chat reads the session ID of another root standalone conversation
- **THEN** the tool returns its visible messages with the same filtering, paging, and sender attribution as a card conversation

#### Scenario: Refuse targets that are not user-facing conversations

- **WHEN** a standalone chat reads a delegated subagent of a card, a delegated subagent of a standalone chat, or a session whose header cannot be read
- **THEN** the call is refused with the same refusal as an unknown session ID
- **AND** no target history is read

#### Scenario: Leave other standalone grants unchanged

- **GIVEN** a standalone chat whose workspace is recorded by projects of two Hubs
- **WHEN** it sends a task message or loads Hub skills
- **THEN** each of those continues to require exactly one verified Hub and is refused as before

### Requirement: Describe the read conversation without exposing locations

The read result SHALL identify its target by kind. A card target SHALL report its task, agent, open state, and stage with `kind: "card"`. A standalone target SHALL report `kind: "standalone"` and SHALL NOT include a workspace path, Hub, project, or title.

#### Scenario: Identify the kind of conversation

- **WHEN** a caller reads a card conversation and then a standalone conversation
- **THEN** the first result carries the card identity with `kind: "card"`
- **AND** the second result carries only `kind: "standalone"` beside its messages

### Requirement: Revalidate and refuse uniformly

Authorization SHALL be evaluated before the history read and again before the result is returned. An unknown target and an unauthorized target SHALL receive the same refusal, which SHALL NOT expose target metadata. A result whose authorization changed kind or Hub during the read SHALL be refused.

#### Scenario: Lose authorization while the history is read

- **GIVEN** a card caller authorized for a target before the history read starts
- **WHEN** that authorization is lost before the read completes
- **THEN** the call is refused and returns no messages

#### Scenario: Unknown and unauthorized targets look alike

- **WHEN** a card caller reads an unknown session ID and then a card conversation of another Hub
- **THEN** both calls fail with the same code and text

### Requirement: Page backward over visible conversation messages

The tool SHALL accept a caller-selected positive count within its documented bounds and an optional exclusive backward cursor. It SHALL count visible messages after filtering and return the most recent eligible messages oldest first within each page. The cursor SHALL preserve the order and extent of the original read across newer appends; a cursor for a different session or an invalidated log SHALL be refused.

#### Scenario: Read two small pages while messages arrive

- **GIVEN** a conversation has visible messages interleaved with nonvisible events
- **WHEN** the caller requests a tail page of two visible messages and then an older page of two after more messages are appended
- **THEN** each page contains two visible messages in chronological order when enough exist
- **AND** the older page continues exactly before the first page with no gap or duplicate
- **AND** a new tail read can include the newer messages

#### Scenario: Preserve the boundary at the output limit

- **WHEN** a visible message cannot fit in a bounded tool response
- **THEN** the tool explicitly describes the continuation needed to recover its text without skipping that message or miscounting it as multiple messages

### Requirement: Preserve visible authored content and sender identity

The read SHALL include human questions and answers, displayed decision questions and submitted responses, visible assistant text, and messages received from agents. It SHALL attribute messages to the human, the conversation's assistant, or the actual sending agent, distinguishing card and standalone senders. It SHALL exclude nonvisible assistant parts, tool calls, arguments, or results, private reasoning, system instructions, and automatic context injections.

#### Scenario: Retain visible text from a mixed assistant message

- **WHEN** a durable assistant message contains visible text, private reasoning, and a tool call
- **THEN** the returned message contains the visible text alone
- **AND** a wholly nonvisible assistant event does not count toward the page

#### Scenario: Read a submitted decision and relayed agent messages

- **WHEN** a transcript contains human input, a structured question and its submitted response, a message from another card's specialist, and a message from a standalone agent
- **THEN** the question and submitted answer are readable without raw tool arguments or results
- **AND** each received message identifies its actual sending session and includes card or specialist identity when it belongs to a card
- **AND** the received messages are not attributed to the human, and automated notices and unsubmitted drafts do not appear

### Requirement: Reading a conversation has a bounded cost per page
`read_conversation` SHALL return each page in time that does not grow quadratically with the log length: a log of 23,556 events SHALL be projected in under 100 ms of plugin work. Pages of one read that share the same observation cut SHALL reuse one projection while the log has not changed, and a log that changed SHALL be projected again. Page content, order, cursors, record identities, truncation, continuations, and refusals SHALL be unchanged.

#### Scenario: Paging through one conversation
- **WHEN** a caller reads the newest page and then successive older pages with the returned cursors while the log does not change
- **THEN** the log is projected once for those pages
- **AND** every page equals the page the previous implementation returned

#### Scenario: The log changes between pages
- **WHEN** an event is appended to the conversation between two pages
- **THEN** a continuation page still reads the log at its cursor cut, and a read without a cursor includes the appended event

#### Scenario: Unauthorized read
- **WHEN** the target is not authorized
- **THEN** it is refused before any history is read and nothing is cached for it

### Requirement: Repeated reads by one caller are capped and counted
The Host SHALL count `read_conversation` calls per caller conversation and per target conversation, and SHALL refuse with an explicit, non-sensitive error when one caller conversation makes more than 60 page reads in 60 seconds. A refusal SHALL NOT start a history read. The counters SHALL be available to the diagnostic read and SHALL keep a bounded memory footprint. The cap SHALL be enforced even when measurement is disabled; only the counters are gated by that setting.

#### Scenario: Runaway paging
- **WHEN** one conversation makes a 61st page read within 60 seconds
- **THEN** the call is refused with guidance and no history is read

#### Scenario: Normal use
- **WHEN** a conversation reads a few pages of one or several targets
- **THEN** every read is served

#### Scenario: Diagnosis
- **WHEN** the diagnostic read is requested
- **THEN** it reports the number of reads per caller and per target for the recent window

### Requirement: Whole-record recovery is exempt from the page cap and separately bounded
Reads that recover one record with `record_seq` SHALL NOT count against the 60 page-read allowance; they SHALL be bounded by a separate cap of 2,000 recovery reads per caller per 60 seconds and refused with an explicit guidance error before any history read when exceeded. They remain authorized, are counted for the diagnostic, and SHALL complete even after the page-read allowance is exhausted so a long record can always be recovered whole.

#### Scenario: Whole-record recovery under the cap
- **WHEN** a caller whose recent page reads already reached the allowance reads one long record fragment by fragment with `record_seq` within 60 seconds
- **THEN** every fragment read is served without `READ_RATE_LIMITED`
- **AND** the concatenated fragments remain the complete record
- **AND** the recovery reads neither refuse nor extend the page-read allowance

#### Scenario: Runaway record recovery
- **WHEN** one caller makes a 2,001st record-recovery read within 60 seconds
- **THEN** the call is refused with guidance and no history is read

### Requirement: Agent guidance reads the newest page and does not page the whole history
The preset guidance and the user documentation for `read_conversation` SHALL direct agents to read the newest page, to use a larger `limit` instead of repeated paging when they need recent context, to page backward only to locate one specific record, and never to loop over the full history.

#### Scenario: Guidance present
- **WHEN** the shipped presets and the agent-tools documentation are read
- **THEN** each states that rule

### Requirement: Summarize a conversation without reading its messages

`get_conversation_digest` SHALL report counts and metadata of one conversation by session ID, without starting a turn, delivering a message, resuming the target agent, or exporting a transcript. It SHALL be declared for every role that is declared `read_conversation`, and for no other role. It SHALL use the same authorization as `read_conversation`: the actual calling session, its verified lineage, the Hub binding of a card caller, the cross-Hub reach of a standalone caller, and the same uniform refusal, checked before any history is read and checked again after the awaited read. A delegated subagent of a card and a subagent chat SHALL be refused exactly as for `read_conversation`. A digest call SHALL count toward the same per-caller and per-target allowance as a page read.

The result SHALL carry only counts and metadata: the window it covers; the turns in it with start, end, duration, and outcome (completed, aborted, or error); the models selected; the human messages with their time and a bounded leading excerpt that a visible read would also show; the calls made by each tool name, including calls dispatched from inside another tool; the routes declared with their destination and reason; the counts of compactions, delegated-agent catalogs, and task messages sent; and, for up to eight literal substrings the caller names, how many commands contained each. An interrupted turn SHALL be reported as aborted, while blocked, max-tokens, and forked turns SHALL be reported as error. A human message that is queued in an inbox splice and later withdrawn SHALL NOT be counted. Each shell tool call (bash, pwsh, or shell) SHALL count once for a substring match, matched against its raw command or cmd field; the run_code wrapper program text SHALL NOT be counted. It SHALL NOT carry any tool result, any command text, or any message that a visible read would not show. The result SHALL also carry the counts of completed, aborted, error, and unknown-outcome turns and the total duration in milliseconds of every turn in the window; these aggregates SHALL NOT be subject to clipping. The rendered result SHALL stay within the transcript response budget, SHALL keep the newest human messages and routes when clipping by shortening excerpts and dropping old turns first, and SHALL state each omission with the count omitted.

#### Scenario: Summarize a long card conversation

- **WHEN** an authorized caller asks for the digest of a card conversation over a time window
- **THEN** the result lists the turns with outcomes, the models, the human messages, the calls by tool name, and the declared routes within that window
- **AND** the conversation is not woken, messaged, or changed

#### Scenario: Count nested calls

- **WHEN** a conversation ran a code-execution tool whose program called other tools
- **THEN** the digest counts each nested call under its own tool name
- **AND** it does not count the code-execution call a second time as those tools

#### Scenario: Count commands without returning them

- **WHEN** the caller names two literal substrings and some shell commands in the window contain them, including a command run through a code-execution tool and a substring with a quote or a newline
- **THEN** the result gives each substring's count once per shell call
- **AND** a shell call executed through a code-execution tool is counted once and a run_code wrapper program with no shell call contributes no match
- **AND** no command text and no tool result appears in the result

#### Scenario: Ignore a withdrawn queued message

- **WHEN** a human message appears only in an inbox splice and is later withdrawn
- **THEN** the human messages carry no entry for it and the total is zero

#### Scenario: Normalize turn outcomes

- **WHEN** turns end as interrupted, blocked, max-tokens, or forked
- **THEN** interrupted is reported as aborted and the others as error

#### Scenario: Keep the human messages and routes when clipping

- **WHEN** a long card makes the digest exceed the response budget
- **THEN** the newest human messages and routes remain listed with their omission counts
- **AND** excerpts are shortened and older turns are dropped first
- **AND** the rendered result stays within the budget and every dropped entry is counted

#### Scenario: Keep turn outcomes when the list is clipped

- **WHEN** the window holds many turns and clipping removes every listed turn
- **THEN** the outcome counts still add up to all turns in the window
- **AND** the total duration still equals the sum of all turn durations
- **AND** a window with only a few turns still lists each turn

#### Scenario: Never leak a tool result

- **WHEN** a tool result in the conversation contains a secret value
- **THEN** no part of the digest contains that value

#### Scenario: Refuse like a visible read

- **WHEN** a card caller asks for the digest of a conversation of another Hub, a standalone conversation, a delegated subagent, or an unknown session
- **THEN** the call is refused with the same refusal as `read_conversation` and no history is read

#### Scenario: Share the read allowance

- **WHEN** one conversation has used its page-read allowance and asks for a digest
- **THEN** the call is refused with guidance and no history is read

#### Scenario: Bounded output

- **WHEN** the window holds more turns than the requested maximum
- **THEN** the result shows the most recent turns up to the maximum
- **AND** it states how many turns it omitted

### Requirement: Agent guidance prefers the digest to scripts over raw logs

The preset guidance and the agent-tools documentation SHALL direct an agent that needs the shape of a conversation, such as its turns, models, routes, or tool use, to ask for the digest instead of decompressing or parsing session files, SHALL state that delegated subagent sessions remain unreadable through the tool, and SHALL keep the rule that `read_conversation` is read from its newest page.

#### Scenario: Guidance present

- **WHEN** the shipped presets and the agent-tools documentation are read
- **THEN** each states the digest rule and the subagent limit
