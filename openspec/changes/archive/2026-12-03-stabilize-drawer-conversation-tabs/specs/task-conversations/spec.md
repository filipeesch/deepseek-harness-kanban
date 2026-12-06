# Spec Delta

## ADDED Requirements

### Requirement: Stable conversation tab selection in the task drawer

The drawer SHALL select an open conversation on the first mouse or keyboard activation. While the selected conversation remains open, a task refresh, activity update, stage change, or arrival of another conversation, including a stage agent's conversation, SHALL NOT change the selected tab, replace its displayed native conversation or draft, or move focus on its own. Switching tabs SHALL NOT interrupt execution in the conversation the user left. A delayed navigation or conversation action SHALL NOT override a more recent explicit selection in the drawer or retarget a drawer opened after that action began. Intentional navigation, including navigation owned by the drawer, SHALL remain available. If the selected conversation closes or no valid selection exists, the drawer SHALL retain its existing fallback and explicit-selection-required behavior.

#### Scenario: First switch away from the running stage conversation

- **GIVEN** a task has two open conversations and the drawer is reopened on the second tab, which is the stage agent's conversation and is streaming
- **WHEN** the person selects the first tab once
- **THEN** the first tab and its native conversation remain selected across subsequent status updates without a second selection
- **AND** the second conversation continues its turn

#### Scenario: Preserve the selection during a stage change

- **GIVEN** the person selected an open conversation by mouse or keyboard and has an unsent draft in that conversation
- **WHEN** the task changes stage and a different stage agent's tab is already open or arrives later
- **THEN** the drawer keeps the selected tab, its native conversation, and its draft
- **AND** the update does not move focus
- **AND** the person can select the stage agent's tab explicitly

#### Scenario: Ignore a stale selection outcome

- **WHEN** a delayed navigation or conversation action completes after the person selected a different open conversation
- **THEN** the completion does not change the newer selection or its focus
- **AND** a later intentional navigation can still select its target

#### Scenario: The selected tab is no longer open

- **WHEN** the current tab closes
- **THEN** the drawer selects an available tab or shows the existing empty state if no tab remains open

### Requirement: Agent execution indicator on each open conversation tab

Each open conversation tab SHALL independently show a decorative 9 px open running ring immediately after its title and before existing attention dots while that conversation owns a running agent turn or running native subagent. The ring SHALL be available on selected and inactive tabs, SHALL use the Kanban running accent and a subtle pulse with at least 3:1 contrast against the tab background throughout the pulse, and SHALL remain fully visible and static when animation is unavailable or reduced motion is requested. Jobs, schedules, scripts, queued prompts, pending questions, and task-level activity alone SHALL NOT show a ring on a tab. Each ring SHALL clear when its conversation no longer owns agent execution. Existing attention indicators, read acknowledgment, and the aggregate Conversations section indicator SHALL remain unchanged.

The tab SHALL expose **Agent running** in its accessible status and hover text alongside applicable attention facts. The ring SHALL NOT add a separate focus target or announce each update. At narrow widths and with long titles, the title and indicators SHALL scroll together; keyboard selection SHALL bring the focused tab into view with visible focus. The active underline, close action, closed-conversation menu, and plus action SHALL retain their behavior. The plus action SHALL remain outside the tab scroller.

#### Scenario: Concurrent execution is scoped to the owning tabs

- **GIVEN** the selected conversation has an active turn and an inactive conversation's owned subagent is still running after its parent turn ends
- **WHEN** the drawer shows the open tabs
- **THEN** both tabs show a running ring and expose Agent running in their accessible status and hover text
- **AND** an idle conversation shows no running ring
- **WHEN** the first conversation settles but the second still owns execution
- **THEN** only the second conversation retains its ring

#### Scenario: Background activity does not masquerade as execution

- **WHEN** a conversation has no executing agent but has an unsettled background job, scheduled work, queued prompt, or pending question, or the task has unrelated activity
- **THEN** that conversation's tab shows no running ring
- **AND** existing status indicators, including the aggregate Conversations indicator, keep their current behavior

#### Scenario: A running ring does not replace an attention indicator

- **WHEN** the tab has both running and applicable attention facts
- **THEN** the ring and existing attention dots render independently in that order
- **AND** the accessible and hover status conveys both execution and the applicable attention facts
- **AND** an inactive conversation's unread marker is not cleared by observing updates in the drawer

#### Scenario: Narrow tab strip with reduced motion

- **GIVEN** the drawer has long conversation titles, more tabs than fit, at least one running tab, and a closed-conversation menu
- **WHEN** the person navigates by keyboard with reduced motion enabled
- **THEN** the newly focused tab scrolls into view with visible focus and its title and indicators intact
- **AND** the running ring remains static and fully visible
- **AND** the menu, active close action, and plus action remain available
