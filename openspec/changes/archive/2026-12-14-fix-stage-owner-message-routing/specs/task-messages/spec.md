# Spec Delta

## MODIFIED Requirements

### Requirement: Cross-card message tool

The plugin SHALL expose `send_task_message` with a required message body, an optional target task identifier, an optional agent identifier, and an optional destination stage identifier. An omitted target task identifier SHALL mean the sending task only inside a task conversation. An authorized standalone DSH chat SHALL supply an explicit target task and SHALL NOT use a destination stage. A subagent descendant of a task conversation SHALL still be rejected. Standalone authorization SHALL use the actual calling session, applicable tool permissions, and a verified Hub scope matching the target. Knowledge of a task ID SHALL NOT confer authority. For a standalone send, the plugin SHALL refuse a caller who lacks verified access before starting target preparation. For that send, it SHALL revalidate the caller and the resolved recipient before delivering the message. The tool description SHALL require either the user's explicit request in the sending conversation or a stage instruction delivered to that conversation that explicitly directs the message; the plugin SHALL NOT add a scripted consent check, approval dialog, or persisted consent record. For a task-bound caller the target SHALL be in the sending task's Hub, including the sending task itself. A cross-Hub target SHALL be rejected. A standalone caller SHALL send only on the explicit request of the user in that chat. An agent identifier SHALL name an agent of the target task's active workflow, so a reply reaches the specialist conversation of another task as well; a destination stage SHALL be accepted only when the target is the sending task, and SHALL name a stage of that workflow. A call that names no agent SHALL address the conversation that owns the target task's current stage, as defined by Target conversation preparation, and the reserved `main` agent SHALL address the main conversation whatever stage the target is in. An unknown agent or stage SHALL be rejected without delivering anything, and a stage named together with another task SHALL be rejected without delivering anything. A message body that is empty or whitespace-only SHALL be rejected without delivering anything. An explicitly empty or whitespace-only task identifier SHALL be rejected, not treated as omission. The tool and parameter descriptions SHALL state that an agent is resolved from the target task's workflow, a destination stage is restricted to the sending task, and the message body must be nonblank. The plugin SHALL NOT impose a product message-length limit or a delivery-rate limit. A hold queue that already carries its maximum number of messages SHALL refuse the new message with an actionable error instead of evicting one already held. A destination stage SHALL be the only deferral, as defined by Deferred delivery into a target stage; a message without one SHALL be delivered even while the target awaits the user. The result SHALL report the target task, the target conversation, the delivery result, any worktree or conversation created for the delivery, and the target's stage identifier and activity at delivery.

The reported activity SHALL be the per-task activity a card read reports, and it SHALL be reported as unavailable rather than omitted when the native conversation facts cannot be read. A failure to read the target's activity SHALL NOT fail the call and SHALL NOT withhold the delivery.

#### Scenario: Send a message at the user's request

- **WHEN** an agent in a task conversation calls `send_task_message` for another task in the same Hub after the user explicitly asked for that message
- **THEN** one message is delivered to the target task
- **AND** the result reports the target task and its conversation

#### Scenario: Send a handoff directed by the stage instruction

- **WHEN** the stage instruction delivered to the sending conversation explicitly directs a message to another task and the agent calls `send_task_message` without a separate user request
- **THEN** one message is delivered under the same rules
- **AND** the result reports the target task and its conversation

#### Scenario: Reject a call outside a task conversation

- **WHEN** an agent calls `send_task_message` from a standalone DSH chat without verified access to the target, omits the target, or supplies a destination stage
- **THEN** the tool rejects the request with an actionable error
- **AND** no workspace, conversation, worktree, held message, or delivery is created

#### Scenario: Access is revoked while native workspace registration is pending

- **GIVEN** a standalone sender was authorized when the plugin submitted a required workspace registration to DSH
- **WHEN** access is revoked while that registration is pending in the native registry
- **THEN** the already-submitted registration MAY complete
- **AND** when the plugin detects the revocation, it SHALL refuse the send before binding a conversation or delivering a message

#### Scenario: Access is revoked during an already-submitted native conversation setup operation

