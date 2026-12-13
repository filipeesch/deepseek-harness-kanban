# Kanban Board Delta

## MODIFIED Requirements

### Requirement: Recorded transition for the next advance

A task SHALL be able to record at most one transition for its current stage. An ordinary recorded transition SHALL name an existing stage that the current stage's configured transitions list and SHALL carry a reason written by the agent. An ordinary recording SHALL be rejected when the current stage does not configure transitions, when the named stage is the task's current stage, when the named stage is not one of the configured targets, or when it names no reason. The reason SHALL be nonempty after trimming; a blank reason SHALL be rejected, and a reason longer than the accepted length SHALL be rejected rather than truncated. Clearing a recording SHALL require no reason. Recording, replacing, or clearing a recorded transition SHALL NOT move the task, change its position, send a message, or change auto mode, and SHALL be available while auto mode is disabled.

An ordinary recorded transition that carries a reason SHALL arm an advance at the end of its next completed turn, subject to any Coordination Plan gate, whether or not auto mode is enabled, and SHALL be the destination of that advance and of the drawer's next-stage action while it resolves. A recording stored without a reason — which an earlier release allowed — SHALL NOT advance the task by itself and SHALL remain the destination of an advance that auto mode admits. It SHALL be discarded when the task leaves the stage it was recorded for, including a manual move, a confirmed transition, and an automatic advance; a same-stage reorder SHALL preserve it. An ordinary recorded transition SHALL no longer resolve when its target stage no longer exists or when the current stage no longer lists it as a configured target. An ordinary recording that no longer resolves SHALL advance nothing, and SHALL pause auto mode only as defined by Automatic advance destination and dispatch.

The reason SHALL travel with the recording until the advance is dispatched and SHALL NOT outlive it: the recording no longer exists once the task leaves the stage, and the advance that consumed it carries the reason in the context message it delivers and in a durable request while a Coordination Plan holds it.

An explicitly flagged exceptional recording MAY name a different existing destination not configured by the current non-scripted stage, including a stage with no configured list. Tool instructions SHALL permit this flag only on a direct explicit user request in that task conversation; a stage instruction, peer request, or the model's own decision SHALL NOT suffice. This is an instruction-only rule: the model-provided flag is not independent proof of human authorization and SHALL NOT be presented as such. No new confirmation is required. All ordinary checks for a nonempty bounded reason, task scope, exact destination parameters, current entry, pending work and destination scripted approvals SHALL continue to apply. Script-controlled entries and named script exits SHALL NOT receive a generic override. An accepted exception SHALL replace the previously recorded transition, if any; its later invalidation SHALL NOT restore that earlier recording. The exception SHALL be bound to the task entry, calling session, originating open turn, source, and destination, and SHALL be subject to the single-turn admission and invalidation rules of Automatic advance after a completed turn. If the host cannot safely identify the open turn, it SHALL refuse the exception with an actionable result instead of guessing. Ordinary recordings retain their existing persistence and resolution semantics.

#### Scenario: Record a transition

- **WHEN** a task in a stage that configures two targets records one of them with a reason
- **THEN** the task stores that transition and its reason as the one it will follow next
- **AND** its stage and position are unchanged
- **AND** no message is sent and no agent execution starts

#### Scenario: Reject a declaration without a reason

- **WHEN** a recording names a target and no reason, or a reason that is blank after trimming
- **THEN** the recording is rejected without changing the task
- **AND** any previously recorded transition is preserved

#### Scenario: Reject a reason over the accepted length

- **WHEN** a recording names a reason longer than the accepted length
- **THEN** the recording is rejected without changing the task
- **AND** the stored reason is never a silent truncation of what the agent wrote

#### Scenario: Replace a recorded transition

- **WHEN** a task with a recorded transition records the other configured target with a reason
- **THEN** the recorded transition becomes the newly named target with the new reason
- **AND** the task's stage and position are unchanged

#### Scenario: Clear a recorded transition

- **WHEN** a task with a recorded transition records no target
- **THEN** the task has no recorded transition
- **AND** its stage and position are unchanged
- **AND** no reason is required

#### Scenario: Reject a target the stage does not configure

- **WHEN** an ordinary recording without the exception flag names a stage that is not one of the current stage's configured targets
- **THEN** the recording is rejected without changing the task
- **AND** any previously recorded transition is preserved

