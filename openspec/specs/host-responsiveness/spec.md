# Host Responsiveness Specification

## Purpose

Keeps the plugin's synchronous work on the Host main thread short, and makes a regression visible without a manual profile.

## Requirements

### Requirement: Synchronous plugin work stays inside a main-thread budget
Each synchronous slice of plugin work on the Host main thread (one question-projection event or one transcript projection) SHALL complete within 50 ms for the reference workload and SHALL NOT grow faster than linearly with log size. The reference workload is a deterministic 23,556-event log with the proportions of the measured real log, read while several other conversations are active. Event-loop delay p99 is the blocking signal for the Host.

#### Scenario: Projecting a large conversation
- **WHEN** the transcript of a conversation whose log holds 23,556 events is projected
- **THEN** the projection completes in under 100 ms
- **AND** the baseline before this requirement was 4,883 ms for the same event count

#### Scenario: Applying one live event
- **WHEN** one event is applied to a conversation whose log already holds 23,556 events
- **THEN** the application completes in under 2 ms on average and under 50 ms at its worst

#### Scenario: A page of a long conversation does not stall the Host
- **WHEN** a caller reads page after page of a 23.5k-event conversation
- **THEN** no synchronous slice of plugin work in that period exceeds the budget
- **AND** other conversations keep receiving their events and snapshots between pages

### Requirement: Wall-clock work durations are recorded separately from blocking slices
Snapshot assembly, process-table sweeps, and conversation-facts reads SHALL record their wall-clock duration over the whole operation, including awaited storage, child-process, or host-service work. A breach of the 50 ms threshold on those kinds includes waiting time and is not proof of main-thread blocking; the synchronous kinds are question-apply and transcript-project.

#### Scenario: Awaiting work does not look like a blocking slice
- **WHEN** a snapshot assembly, process-table sweep, or facts read waits longer than 50 ms for storage, a child process, or a host service
- **THEN** its recorded duration is wall time and does not by itself prove main-thread blocking

### Requirement: A snapshot does not repeat work that its inputs did not change
Assembling a snapshot SHALL NOT recompute the sharing signature when the repository has not changed since the previous snapshot, SHALL NOT wait for or run Google Drive discovery, and SHALL present the most recent discovery result while a refresh runs in the background. The published snapshot content SHALL be identical to the content published before this requirement, and a refresh that finishes SHALL be published.

#### Scenario: Unchanged repository
- **WHEN** two snapshots are assembled and the repository did not change between them
- **THEN** the second snapshot does not hash the workflow documents again

#### Scenario: Changed repository
- **WHEN** a board's workflow document changes
- **THEN** the next snapshot reflects it

#### Scenario: Stale Drive discovery
- **WHEN** a snapshot is assembled while the last Drive discovery result is older than its cache lifetime
- **THEN** the snapshot is assembled from the last result without waiting
- **AND** a refresh starts in the background and its result is published when it completes

### Requirement: Process-table sweeps do not block the Host
Scanning the process table to prove ownership of scripted processes SHALL NOT block the Host main thread while the operating system lists processes. Ownership proof, exclusions, timeouts, and the result of a sweep SHALL be unchanged.

#### Scenario: A sweep runs while other work is pending
- **WHEN** a sweep scans the process table
- **THEN** timers and conversation events are processed during the scan

#### Scenario: A stalled process listing
- **WHEN** the process listing does not finish within its timeout
- **THEN** the sweep fails the proof as before and the Host stays responsive

### Requirement: Event-loop delay and work duration are observable
The Host SHALL record event-loop delay (at least the 99th percentile and the maximum over a recent window) and, for each kind of plugin work named in the budget, the count and the latest, maximum, and 95th-percentile duration over the same window. It SHALL expose them in the existing diagnostic read beside the snapshot metrics. Recording SHALL NOT copy Hub or conversation state, SHALL NOT write to storage, SHALL NOT change any published value, and SHALL keep a bounded memory footprint.

#### Scenario: Diagnostic read under load
- **WHEN** several conversations emit events while a conversation is read
- **THEN** the diagnostic read reports event-loop delay and, for each kind of work, its count, latest, maximum, and 95th-percentile duration for the recent window