- **GIVEN** a standalone sender was authorized when the plugin submitted workspace membership attachment, a working-directory change, or preset selection for a provisional conversation
- **WHEN** access is revoked before DSH finishes that already-submitted operation
- **THEN** the already-submitted operation MAY complete
- **AND** when the plugin detects the revocation, it SHALL stop subsequent preparation, refuse card binding and delivery, and attempt to archive the incomplete conversation
- **AND** the refused send SHALL NOT start a turn in the target conversation

#### Scenario: Reject a subagent descendant

- **WHEN** an agent calls `send_task_message` from a subagent descendant of a task conversation
- **THEN** the tool rejects the request with an actionable error
- **AND** nothing is delivered

#### Scenario: Address the sending task's main conversation

- **WHEN** an agent calls `send_task_message` with no target task and no agent while the sending task's current stage names no agent
- **THEN** the message is delivered to the sending task's main conversation
- **AND** the result reports that conversation

#### Scenario: Address the stage owner of the sending task

- **WHEN** an agent calls `send_task_message` with no target task and no agent while the sending task's current stage names an agent
- **THEN** the message is delivered to that agent's conversation
- **AND** the main conversation does not receive it

#### Scenario: Address the main conversation explicitly

- **WHEN** an agent calls `send_task_message` with the `main` agent identifier while the target task's current stage names another agent
- **THEN** the message is delivered to the target task's main conversation
- **AND** the stage owner's conversation does not receive it

#### Scenario: Address an agent conversation of the sending task

- **WHEN** an agent calls `send_task_message` with an agent identifier of the sending task's workflow
- **THEN** the message is delivered to that agent's conversation

#### Scenario: Address a specialist on another task

- **WHEN** an agent calls `send_task_message` with another task in the same Hub and a valid agent of that task's workflow, without a destination stage
- **THEN** the message is delivered to the named agent's conversation, not to the main conversation

#### Scenario: Reject an agent or stage on another task

- **WHEN** an agent calls `send_task_message` with another task and either a destination stage or an agent identifier that task's workflow does not declare
- **THEN** the tool rejects the request with an actionable error before preparing a conversation, holding a message, or delivering it
- **AND** nothing is held or delivered

#### Scenario: Reject a blank explicit task identifier

- **WHEN** an agent calls `send_task_message` with an empty or whitespace-only task identifier
- **THEN** the tool rejects the request rather than resolving the sending task
- **AND** nothing is held or delivered

#### Scenario: Reject the sending task

- **WHEN** an agent calls `send_task_message` with the sending task as the target and names an agent or a destination stage the workflow does not define
- **THEN** the tool rejects the request with an actionable error
- **AND** nothing is delivered

#### Scenario: Reject a target in another Hub

- **WHEN** an agent calls `send_task_message` for a task owned by another Hub
- **THEN** the tool rejects the request with an actionable error
- **AND** nothing is delivered

#### Scenario: Reject an empty message

- **WHEN** an agent calls `send_task_message` with a body that is empty or whitespace-only
- **THEN** the tool rejects the request with an actionable error
- **AND** nothing is delivered

#### Scenario: Report created resources

- **WHEN** a delivery creates a worktree or a conversation for the target task
- **THEN** the result reports each created resource
- **AND** the result reports the delivered message

#### Scenario: Report the target's stage and activity

- **WHEN** a message is delivered to a target task that is in a stage and whose conversation is running
- **THEN** the result reports the target's stage identifier
- **AND** the result reports the target's activity, including that its conversation is running

#### Scenario: Report unavailable target activity

- **WHEN** the target's native conversation facts cannot be read during delivery
- **THEN** the message is still delivered
- **AND** the result reports the target's activity as unavailable

#### Scenario: Impose no product limits

- **WHEN** an agent sends a long message while the target awaits the user
- **THEN** the message is still delivered under the same rule
- **AND** the plugin applies no product message-length limit, delivery-rate limit, or deferral

#### Scenario: Do not send for the agent's own bookkeeping

- **WHEN** neither the user nor the sending conversation's stage instruction asked for the message
- **THEN** the tool does not authorize the call merely to record the agent's own progress

