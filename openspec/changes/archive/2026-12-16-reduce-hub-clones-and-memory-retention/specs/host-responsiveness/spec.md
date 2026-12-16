## ADDED Requirements

### Requirement: Hot read paths do not copy a Hub
The agent execution guards, the coordination wake and halt pass, and the per-conversation lookups of the plugin SHALL read stored Hub state without copying a Hub, board, project, or task, and SHALL publish the same values as before.

#### Scenario: Agent step and model request
- **WHEN** an agent of a task conversation starts a step and then requests the model, while the repository holds 150 tasks
- **THEN** the plugin makes no copy of a Hub on that path
- **AND** a task with a directory operation in progress is still rejected

#### Scenario: Coordination pass with a large active plan
- **WHEN** a coordination pass runs for an active plan with 45 members in a Hub of 150 tasks
- **THEN** the pass makes no copy of a Hub while it reads members and checks their pending user work
- **AND** a member with pending user work is still never woken

#### Scenario: Read-only state cannot be written through a read
- **WHEN** the stored state is frozen and the hot paths run
- **THEN** no path writes through a value it read

#### Scenario: Context and eligibility reads
- **WHEN** a task conversation's context is resolved or the Hub-skill eligibility facts are read after a repository change
- **THEN** no Hub is copied and the resolved values equal those of the previous behavior

#### Scenario: Writes keep their transaction
- **WHEN** a path changes a Hub
- **THEN** it does so through a transaction that works on its own copy

#### Scenario: Detached copy where a caller keeps the value
- **WHEN** a caller asks for a task it will keep across a commit or modify
- **THEN** it receives a detached copy that later commits do not change

### Requirement: Plugin main-thread runs stay below the budget under a large coordination plan
With an active coordination plan of at least 40 members and six or more active conversations, no main-thread run attributed to the plugin SHALL reach 100 ms, and the event-loop delay p99 of every 10-second window SHALL stay below 50 ms. The deterministic budget lane SHALL include a scenario with a 45-member active plan and fail when a Hub copy, or a run of 50 ms or more, appears in the coordination pass.

#### Scenario: Profile of the running Host
- **WHEN** the running Host is profiled for 120 seconds at 1 ms sampling with a coordination plan of at least 40 members active
- **THEN** no run attributed to the plugin reaches 100 ms
- **AND** copies of Hubs under plugin frames are below 0.3% of the window

### Requirement: Plugin memory retention is bounded and measurable
The plugin SHALL NOT retain a disposed agent or its conversation through its own bookkeeping, and the durable and in-memory question state SHALL stay bounded by the events that determine a question round. A full heap snapshot of the running Host under comparable load SHALL attribute less than 50 MB to the Hub-skill service and less than 40 MB to the question projection table. Evidence (load, date, method) SHALL be recorded outside the repository.

#### Scenario: Hub-skill service after many conversations
- **WHEN** many agents are mounted and disposed during the life of the Host
- **THEN** the Hub-skill service holds an entry only for each live agent

#### Scenario: Heap snapshot after the change
- **WHEN** a full heap snapshot is taken under comparable load
- **THEN** the Hub-skill service retains less than 50 MB and the question projection table less than 40 MB