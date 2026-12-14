# Spec Delta

## MODIFIED Requirements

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
