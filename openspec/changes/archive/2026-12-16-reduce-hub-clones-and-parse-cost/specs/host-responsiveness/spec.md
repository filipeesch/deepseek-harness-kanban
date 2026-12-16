## ADDED Requirements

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