#### Scenario: Budget breach is visible
- **WHEN** one unit of plugin work exceeds the 50 ms budget
- **THEN** the diagnostic read reports it in that kind's maximum and counts the breach

#### Scenario: Measurement disabled
- **WHEN** measurement is disabled
- **THEN** no sample is kept and every published value is unchanged

### Requirement: The budget is enforced by a deterministic lane
The repository SHALL include a lane that builds the 23,556-event reference log deterministically (no model, no network, no owner data), runs it with several active conversations, and fails when projecting the log reaches 100 ms, when applying one event averages 2 ms or more, or when the corrected projection differs from the previous algorithm on the same log. The lane SHALL be part of `pnpm run check`.

#### Scenario: Regression introduced
- **WHEN** a change makes the projection of the reference log take 100 ms or more
- **THEN** the lane fails

#### Scenario: Result equivalence
- **WHEN** the lane projects the reference log with the corrected and the previous algorithm
- **THEN** the rounds and the transcript records are identical

### Requirement: The conversation digest stays inside the main-thread budget

The synchronous projection of one conversation digest SHALL complete within 50 ms for the 23,556-event reference workload, SHALL NOT grow faster than linearly with the log size, and SHALL be recorded as its own work kind in the diagnostic read. The history read it depends on SHALL stay asynchronous. The budget lane SHALL fail when the digest of the reference log exceeds the budget.

#### Scenario: Digest of the reference log

- **WHEN** the digest of the 23,556-event reference log is projected
- **THEN** the projection completes in under 50 ms
- **AND** the diagnostic read reports it under its own work kind

#### Scenario: Linear growth

- **WHEN** the log doubles in size
- **THEN** the projection time stays within twice the previous time plus a fixed tolerance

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
With an active coordination plan of at least 40 members and six or more active conversations, no main-thread run attributed to the plugin SHALL reach 100 ms, and the event-loop delay p99 of every 10-second window SHALL stay below 50 ms. The deterministic budget lane SHALL include a scenario with a 45-member active plan and fail when a Hub copy, or a run of 50 ms or more, appears in the coordination pass. The lane SHALL also include a 100-member plan with chained gates and fail when computing its validation, critical path, and width copies a Hub or takes 50 ms or more of synchronous work.

#### Scenario: Profile of the running Host
- **WHEN** the running Host is profiled for 120 seconds at 1 ms sampling with a coordination plan of at least 40 members active
- **THEN** no run attributed to the plugin reaches 100 ms
- **AND** copies of Hubs under plugin frames are below 0.3% of the window

#### Scenario: Critical path of a 100-member plan
- **WHEN** the validation of a plan of 100 members whose gates form a chain is computed over a Hub of 250 tasks
- **THEN** no Hub is copied and the synchronous work stays under 50 ms

### Requirement: Plugin memory retention is bounded and measurable
The plugin SHALL NOT retain a disposed agent or its conversation through its own bookkeeping, and the durable and in-memory question state SHALL stay bounded by the events that determine a question round. A full heap snapshot of the running Host under comparable load SHALL attribute less than 50 MB to the Hub-skill service and less than 40 MB to the question projection table. Evidence (load, date, method) SHALL be recorded outside the repository.

#### Scenario: Hub-skill service after many conversations
- **WHEN** many agents are mounted and disposed during the life of the Host
- **THEN** the Hub-skill service holds an entry only for each live agent

#### Scenario: Heap snapshot after the change
- **WHEN** a full heap snapshot is taken under comparable load
- **THEN** the Hub-skill service retains less than 50 MB and the question projection table less than 40 MB

### Requirement: Task lookups that only read do not copy a Hub
A path that resolves a task by identifier and only reads it, or only needs its Hub identifier, SHALL read the stored state without copying a Hub, board, project, or task, and SHALL produce the same values as before. A path that mutates the located task, or keeps it across a commit, SHALL receive a detached copy that later commits do not change.

#### Scenario: Worktree default for a card
- **WHEN** the default worktree name and path of a card are derived in a repository of 150 tasks
- **THEN** no Hub is copied, and the derived branch and path equal those of the previous behavior

