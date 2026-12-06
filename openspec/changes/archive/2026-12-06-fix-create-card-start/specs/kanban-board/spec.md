# Spec Delta

## MODIFIED Requirements

### Requirement: Automatic first execution on task creation

The system SHALL prepare a task's first execution immediately after its creation when the active board's initial stage has an entry instruction and the creation kept the Start execution now option enabled. The preparation SHALL present no dialog, SHALL NOT ask the worktree choice, and SHALL NOT present a native model selector. For a Git-backed project, the preparation SHALL admit the task's default worktree, derived from its title-derived defaults, as a background context operation on the host, and SHALL wait until that worktree is ready. For a folder project, the task SHALL use its project directory. The preparation SHALL then create the task's first conversation and SHALL arm the five-second countdown defined by Timed stage instruction after a move for the created entry; expiry SHALL send the stage instruction through the same admission as a user run action. The worktree creation SHALL NOT depend on the creating board remaining mounted; the first conversation and the countdown SHALL belong to the board that started the creation, SHALL be abandoned when it unmounts or the plugin restarts, and SHALL leave the created worktree in place. While the preparation runs, the card and the drawer SHALL present a preparing state, and the card's run action SHALL NOT be available. Canceling the countdown SHALL keep the created worktree and conversation, SHALL leave the unresolved entry, and SHALL expose the card's run action. A failed preparation or send SHALL keep the card and the unresolved entry, SHALL report the failure on the card and in the drawer, SHALL expose the run action once the recorded operation is resolved, and SHALL NOT retry automatically. The countdown SHALL NOT be persisted: a reload or plugin restart before the send SHALL send nothing and SHALL leave the entry unresolved. The agent tool surface SHALL use the same background worktree admission and wait for the worktree before conversation creation, but SHALL prepare and dispatch independently of the creation receipt, as defined by `product-tools`.

This preparation SHALL apply only to an agent entry instruction. A scripted initial entry SHALL follow `scripted-steps` instead and SHALL NOT acquire the default worktree, conversation, model selection, or five-second countdown described here merely because it executes code.

#### Scenario: Prepare and arm after creation

- **WHEN** a task is created in an instructed initial stage with Start execution now enabled and the task has no conversation
- **THEN** the preparation creates the default worktree for a Git-backed project or uses the project directory for a folder project
- **AND** the first conversation is created after the worktree is ready
- **AND** the five-second countdown is armed for the created entry
- **AND** no preparation dialog and no native model selector are presented

#### Scenario: Use the repository-sibling worktree default

- **WHEN** no worktree base path is configured and the created task's project is Git-backed
- **THEN** the preparation creates the worktree at the repository-sibling default defined by `worktree-management`
- **AND** the first conversation uses that worktree directory

#### Scenario: Present the preparing state

- **WHEN** the automatic first-execution preparation is running for a created task
- **THEN** the card and the drawer present a preparing state
- **AND** the card's run action is unavailable
- **AND** no instruction is sent before the countdown is armed

#### Scenario: Cancel the countdown

- **WHEN** the user cancels the countdown armed after the creation preparation
- **THEN** no instruction is sent
- **AND** the created worktree and conversation remain
- **AND** the entry remains unresolved and the card exposes the run action

#### Scenario: Failed preparation keeps the card

- **WHEN** the worktree or the first conversation cannot be prepared during creation
- **THEN** the card and the unresolved entry remain in the initial stage
- **AND** the failure is reported on the card
- **AND** a failure the host recorded is also reported in the drawer
- **AND** the card exposes the run action once the recorded operation is resolved
- **AND** no automatic retry occurs

#### Scenario: Failed timed send keeps the card

- **WHEN** the timed send after the creation preparation fails
- **THEN** the card and the unresolved entry remain in the initial stage
- **AND** the failure is reported on the card and in the drawer
- **AND** the card exposes the run action
- **AND** no automatic retry occurs

#### Scenario: Reload before the send

- **WHEN** the board reloads or the plugin restarts during the preparation or the countdown
- **THEN** no instruction is sent automatically
- **AND** the entry remains unresolved
- **AND** the worktree creation already admitted finishes on the host
- **AND** no first conversation is created once the creating board is gone
- **AND** the card exposes the run action after reload

#### Scenario: Do not prepare without the start option

- **WHEN** a task is created in an instructed initial stage with Start execution now disabled
- **THEN** no worktree, first conversation, preparation, or countdown is created
- **AND** the card exposes the run action for the unresolved entry

#### Scenario: Do not apply agent creation preparation to a scripted entry

- **WHEN** a task is created directly in a scripted initial stage
- **THEN** this agent first-execution preparation is not performed
- **AND** scripted execution is governed by its own authorization and execution contract
