## ADDED Requirements

### Requirement: Releasing a conversation leaves no Hub-skill state behind
When a conversation's agent is disposed, the Hub-skill service SHALL drop every record it keeps for that agent, regardless of whether the mount was already torn down by its own scope before the release arrived, and SHALL NOT keep the agent reachable. A mount that is released twice, or released before it finished mounting, SHALL leave the service empty and SHALL NOT report an error.

#### Scenario: Release before mount cleanup
- **WHEN** an agent is released and then its scope is disposed
- **THEN** the service holds no record for that agent

#### Scenario: Mount cleanup before release
- **WHEN** an agent's scope is disposed and then the agent is released
- **THEN** the service holds no record for that agent and the agent is not retained by the service

#### Scenario: Repeated release
- **WHEN** the same agent is released twice
- **THEN** the second release is a no-op without an error