#### Scenario: Reject a recording without configured transitions

- **WHEN** an ordinary recording without the exception flag is attempted for a stage that does not configure transitions
- **THEN** the recording is rejected without changing the task

#### Scenario: Record while auto mode is disabled

- **WHEN** a task without auto mode records a transition with a reason
- **THEN** the recording is stored
- **AND** auto mode remains disabled

#### Scenario: Arm the next completed turn without auto mode

- **WHEN** a task without auto mode records a transition and its next turn completes
- **THEN** the task advances to the recorded stage
- **AND** auto mode remains disabled

#### Scenario: Do not move before the turn ends

- **WHEN** a task records a transition during a turn
- **THEN** its stage and position are unchanged for the rest of that turn
- **AND** the advance happens at the end of the completed turn, or not at all when the turn ends otherwise

#### Scenario: Disarm the advance by clearing the recording

- **WHEN** a task without auto mode clears its recorded transition and its next turn completes
- **THEN** the task does not advance

#### Scenario: Keep a recording without a reason inert

- **WHEN** a task carries a transition recorded without a reason and its auto mode is disabled
- **THEN** its next completed turn advances nothing
- **AND** auto mode, when the user enables it, still uses that recording as its destination

#### Scenario: Discard the recording on leaving the stage

- **WHEN** a task with a recorded transition moves to another stage
- **THEN** the task no longer has a recorded transition
- **AND** its reason is discarded with it

#### Scenario: Preserve the recording across a same-stage reorder

- **WHEN** a task with an ordinary recorded transition is reordered inside its stage
- **THEN** the recorded transition and its reason are preserved

#### Scenario: Declare a directly requested exceptional route

- **WHEN** the user directly and explicitly asks the agent in the task conversation to move to a different existing unconfigured stage and the agent records it with the exception flag, a valid reason, and any required parameters
- **THEN** the route is bound to that task entry, session, and originating open turn
- **AND** recording alone neither moves the task nor changes auto mode

#### Scenario: Exception replaces the prior declaration

- **WHEN** an accepted exceptional declaration replaces an ordinary recorded transition and its originating turn later fails or cannot be admitted
- **THEN** the exception is invalidated
- **AND** the earlier ordinary declaration is not restored

#### Scenario: Exception cleanup preserves a newer declaration

- **WHEN** a newer declaration replaces an exception before the old exception is invalidated or admitted
- **THEN** identity-checked cleanup of the old exception does not clear or alter the newer declaration
- **AND** the old exception cannot be consumed

#### Scenario: Do not infer exceptional user intent

- **WHEN** a stage instruction, a peer, or the agent itself proposes an unconfigured route without a direct explicit user request
- **THEN** the tool instructions prohibit declaring it with the exception flag
- **AND** the flag itself is not independent evidence of authorization

#### Scenario: Refuse an unsafe or invalid exception

- **WHEN** an exceptional declaration names the current stage or an unknown stage, lacks a valid reason or required parameters, targets a script-controlled source, or its originating open turn cannot be safely identified
- **THEN** it is rejected without changing the task or replacing the prior recording
- **AND** inability to identify the turn is reported with an actionable result

#### Scenario: Retain manual restricted move confirmation

- **WHEN** a user manually requests a restricted move rather than an exceptional recorded route
- **THEN** the existing explicit confirmation and scripted authorization requirements remain in force

### Requirement: Automatic advance after a completed turn
When the conversation that owns the task's current stage — the declared agent's conversation when the stage names an agent, and the main conversation otherwise — of a task whose auto mode is enabled or whose ordinary reason-carrying recorded transition resolves, or whose eligible exceptional recorded transition belongs to that conversation and turn, ends a turn whose reason is `completed`, and no open conversation of the task is running a turn, and the task has no pending user work as defined by Pending user work, and the task does not carry the pause requested by the agent, the host SHALL admit exactly one automatic advance. The host SHALL perform the advance without requiring the board to be mounted, without a confirmation, without a conversation picker, and without arming the timed stage instruction. An admitted advance SHALL be durable: reloading the board SHALL NOT cancel it, and a host restart SHALL reconcile it when it had not been dispatched. A Coordination Plan hold retains the admitted request without placing or executing it. When eligible it SHALL continue without another completed turn, after revalidating its original authority and current execution guards. A hold is not a failed advance or agent-requested pause.

