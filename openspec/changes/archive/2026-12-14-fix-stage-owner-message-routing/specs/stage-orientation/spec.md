# Spec Delta

## ADDED Requirements

### Requirement: A stage notice names the owning conversation to a conversation that does not own the stage

When a stage notice is injected into a task conversation that does not own the task's current stage, it SHALL state as a fact which conversation owns the stage: the declared agent's conversation, or the main conversation. For an agent stage it SHALL NOT say that the entry instruction has not been sent in that conversation. The notice for the owning conversation and the orientation block SHALL be unchanged.

#### Scenario: Name the owner of an agent stage to another conversation

- **WHEN** a task enters an instructed stage that names an agent and another conversation of the task receives its stage notice
- **THEN** the notice names that agent's conversation as the owner of the stage
- **AND** it does not state that the entry instruction was not sent in the receiving conversation

#### Scenario: Name the main conversation as owner

- **WHEN** a task enters a stage that names no agent and an agent conversation of the task receives its stage notice
- **THEN** the notice names the main conversation as the owner of the stage

#### Scenario: Leave the owner's notice unchanged

- **WHEN** the conversation that owns the stage receives its stage notice
- **THEN** the notice carries no ownership sentence and keeps its existing status text

#### Scenario: Keep the receiving conversation usable

- **WHEN** a conversation that does not own the stage receives the notice
- **THEN** the conversation remains open and able to answer messages and user input
- **AND** the notice does not block it or change the task's stage
