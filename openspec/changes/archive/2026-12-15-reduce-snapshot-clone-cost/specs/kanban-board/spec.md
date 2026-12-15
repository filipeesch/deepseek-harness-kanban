## ADDED Requirements

### Requirement: Snapshot publication cost is independent of Hub size per task
Publishing a board snapshot SHALL NOT copy a Hub's stored state once per task, so its main-thread cost grows with the number of tasks and the size of the published data and not with their product. The published snapshot SHALL keep the same content, ordering, and fields, and publishing it SHALL NOT alter stored Hub state.

#### Scenario: Snapshot with many tasks does not copy Hubs per task
- **WHEN** a snapshot is published for Hubs holding 150 tasks and several megabytes of stored state
- **THEN** no Hub is deep-copied once per task while the snapshot is assembled
- **AND** the snapshot is identical to the snapshot published before this requirement

#### Scenario: Snapshot leaves stored state untouched
- **WHEN** a snapshot is published while the stored Hub state is read-only
- **THEN** the snapshot succeeds and no stored Hub, board, project, or task value is changed

### Requirement: Conversation events do not copy Hub state
Reacting to a conversation event SHALL NOT deep-copy the Hub that owns the conversation's task when the reaction only reads task facts. A caller that needs to keep or change a task SHALL copy only that task, never its Hub, so a burst of events from several task conversations SHALL NOT multiply the cost of a Hub copy.

#### Scenario: Event from a task conversation
- **WHEN** a conversation that belongs to a task emits an event
- **THEN** the task is identified without deep-copying its Hub
- **AND** the task's attention, advance, and held-message behavior is unchanged

#### Scenario: Event from an unrelated conversation
- **WHEN** a conversation that belongs to no task emits an event
- **THEN** no Hub state is copied and no snapshot is published

### Requirement: Scripted summaries in a snapshot stay exact
The scripted execution summaries in a snapshot SHALL reflect the current stored task, its board's saved scripted stage, and whether scripted execution is available on this Host. A summary SHALL change in the next snapshot after any of those inputs changes, and SHALL NOT be recomputed when none changed since the previous snapshot.

#### Scenario: Unchanged inputs reuse the previous summaries
- **WHEN** two snapshots are published and no Hub state changed and scripted availability did not change between them
- **THEN** both snapshots carry identical scripted summaries
- **AND** the second snapshot does not recompute them

#### Scenario: A scripted task changes
- **WHEN** a task's scripted phase, result, hold, parameters, or stage entry changes
- **THEN** the next snapshot carries the updated summary for that task

#### Scenario: The saved stage definition changes
- **WHEN** a board's saved scripted stage definition changes after a task captured an earlier one
- **THEN** the next snapshot reports that task's saved version as changed

#### Scenario: Scripted execution becomes unavailable
- **WHEN** the Host loses or gains scripted execution capability
- **THEN** the next snapshot reports the executing tasks as unavailable or restores their stored phase

### Requirement: Snapshot publication cost is observable
The Host SHALL measure, for diagnosis, how long each published snapshot takes to assemble and how many snapshots it publishes per second, and SHALL make the latest, the maximum, and the count over a recent window available to a test and to a diagnostic read. Measuring SHALL NOT add a copy of Hub state, SHALL NOT change the published snapshot, and SHALL NOT write to storage.

#### Scenario: Measurement under load
- **WHEN** several task conversations emit events concurrently and snapshots are published
- **THEN** the diagnostic read reports the snapshot count and its latest and maximum assembly duration for the recent window

#### Scenario: Measurement leaves the snapshot unchanged
- **WHEN** measurement is enabled
- **THEN** the published snapshot has the same content as when it is disabled