A completed turn of any other conversation of the task SHALL NOT arm an advance, while it still counts as a running or waiting conversation for the holds below. The host SHALL evaluate pending user work when the completed turn ends and SHALL re-evaluate it when the advance is admitted, and SHALL NOT admit the advance when pending user work exists at either evaluation. Consuming pending user work SHALL NOT itself move the task; only an observed completed turn triggers an advance. An ordinary blocked advance SHALL NOT record a pause and SHALL NOT be dropped silently: the task SHALL present the held state defined by Auto mode on a task card, and the next completed turn SHALL re-evaluate the task.

A turn ending for any other reason SHALL NOT advance the task. The host SHALL NOT admit an advance while the task has an unresolved context operation, an unresolved confirmed transition, or an unresolved entry for its current stage; those conditions SHALL NOT be recorded as a pause and the next completed turn SHALL re-evaluate them. The host SHALL NOT admit an advance while the task carries the agent-requested pause defined by Agent-requested task pause; that pause SHALL NOT be recorded again or cleared by the evaluation, and a later completed turn SHALL re-evaluate it without advancing.

For an exceptional recording, the host SHALL consume it only on the observed `completed` end of its exact originating open turn in its calling session and task entry. The host SHALL revalidate that identity, the recorded value, source entry, destination, and all admission guards in the serialized admission transaction. Invalidation or cleanup SHALL compare the exception identity with the current recorded declaration and SHALL NOT clear or alter a newer replacement recorded concurrently. If that turn fails, aborts, is interrupted, cannot be verified, or cannot be admitted because the task is held, paused, busy, or otherwise fails a guard, the unadmitted exception SHALL be discarded or invalidated and SHALL NOT be retried by a later turn or resurrected as an auto-mode destination. An already admitted advance SHALL remain durable under existing dispatch and recovery rules. Independently enabled auto mode SHALL continue its normal behavior after the exception is gone.

The host SHALL NOT replay a turn that ended while it was not observing the task's conversations. Only a turn end observed while the host is running SHALL trigger an advance.

This trigger SHALL NOT advance a task out of an entry owned by durable scripted activation or control state, including an entry waiting for trust, running, stopped, failed, or awaiting result delivery. That ownership SHALL NOT be recomputed from a later saved YAML mode: switching the saved stage to agent or manual mode SHALL NOT enable a conversation turn to bypass the captured run or its stopped state. A completed turn from one of its conversations SHALL NOT replace the named result of that entry or restart its program. The no-catch-up rule above SHALL remain a rule about unobserved conversation turns; automatic recovery of a previously active scripted run SHALL follow `scripted-steps` without replaying a conversation turn.

#### Scenario: Advance after a completed turn
- **WHEN** the conversation that owns the current stage of an armed task ends a completed turn and the task has no pending user work
- **THEN** one automatic advance is admitted

#### Scenario: Do not arm from a conversation that does not own the stage
- **WHEN** a conversation of the task other than the one that owns its current stage ends a completed turn
- **THEN** no advance is admitted
- **AND** the task remains in its current stage

#### Scenario: Do not advance after a non-completed turn
- **WHEN** a turn ends as `error`, `blocked`, `aborted`, or `max-tokens`
- **THEN** no advance is admitted
- **AND** the task remains in its current stage
- **AND** a pause reason naming the ending is recorded

#### Scenario: Wait for every conversation to become idle
- **WHEN** a completed turn ends while another open conversation of the same task is running a turn or awaiting a reply
- **THEN** no advance is admitted at that moment
- **AND** the next completed turn re-evaluates the task

#### Scenario: Wait while an unanswered question round exists
- **WHEN** a completed turn ends while any conversation of the task has an unanswered structured question round
- **THEN** no advance is admitted
- **AND** no pause reason is recorded
- **AND** the auto-mode control presents the held state

#### Scenario: Wait while a user message is queued
- **WHEN** a completed turn ends while any conversation of the task has a user message queued for the next turn
- **THEN** no advance is admitted
- **AND** no pause reason is recorded

#### Scenario: Wait while a pending approval exists
- **WHEN** a completed turn ends while any conversation of the task has an approval or native question awaiting the user
- **THEN** no advance is admitted
- **AND** no pause reason is recorded

