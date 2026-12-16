## ADDED Requirements

### Requirement: The durable question projection stores only what determines a round
The durable record of a conversation's question projection SHALL NOT keep a call or nested-call event of an ended turn that no stored page refers to, and a conversation with nothing left to store SHALL have no record. Compaction SHALL NOT change any round, revision, completeness, dismissal, or pending user work.

#### Scenario: Compacted record gives the same rounds
- **WHEN** a record is compacted and loaded again
- **THEN** its rounds, revision states, completeness, and dismissals equal those of the full record

#### Scenario: Calls without pages are not stored
- **WHEN** a conversation's finished turns contain only calls that never produced a question page
- **THEN** the stored record holds no call events for those turns
- **AND** the conversation has no record when nothing else needs storing

#### Scenario: Replay reconstructs the same state
- **WHEN** the conversation's history is replayed into an index loaded from a compacted record
- **THEN** the resulting state equals the state from the full record

#### Scenario: A call in flight is kept
- **WHEN** a turn has not ended and a call of that turn is recorded
- **THEN** the stored record keeps the call

#### Scenario: Revision evidence is kept whole
- **WHEN** a record contains a revision request
- **THEN** none of its call events are dropped

#### Scenario: Existing records are compacted without risk
- **WHEN** the Host starts with records written before this requirement
- **THEN** each record is rewritten compactly in the background, one at a time, and a failed rewrite keeps the original record

#### Scenario: Task deletion still removes the state
- **WHEN** a task is deleted
- **THEN** the projection and the drafts of its conversations are removed as before