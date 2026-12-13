# Drawer Sidebar Panel Delta

## MODIFIED Requirements

### Requirement: The drawer hosts the right Sidebar panel beside the active conversation

In the Conversations section, the drawer SHALL render the host's public embedded right Sidebar panel for the active root conversation, beside the embedded conversation window and on the right of it. The occurrence SHALL take its Session from the retained Session area that already wraps the conversation window, and the drawer SHALL NOT pass an independent Session identity to it. The panel SHALL present that Session's tabs and its active tab body. The panel SHALL NOT appear in the Info, Git, Notes, Coordination plan, Entry gates, or History sections, while the transient subagent peek is presented, while the first-conversation creation surface is presented, or when the task has no open conversation.

#### Scenario: Show the panel beside the active conversation

- **WHEN** the user opens a task conversation whose Session's panel is expanded
- **THEN** the drawer shows the embedded conversation window with the right Sidebar panel beside it
- **AND** the panel shows that Session's tabs and the active tab's body

#### Scenario: Follow the active conversation tab

- **WHEN** the user switches between the task's open conversations
- **THEN** the panel shows the panel state of the newly active Session
- **AND** a Session that never expanded its panel presents the conversation without a panel

#### Scenario: Keep the panel out of the other sections

- **WHEN** the user opens the Info, Git, Notes, Coordination plan, Entry gates, or History section
- **THEN** the right Sidebar panel is not shown

#### Scenario: Keep the panel out of transient surfaces

- **WHEN** the drawer presents the transient subagent peek or the first-conversation creation surface
- **THEN** the right Sidebar panel is not shown
- **AND** the drawer does not write the descendant's or the new conversation's panel state

#### Scenario: No panel without an open conversation

- **WHEN** the task has no open conversation
- **THEN** the drawer presents its conversation creation surface without a right Sidebar panel
