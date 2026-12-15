## ADDED Requirements

### Requirement: Conversation digest and team file move are declared per role

`get_conversation_digest` SHALL be declared for an agent exactly when `read_conversation` is declared for it and the conversation read port is composed, and for no other agent. `move_team_file` SHALL be declared exactly when `delete_team_file` is declared for it. Neither SHALL join the workflow-architect-only tools. Both SHALL appear in the plugin's list of product tool names so a role allowlist can name them, and no allowlist of a role that lacks `read_conversation` or `delete_team_file` SHALL gain them.

#### Scenario: A role with passive reads receives the digest

- **WHEN** a role allowlist names `read_conversation`
- **THEN** it also names `get_conversation_digest`, and an agent on that role is declared both

#### Scenario: A role without passive reads does not

- **WHEN** an agent runs on a role that is not declared `read_conversation`
- **THEN** `get_conversation_digest` is absent and not dispatchable

#### Scenario: The move tool follows deletion

- **WHEN** an agent is declared `delete_team_file`
- **THEN** it is declared `move_team_file`
- **AND** an agent that is not declared `delete_team_file` is not declared `move_team_file`