#### Scenario: Send from an authorized standalone Architect

- **WHEN** the user explicitly asks the authorized Workflow Architect in a standalone DSH chat to message a named task in its authorized Hub
- **THEN** the tool delivers once to the task's resolved conversation and reports where it landed
- **AND** the durable attribution identifies the actual standalone session, not a fictional card

### Requirement: Target conversation preparation

The plugin SHALL resolve a call that names no agent to the conversation that owns the target task's current stage: the declared agent's conversation when the stage names an agent, and the task's main conversation otherwise. The main conversation is the first open conversation that carries no agent record, and a call that names the `main` agent SHALL resolve to it whatever the stage owner is. When the stage owner is an agent, and for a call that names an agent of the target task, the plugin SHALL resolve that agent's conversation there, creating it with the agent's preset and model when the task has none, and SHALL reject the call with an actionable error when the host does not offer that preset. When the task has no open conversation, the plugin SHALL prepare one before delivering. A worktree binding in the preparing or error state SHALL block the delivery with an actionable error, and the plugin SHALL NOT create a worktree or a conversation. For a Git-backed task with no worktree and no recorded base-project choice, the plugin SHALL create the task's default worktree using the same title-derived defaults as the automatic first execution and SHALL wait until that worktree is ready before creating the conversation. For a task with a ready or attached worktree, a recorded base-project choice, or a folder project, the plugin SHALL use the task's current effective directory. The plugin SHALL create the first conversation through the same conversation-retention behavior as other first-conversation preparation, using the board's default model when the board names one and the deployment default otherwise, and presenting no native model selector. If the worktree or the conversation cannot be prepared, the delivery SHALL fail without sending the message and SHALL report the failure, and a worktree already created SHALL remain. The result SHALL report the created worktree and the created conversation.

#### Scenario: Deliver to the first open conversation

- **WHEN** the target task has more than one open conversation, none of them was created for an agent, and its current stage names no agent
- **THEN** the message is delivered to the first open conversation in task order
- **AND** no other conversation of the task receives it

#### Scenario: Deliver to the conversation that owns an agent stage

- **WHEN** a message names no agent, the target task's current stage names an agent, and the task has an open main conversation and an open conversation for that agent
- **THEN** the message is delivered to the agent's conversation
- **AND** the main conversation receives nothing and does not start a turn

#### Scenario: Create the stage owner's conversation for an unaddressed message

- **WHEN** a message names no agent, the target task's current stage names an agent, and the task has no open conversation for it
- **THEN** that agent's conversation is reopened when closed, or created with the agent's preset and model
- **AND** no main conversation is created for the message

#### Scenario: Reject an unaddressed message to a stage whose preset is unavailable

- **WHEN** a message names no agent and the target task's current stage names an agent whose preset the host does not offer and the task has no conversation for it
- **THEN** the call is rejected with an actionable error
- **AND** nothing is created and nothing is delivered

#### Scenario: Refuse delivery when the stage owner changes during preparation

- **WHEN** a message names no agent and the target task enters a stage with a different owner before the message is delivered
- **THEN** the call fails without delivering the message
- **AND** no conversation of the task receives it

#### Scenario: Deliver to an agent conversation of the sending task

- **WHEN** the call names an agent of the sending task and that agent has a conversation
- **THEN** the message is delivered to that conversation
- **AND** no other conversation of the task receives it

#### Scenario: Create the agent conversation for the message

- **WHEN** the call names an agent of the sending task and the task has no conversation for it
- **THEN** that conversation is created with the agent's preset and model
- **AND** the message is delivered to it

#### Scenario: Reject a message to an unavailable agent

- **WHEN** the call names an agent whose preset the host does not offer and the task has no conversation for it
- **THEN** the call is rejected with an actionable error
- **AND** nothing is created and nothing is delivered

#### Scenario: Create the first conversation with a default worktree

- **WHEN** the target task has no conversation and is Git-backed with no worktree and no recorded base-project choice
- **THEN** the task's default worktree is created
- **AND** the first conversation is created after that worktree is ready
- **AND** the message is delivered to that conversation

#### Scenario: Use the base project after the recorded choice

