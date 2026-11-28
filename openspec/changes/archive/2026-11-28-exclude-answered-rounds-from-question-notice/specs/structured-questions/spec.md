# Spec Delta

## MODIFIED Requirements

### Requirement: The agent is told which question rounds are open

Before an agent step in a conversation with unresolved question rounds, the host SHALL present the agent a notice naming the rounds and their questions so the agent can avoid repeating them. The notice SHALL name at most five rounds and SHALL be bounded in characters.

The notice SHALL exclude every round answered by a form submission delivered in that step, even if its retirement has not yet been recorded. This rule SHALL apply in task conversations and ordinary chats, regardless of whether the reply carries attachments. The host SHALL omit the notice entirely when no unresolved round remains eligible, rather than showing or recording an empty notice. An ordinary composer message SHALL NOT by itself exclude a round, even if its text resembles a submitted answer.

The notice SHALL be informational: it SHALL NOT block a tool call, retire a round, change a round's answered or dismissed state, or count as the person's reply. When delivered, the notice SHALL be recorded as a host context message with its own source, never as a message from the person, and SHALL NOT create a question page.

#### Scenario: Name the open rounds

- **WHEN** the agent starts a step while two question rounds are unresolved and the step contains no form answer for either
- **THEN** the notice names both rounds and their questions

#### Scenario: No notice without open rounds

- **WHEN** the agent starts a step in a conversation whose rounds are all answered or dismissed
- **THEN** no open-round notice is presented

#### Scenario: Answer the only open round

- **WHEN** the agent receives a form submission for the conversation's only open round and retirement has not yet been recorded
- **THEN** the agent receives the reply without an open-round notice
- **AND** the transcript records no open-round notice for that step

#### Scenario: Answer one of several open rounds

- **WHEN** the agent receives a form submission, with or without attachments, while other rounds in the same conversation are still open
- **THEN** the notice describes only the other open rounds, subject to the existing limits
- **AND** the answer and its attachments are delivered as one ordinary reply
- **AND** the other rounds remain open with their drafts unchanged

#### Scenario: A failed submission does not suppress a reminder

- **WHEN** a form submission fails admission and the person later sends an ordinary composer message while the round remains open
- **THEN** the round remains eligible for the notice and its draft is available for retry

#### Scenario: The notice is not an answer

- **WHEN** the notice is delivered to the agent
- **THEN** the conversation records it as a host context message with the notice source
- **AND** the question projection does not count it as the person's reply
- **AND** no round is retired or dismissed because of it
- **AND** it creates no question page
