# Spec Delta

## ADDED Requirements

### Requirement: Declared transitions come from the conversation that owns the stage

The `set_next_transition` declaration SHALL state that a conversation that does not own the task's current stage keeps answering normally and declares a transition only when the user or the owning conversation explicitly asks. This is guidance only: the plugin SHALL NOT refuse the declaration for that reason, and the advance rules that arm only on the owning conversation's completed turn SHALL be unchanged.

#### Scenario: Describe the non-owner rule

- **WHEN** the `set_next_transition` declaration is read by an agent
- **THEN** it states that a conversation that does not own the current stage declares a transition only on an explicit request from the user or the owning conversation

#### Scenario: Do not refuse a non-owner's declaration

- **WHEN** a conversation that does not own the current stage declares a configured transition with a reason
- **THEN** the declaration is recorded under the existing rules
- **AND** no task advance is armed by that conversation's own completed turn