- **WHEN** the target task has no conversation and records the base-project choice
- **THEN** the first conversation is created in the task's current effective directory
- **AND** no worktree is created

#### Scenario: Block on a preparing or error worktree binding

- **WHEN** the target task has no conversation and its worktree binding is preparing or in error
- **THEN** the delivery fails with an actionable error
- **AND** no worktree and no conversation are created
- **AND** nothing is delivered

#### Scenario: Keep a created worktree when the conversation cannot be prepared

- **WHEN** the default worktree is created and the first conversation cannot be created
- **THEN** the delivery fails without sending the message
- **AND** the created worktree remains

#### Scenario: Use the board or deployment default model

- **WHEN** the delivery creates the target task's first conversation
- **THEN** the conversation uses the board's default model when the board names one and the deployment default otherwise
- **AND** no native model selector is presented and no model selection is submitted

### Requirement: Reply model

For a message from a task, a target agent SHALL reply by calling `send_task_message` with the sending task as the target and the agent identifier the received message names for the sending conversation, which is `main` for a main conversation, so the reply reaches the conversation that asked. A standalone sender does not create an addressable task for replies. A target agent SHALL NOT invent a reply card or use the standalone session ID as a task ID. It SHALL send a task reply only when the received message explicitly asks for a reply in its text; without such a request, it SHALL reply only when the user in the target conversation explicitly asks. The plugin SHALL NOT add a reply flag, thread identifier, reply record, or automatic reply. The sending agent SHALL include the reply request in the message body when the user, the stage instruction that directed the message, or the need for the outcome of the request requires one. The rule SHALL be agent-use guidance in the tool description, and the plugin SHALL NOT validate or enforce the presence of a reply request scriptedally.

#### Scenario: Reply to the agent conversation that asked

- **WHEN** a message sent from an agent conversation asks for a reply
- **THEN** the reply names that agent and reaches its conversation
- **AND** no other conversation of the task receives it

#### Scenario: Reply to the main conversation that asked

- **WHEN** a message sent from a task's main conversation asks for a reply while that task's current stage names an agent
- **THEN** the received message names `main` as the reply agent
- **AND** the reply reaches the main conversation and not the stage owner's conversation

#### Scenario: Reply when the message asks

- **WHEN** a received message explicitly asks for a reply and the target agent calls `send_task_message` for the sending task
- **THEN** the reply is delivered to the sending task
- **AND** the reply is an ordinary cross-card message

#### Scenario: Do not reply when the message does not ask

- **WHEN** a received message does not ask for a reply and the user in the target conversation did not ask for one
- **THEN** the target agent sends no reply

#### Scenario: Include the reply request when the user asked for a reply

- **WHEN** the user asks the sending agent for a reply
- **THEN** the message body explicitly asks for that reply

#### Scenario: Include the reply request when the stage instruction asked for it

- **WHEN** the stage instruction that directed the message asks for a reply
- **THEN** the message body explicitly asks for that reply

#### Scenario: Add no reply metadata or thread

- **WHEN** a reply is delivered
- **THEN** the delivery carries no reply flag, thread identifier, or reply record
- **AND** the transcript shows it as an ordinary cross-card message

### Requirement: Deferred delivery into a target stage

A message to the sending task that names a destination stage SHALL be held instead of delivered. The held message SHALL carry a delivery identity derived from the sending conversation and the tool call, the sender, the target agent or the main conversation, the destination stage, the body, and the time, and SHALL be stored on the task as local state that is never published or shared. A message that names no agent SHALL be held for the conversation that owns the destination stage, resolved when it is held, and a message that names the `main` agent SHALL be held for the main conversation. Writing it SHALL be idempotent per delivery identity, and a call that names a stage the task's workflow does not define SHALL be rejected without storing anything.

The host SHALL release a held message when the task first enters its destination stage. When an entry instruction and held messages resolve to the same conversation, the first model step that executes the instruction SHALL include all eligible held messages immediately after the instruction, in hold-queue order. Each SHALL remain a separate plugin-sourced native context message with its own delivery identity. Those messages SHALL NOT reach an unrelated step or start a separate step or turn for their delivery. The same rule SHALL apply to manual, timed, automatic, confirmed, and scripted entry instruction delivery. When a held message resolves to a different conversation, it SHALL be delivered separately after the instruction is admitted. When the destination authors no instruction, the message SHALL be delivered immediately after the placement. A same-stage reorder SHALL NOT release anything, because it is not an entry.

