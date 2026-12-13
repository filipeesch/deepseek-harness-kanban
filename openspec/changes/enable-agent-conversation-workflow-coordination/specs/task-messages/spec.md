# Spec Delta

## MODIFIED Requirements

### Requirement: Cross-card message tool

The plugin SHALL expose `send_task_message` with a required message body, an optional target task identifier, an optional agent identifier, and an optional destination stage identifier. An omitted target task identifier SHALL mean the sending task only inside a task conversation. An authorized standalone DSH chat SHALL supply an explicit target task and SHALL NOT use a destination stage. A subagent descendant of a task conversation SHALL still be rejected. Standalone authorization SHALL use the actual calling session, applicable tool permissions, and a verified Hub scope matching the target. Knowledge of a task ID SHALL NOT confer authority. For a standalone send, the plugin SHALL refuse a caller who lacks verified access before starting target preparation. For that send, it SHALL revalidate the caller and the resolved recipient before delivering the message. The tool description SHALL require either the user's explicit request in the sending conversation or a stage instruction delivered to that conversation that explicitly directs the message; the plugin SHALL NOT add a scripted consent check, approval dialog, or persisted consent record. For a task-bound caller the target SHALL be in the sending task's Hub, including the sending task itself. A cross-Hub target SHALL be rejected. A standalone caller SHALL send only on the explicit request of the user in that chat. An agent identifier SHALL name an agent of the target task's active workflow, so a reply reaches the specialist conversation of another task as well; a destination stage SHALL be accepted only when the target is the sending task, and SHALL name a stage of that workflow. An unknown agent or stage SHALL be rejected without delivering anything, and a stage named together with another task SHALL be rejected without delivering anything. A message body that is empty or whitespace-only SHALL be rejected without delivering anything. An explicitly empty or whitespace-only task identifier SHALL be rejected, not treated as omission. The tool and parameter descriptions SHALL state that an agent is resolved from the target task's workflow, a destination stage is restricted to the sending task, and the message body must be nonblank. The plugin SHALL NOT impose a product message-length limit or a delivery-rate limit. A hold queue that already carries its maximum number of messages SHALL refuse the new message with an actionable error instead of evicting one already held. A destination stage SHALL be the only deferral, as defined by Deferred delivery into a target stage; a message without one SHALL be delivered even while the target awaits the user. The result SHALL report the target task, the target conversation, the delivery result, any worktree or conversation created for the delivery, and the target's stage identifier and activity at delivery.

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

- **WHEN** an agent calls `send_task_message` with no target task and no agent
- **THEN** the message is delivered to the sending task's main conversation
- **AND** the result reports that conversation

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

### Requirement: Message delivery as conversation context

The plugin SHALL deliver exactly one plugin-sourced native message into the resolved target conversation and SHALL NOT deliver it as a user prompt. The message SHALL use the host's steer semantics: a running target consumes it at its next step, and an idle target starts a new turn with it. The durable source SHALL identify the message producer and a delivery identity derived from the sending conversation and the tool call. The model-facing content SHALL contain the message body and identify the actual sender. For a card sender it SHALL name the sending task's Hub, board, title, and identifier, and the sending conversation's agent when it belongs to one. For a standalone sender it SHALL identify the originating DSH agent conversation without a task identity. The durable source SHALL distinguish both origins. The message SHALL declare the host's notice context form with a one-line summary that identifies the actual sender and stays within the host's notice-summary limit. The plugin SHALL deliver at most once per delivery identity: before delivering it SHALL check the target conversation's pending inbox and its durable log and SHALL skip a duplicate. A delivery that fails SHALL report the failure and SHALL NOT retry automatically. The delivery SHALL NOT be recorded as user input, SHALL NOT count as pending user work, and SHALL NOT derive a conversation title.

#### Scenario: Deliver to an idle target

- **WHEN** the target task's conversation is idle and receives a cross-card message
- **THEN** the message starts one new turn in that conversation
- **AND** the conversation receives exactly one message for that delivery

#### Scenario: Deliver to a running target

- **WHEN** the target task's conversation is running and receives a cross-card message
- **THEN** the running agent consumes the message at its next step

#### Scenario: Deduplicate a repeated call

- **WHEN** the same delivery identity reaches the target conversation again
- **THEN** no second message is delivered
- **AND** the original delivery remains unchanged

#### Scenario: Do not count as user input

- **WHEN** a cross-card message is delivered
- **THEN** no user message records it
- **AND** the conversation's pending user work does not count it
- **AND** no conversation title is derived from it

#### Scenario: Report a failed delivery

- **WHEN** the delivery cannot be admitted to the target conversation
- **THEN** the tool reports the failure
- **AND** the delivery is not retried automatically

### Requirement: Reply model

For a message from a task, a target agent SHALL reply by calling `send_task_message` with the sending task as the target and, when the received message names the sending conversation's agent, that agent identifier, so the reply reaches the conversation that asked. A standalone sender does not create an addressable task for replies. A target agent SHALL NOT invent a reply card or use the standalone session ID as a task ID. It SHALL send a task reply only when the received message explicitly asks for a reply in its text; without such a request, it SHALL reply only when the user in the target conversation explicitly asks. The plugin SHALL NOT add a reply flag, thread identifier, reply record, or automatic reply. The sending agent SHALL include the reply request in the message body when the user, the stage instruction that directed the message, or the need for the outcome of the request requires one. The rule SHALL be agent-use guidance in the tool description, and the plugin SHALL NOT validate or enforce the presence of a reply request scriptedally.

#### Scenario: Reply to the agent conversation that asked

- **WHEN** a message sent from an agent conversation asks for a reply
- **THEN** the reply names that agent and reaches its conversation
- **AND** no other conversation of the task receives it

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

### Requirement: Transcript presentation and non-effects

The plugin SHALL claim the message with an exclusive Chat Definition and present it at its position in the transcript as one collapsed context row using the host's native context-injection presentation, with an inline fallback that keeps the full text visible. The row SHALL be visible wherever the task conversation is rendered, including the task drawer and ordinary native DSH chat. The row summary SHALL identify the actual sender and SHALL stay within the host's notice-summary limit, and expanding the row SHALL show the full message. The plugin SHALL NOT add a messages section, a card indicator, an unread state, a broadcast, or persisted message history. The delivery SHALL NOT create, change, or remove a Hub, board, project, task, note, team file, or sharing document, beyond the first-conversation preparation defined by Target conversation preparation. A turn started by a cross-card message SHALL remain an ordinary turn for automatic advance: the automatic-advance rules SHALL apply unchanged and the message SHALL NOT pause auto mode.

#### Scenario: Present the native context row

- **WHEN** a delivered cross-card message is displayed in the target conversation
- **THEN** it appears as a collapsed context-injection row at its position in the transcript
- **AND** the row is visible in the task drawer and in ordinary native DSH chat

#### Scenario: Expand the row

- **WHEN** the user expands the row
- **THEN** the full message text is visible

#### Scenario: Add no extra surface or persisted history

- **WHEN** cross-card messages exist for a task
- **THEN** the plugin presents no messages section, card indicator, unread state, or stored message history for them

#### Scenario: Write no Hub, team-file, or sharing state

- **WHEN** a cross-card message is delivered without preparing a conversation
- **THEN** no Hub, board, project, task, note, team file, or sharing document changes

#### Scenario: Let automatic advance behave unchanged

- **WHEN** a turn started by a cross-card message ends
- **THEN** the automatic-advance rules apply exactly as for any other completed turn
- **AND** the message does not pause auto mode
