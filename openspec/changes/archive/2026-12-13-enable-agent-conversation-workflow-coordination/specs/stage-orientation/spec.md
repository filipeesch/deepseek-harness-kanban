# Spec Delta

## ADDED Requirements

### Requirement: Activate a passive stage instruction notice only on commit

A workflow commit that changes or removes an effective stage instruction SHALL make one update eligible for each card still in that stage at commit. A preview or failed write SHALL have no effect. The notice SHALL be clearly labeled as Kanban context, name the stage, declare that it supersedes the earlier instruction, and contain the current instruction or explicitly state its removal.

#### Scenario: An edit activates only at commit

- **GIVEN** a workflow preview changes an instruction for a stage occupied by cards
- **WHEN** the exact reviewed candidate successfully commits
- **THEN** only cards that remain in that affected stage become eligible for its instruction notice
- **AND** an unaffected card, a preview, and a refused write produce no notice

#### Scenario: A committed removal supersedes earlier text

- **WHEN** the instruction is removed while a card remains in the stage and its responsible conversation next reaches eligible input
- **THEN** the notice names the stage and explicitly states that the earlier instruction was removed and no longer applies
- **AND** earlier history remains intact

### Requirement: Deliver stage instruction updates without initiating execution

Only the responsible conversation SHALL receive the notice at its next natural opportunity in the current turn, without interrupting an action. If the turn ends first or the conversation is idle, delivery SHALL wait for its next natural input. A notice SHALL NOT start or extend execution, create or reopen a conversation, unpause, move, or re-enter a card, or present the update as human input.

#### Scenario: Update an active agent during its natural continuation

- **WHEN** the instruction changes while the responsible agent has an action in flight and that turn naturally continues
- **THEN** the action is not canceled and the next natural request in that turn sees the update
- **AND** compared with identical input and model replay without the commit, the notice adds no turn or model request

#### Scenario: Defer when no natural continuation exists

- **WHEN** the turn ends before a natural continuation, or the responsible conversation is idle
- **THEN** no request or turn is added for the update
- **AND** the next natural input receives it if still applicable

#### Scenario: Keep a paused card paused

- **WHEN** an instruction changes for a paused card or for a card whose responsible conversation is not open
- **THEN** no turn starts, no conversation is created or reopened, and placement, stage entry, and pause state are unchanged
- **AND** an eligible natural request in the responsible conversation receives the update without lifting the pause

### Requirement: Deliver only the latest applicable version

On delivery, the card SHALL still be in the same stage entry and the recipient SHALL be its responsible conversation. Multiple undelivered edits SHALL coalesce to the latest committed version. A version recorded as delivered SHALL NOT be duplicated, and an attempt that did not enter the conversation log SHALL NOT consume the pending update. Previous messages SHALL remain unmodified.

#### Scenario: Replace multiple changes before the first delivery

- **WHEN** the instruction changes twice before the responsible conversation receives an update
- **THEN** it receives only the latest applicable instruction once; side conversations receive none
- **AND** an unrelated context refresh or a restart after durable admission does not duplicate the delivered notice

#### Scenario: Drop a stale update after a move

- **WHEN** the task moves to another stage before delivery, including moving out and later returning in a new entry
- **THEN** the old entry's update is not delivered
- **AND** the normal stage entry and movement notices remain governed by their existing rules

#### Scenario: Retry only an unrecorded update

- **WHEN** an admitted step aborts before the notice is recorded
- **THEN** the latest still-applicable version can reach the next eligible request without starting one
