# structured-questions Delta

## ADDED Requirements

### Requirement: The question projection has a bounded cost per event and per replay
Building the question rounds of a conversation SHALL cost time that grows at most linearly with the number of events in its log, and a replayed log SHALL be admitted with one projection build for the batch. Applying an event that cannot change a round SHALL NOT rebuild the rounds. The rounds and the persisted projection SHALL equal those the previous per-event algorithm produced for the same events.

#### Scenario: Replay equals per-event application
- **WHEN** a log is admitted as one batch and, separately, one event at a time in log order
- **THEN** both produce identical rounds and an identical serialized projection

#### Scenario: Events that cannot change a round
- **WHEN** a tool call, nested call start, human message, or turn start arrives after every event already admitted
- **THEN** the rounds are unchanged, no round rebuild is performed, and the event is still admitted and persisted

#### Scenario: A feed sees every change of the rounds
- **WHEN** a conversation's rounds change, by any event, revision, dismissal, or rollback
- **THEN** a followed question feed publishes the new rounds, and it publishes no frame for an event that left them unchanged

#### Scenario: Events that can change a round
- **WHEN** a question page result, a revision, a revision request, a turn end, a dismissal, or an event older than one already admitted arrives
- **THEN** the rounds are rebuilt and equal the rounds a full rebuild would produce

#### Scenario: Large conversation
- **WHEN** a log of 23,556 events with 7,885 admitted projection events is replayed
- **THEN** the replay completes in under 100 ms
- **AND** the baseline before this requirement was 4,883 ms