A same-conversation message SHALL NOT be marked released unless the native conversation durably records its acceptance into the step. An aborted or rejected step that never records the message SHALL leave it held for an eligible retry. An instruction from a superseded stage entry SHALL NOT release held messages. A released message SHALL be removed from the hold queue together with a durable record of its released identity, so a replayed tool call with the same identity neither queues nor delivers it again, and a release interrupted before that record leaves the message held for the next delivery attempt of that entry. The message SHALL NOT be delivered while the task remains in an earlier stage, SHALL NOT count as pending user work, and SHALL NOT itself arm or prevent an automatic advance; the turn it may start is an ordinary turn.

The host SHALL discard a held message that can no longer be delivered — because the workflow no longer defines its destination stage, or because the task reached a stage no route of any kind leaves without entering the destination — and SHALL record that discard in the task's history naming the agent or main conversation it was for and the stage it waited for. A decision gate and a scripted stage are terminal only when they configure no exit at all. The discard SHALL be recorded with the removal, before the workflow save that stranded it reports success. Deleting the task SHALL remove its held messages. A message that names no destination stage SHALL keep the immediate delivery defined by Message delivery as conversation context.

#### Scenario: Hold a message for a later stage

- **WHEN** an agent sends a message to its own task naming a stage and an agent or the main conversation
- **THEN** no message is delivered at that moment
- **AND** the message is held on the task for that stage

#### Scenario: Hold an unaddressed message for the destination stage owner

- **WHEN** an agent sends a message to its own task naming a stage that names an agent and no agent
- **THEN** the message is held for that agent's conversation
- **AND** when the task enters the stage the message reaches that conversation and the main conversation receives nothing

#### Scenario: Release with the destination instruction

- **WHEN** the task enters the destination stage with one or more held messages addressed to the instruction's resolved conversation
- **THEN** the first model step that executes the instruction receives those messages immediately after it in queue order
- **AND** each keeps its own delivery identity and is released once without creating a second step or turn for delivery

#### Scenario: Keep held messages out of unrelated work

- **WHEN** the resolved conversation processes an unrelated model step before it executes the destination instruction
- **THEN** that unrelated step does not receive any held message for the instruction

#### Scenario: Recover an interrupted same-conversation release

- **WHEN** a step is rejected or canceled before the conversation records a held message
- **THEN** the unrecorded message remains held for an eligible retry
- **AND** if native history already records another held message whose release marker was not saved, recovery marks it released without delivering it again

#### Scenario: Ignore a superseded instruction

- **WHEN** an instruction queued for a prior entry reaches a conversation after that entry was replaced, including on a later visit to the same stage
- **THEN** that instruction does not release any held messages for the current entry

#### Scenario: Release as its own message

- **WHEN** the task enters the destination stage and that stage's instruction targets another conversation, or the stage has no instruction
- **THEN** the held message is delivered to its own conversation after placement and after instruction admission if there is an instruction
- **AND** no instruction is fabricated for it

#### Scenario: Keep a message held before its stage

- **WHEN** the task has not yet entered the destination stage
- **THEN** the message is not delivered
- **AND** it does not count as pending user work and does not affect an automatic advance

#### Scenario: Discard a message whose stage disappeared

- **WHEN** the workflow stops defining the destination stage before the task enters it
- **THEN** the message is discarded and never delivered
- **AND** the task history records the discard and the stage it waited for

#### Scenario: Discard a message the flow never reaches

- **WHEN** the task reaches a terminal stage without entering the destination stage
- **THEN** the message is discarded and never delivered
- **AND** the task history records the discard

#### Scenario: Keep an undeliverable stage out of the queue

- **WHEN** an agent names a stage the workflow does not define as the destination
- **THEN** the call is rejected with an actionable error
- **AND** nothing is held
