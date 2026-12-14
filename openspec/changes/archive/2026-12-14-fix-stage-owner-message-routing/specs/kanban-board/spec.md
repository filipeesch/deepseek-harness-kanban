# Spec Delta

## ADDED Requirements

### Requirement: Execution preparation creates the stage owner's conversation

The conversation that the execution preparation creates after a move into an instructed stage, or after a card run action, SHALL be the conversation that owns that stage: the declared agent's conversation when the stage names an agent, and the task's main conversation otherwise. The preparation SHALL NOT create a main conversation for an agent stage.

#### Scenario: Move into an agent stage creates only the agent's conversation

- **WHEN** a task with no conversation is moved into an instructed stage that names an agent and the preparation completes
- **THEN** exactly one conversation exists, created with that agent's preset and model
- **AND** no main conversation was created
- **AND** the timed stage instruction targets that conversation

#### Scenario: Move into a stage without an agent creates the main conversation

- **WHEN** a task with no conversation is moved into an instructed stage that names no agent and the preparation completes
- **THEN** the main conversation is created for the board's main agent

#### Scenario: Reuse the stage owner's conversation

- **WHEN** the preparation completes for a task whose stage owner already has a conversation
- **THEN** that conversation is reopened when closed, or reused when open
- **AND** no additional conversation is created

#### Scenario: Hold the entry when the agent preset is unavailable

- **WHEN** the preparation completes for an agent stage whose preset the host does not offer
- **THEN** the entry is held as defined by Stage entry held while its agent preset is unavailable
- **AND** no conversation of any kind is created by the preparation

#### Scenario: Run action in an agent stage

- **WHEN** the user activates the run action on a card with no conversation whose stage names an agent and answers the worktree question
- **THEN** the preparation creates only the agent's conversation and the instruction is delivered to it