#### Scenario: Wait while a closed conversation has pending user work
- **WHEN** a completed turn ends while a closed conversation of the task has pending user work
- **THEN** no advance is admitted
- **AND** no pause reason is recorded

#### Scenario: Advance after the pending work is consumed
- **WHEN** pending user work is consumed and a later turn ends as `completed` with no pending user work in the task
- **THEN** one automatic advance is admitted

#### Scenario: Consuming pending work does not advance by itself
- **WHEN** the task's last pending user work is consumed without a completed turn ending
- **THEN** no advance is admitted
- **AND** the task remains in its current stage

#### Scenario: Re-validate pending user work at admission
- **WHEN** pending user work appears after the completed turn was evaluated and before the advance is admitted
- **THEN** no advance is admitted
- **AND** the task's stage and position are unchanged
- **AND** the next completed turn re-evaluates the task

#### Scenario: Do not advance a busy task
- **WHEN** a completed turn ends while the task has an unresolved context operation, an unresolved confirmed transition, or an unresolved entry for its current stage
- **THEN** no advance is admitted
- **AND** no pause reason is recorded for that condition

#### Scenario: Do not advance a task paused by the agent
- **WHEN** a completed turn ends while the task carries the pause requested by the agent
- **THEN** no advance is admitted
- **AND** the task remains in its current stage
- **AND** the recorded pause and its reason are unchanged

#### Scenario: Re-evaluate the agent pause at admission
- **WHEN** the pause requested by the agent is recorded after the completed turn was evaluated and before the advance is admitted
- **THEN** no advance is admitted
- **AND** the task's stage and position are unchanged

#### Scenario: Advance with the board closed
- **WHEN** a completed turn ends while the Kanban board is not displayed and the task has no pending user work
- **THEN** the advance is admitted and dispatched
- **AND** the card shows its result when the board is displayed again

#### Scenario: Keep an admitted advance across a reload
- **WHEN** the user reloads the interface while an admitted advance has not been dispatched
- **THEN** the advance is still dispatched
- **AND** it is not duplicated

#### Scenario: No catch-up after a restart
- **WHEN** the host starts and a task's last turn ended while the host was not observing it
- **THEN** no advance is admitted for that turn
- **AND** the task remains in its stage until its next completed turn

#### Scenario: Ignore incidental turns in a scripted entry

- **WHEN** a task occupies a scripted entry and one of its conversations completes a turn with Auto mode enabled
- **THEN** that turn admits no advance out of the scripted entry
- **AND** its run, stopped state, captured configuration, and pending handoff are not changed

#### Scenario: Admit only the exceptional originating turn
- **WHEN** an eligible exceptional recording is made in a task conversation and that same observed turn ends as `completed` with every admission guard satisfied
- **THEN** exactly one advance to the exceptional destination is admitted regardless of auto mode
- **AND** the admitted advance remains durable across reload and restart

#### Scenario: Another conversation or turn cannot consume an exception
- **WHEN** a different conversation or a later turn completes while an exceptional recording is unadmitted
- **THEN** that completion cannot consume the exception
- **AND** the exception cannot be reused as an auto-mode destination

#### Scenario: Fail closed on a held or busy exceptional advance
- **WHEN** the originating turn completes but pending user work, a pause, another running turn, an unresolved operation, or another admission guard prevents admission
- **THEN** no exceptional advance is admitted and the exception is invalidated
- **AND** clearing the hold or a later completed turn cannot revive it

#### Scenario: Fail closed on an unverified exceptional turn
- **WHEN** the originating turn fails, aborts, is interrupted, is not verifiably observed, or the host restarts before admission and loses its identity
- **THEN** the unadmitted exception is invalidated and is not replayed
- **AND** any later ordinary auto-mode advance follows normal rules without using it

## ADDED Requirements

### Requirement: Planned card creation retains first execution
A card explicitly created for deferred first execution by a Coordination Plan SHALL NOT start or schedule that execution outside the plan. Ordinary unplanned creation SHALL keep its existing behavior.

#### Scenario: Do not run while drafting
- **WHEN** a card is created for an editable plan and the initial stage has entry work
- **THEN** creation persists the card and hold without starting the work
- **AND** Start releases only an eligible first execution under the reviewed revision