#### Scenario: Worktree coordinator reads and transactions
- **WHEN** the worktree coordinator reads a card's state or opens a transaction on its Hub
- **THEN** no Hub is copied outside the transaction's own working copy

#### Scenario: Stage instruction admission and scripted routing
- **WHEN** a stage instruction is admitted or a scripted result is routed
- **THEN** the checks that read the card make no Hub copy, and a card whose context changed during an await is still refused

#### Scenario: Read-only state cannot be written through a read
- **WHEN** the stored state is frozen and these paths run
- **THEN** no path writes through a value it read

#### Scenario: Detached copy where a caller mutates or keeps the card
- **WHEN** a caller asks for a card it will mutate or keep across a commit
- **THEN** it receives a detached copy, and changing the copy leaves the stored Hub unchanged

### Requirement: The snapshot does not copy the Hubs it publishes
Assembling the public snapshot state SHALL NOT copy a Hub as a whole, and SHALL publish the same content as before, without the private scripted control of any task. Reading the sharing views SHALL NOT copy a Hub.

#### Scenario: Snapshot of a large repository
- **WHEN** the snapshot state is assembled for a repository of 150 tasks, some with scripted control
- **THEN** no Hub is copied
- **AND** the published state equals the previous one, and no published task carries its scripted control

#### Scenario: Stored state is not changed by assembling
- **WHEN** the snapshot state is assembled while the stored state is frozen
- **THEN** the assembly does not write through any stored value and the stored tasks keep their scripted control

#### Scenario: Sharing views
- **WHEN** the sharing views of every Hub are read
- **THEN** no Hub is copied, and the views equal those of the previous behavior

### Requirement: A Hub write copies the Hub once
Persisting a Hub SHALL copy it once, at the boundary between the repository's in-memory state and the record handed to storage, and SHALL keep the stored record unchanged by any later change to the repository's state.

#### Scenario: One copy per write
- **WHEN** a transaction commits on a Hub
- **THEN** the write makes one copy of the Hub for persistence, not counting the transaction's working copy

#### Scenario: A later change does not alter the stored record
- **WHEN** the repository's state of a Hub changes after its record was saved
- **THEN** the saved record keeps its previous content

#### Scenario: Failed write
- **WHEN** storage rejects the write
- **THEN** the repository keeps its previous state and reports the failure as before

### Requirement: A workflow document is not parsed again for an unchanged text
Parsing a Hub SHALL reuse the derived result of a workflow document whose text it already parsed, SHALL produce the same Hub state and the same errors as parsing without reuse, and SHALL NOT share a mutable parsed object between callers. The reused results SHALL be bounded in memory.

#### Scenario: Repeated Hub parse
- **WHEN** the same Hub with several boards is parsed twice
- **THEN** each distinct workflow text is parsed at most once for the whole sequence

#### Scenario: Invalid document
- **WHEN** a Hub whose board holds an invalid workflow text is parsed twice
- **THEN** both parses report the same error

#### Scenario: Changed text
- **WHEN** a board's workflow text changes
- **THEN** the new text is parsed and the previous result is not used

#### Scenario: Callers cannot alter a reused result
- **WHEN** a caller changes the workflow object it received from parsing
- **THEN** a later parse of the same text returns the unchanged result

#### Scenario: Bounded memory
- **WHEN** more distinct workflow texts are parsed than the cache holds
- **THEN** the cache holds no more than its bound and every parse still returns the correct result

### Requirement: Copy and parse regressions are judged by counts and CPU time
The deterministic budget lane SHALL fail when a Hub copy, a task copy, or a repeated parse returns to the paths above, counted per operation over a repository of 150 tasks, and SHALL NOT rely on elapsed time. A profile of the running Host, when one is taken, SHALL be compared by the plugin's CPU time and by counts of calls, and the load average SHALL be recorded with it.

#### Scenario: Guard detects a reintroduced copy
- **WHEN** a Hub copy is reintroduced in one of the guarded paths
- **THEN** the lane fails and names the path

#### Scenario: Elapsed time is not the criterion
- **WHEN** the lane runs on a loaded machine
- **THEN** its verdict depends on counts of copies and parses only
