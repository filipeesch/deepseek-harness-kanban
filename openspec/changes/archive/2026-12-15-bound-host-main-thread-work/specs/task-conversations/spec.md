# task-conversations Delta

## ADDED Requirements

### Requirement: Reading a conversation has a bounded cost per page
`read_conversation` SHALL return each page in time that does not grow quadratically with the log length: a log of 23,556 events SHALL be projected in under 100 ms of plugin work. Pages of one read that share the same observation cut SHALL reuse one projection while the log has not changed, and a log that changed SHALL be projected again. Page content, order, cursors, record identities, truncation, continuations, and refusals SHALL be unchanged.

#### Scenario: Paging through one conversation
- **WHEN** a caller reads the newest page and then successive older pages with the returned cursors while the log does not change
- **THEN** the log is projected once for those pages
- **AND** every page equals the page the previous implementation returned

#### Scenario: The log changes between pages
- **WHEN** an event is appended to the conversation between two pages
- **THEN** a continuation page still reads the log at its cursor cut, and a read without a cursor includes the appended event

#### Scenario: Unauthorized read
- **WHEN** the target is not authorized
- **THEN** it is refused before any history is read and nothing is cached for it

### Requirement: Repeated reads by one caller are capped and counted
The Host SHALL count `read_conversation` calls per caller conversation and per target conversation, and SHALL refuse with an explicit, non-sensitive error when one caller conversation makes more than 60 page reads in 60 seconds. A refusal SHALL NOT start a history read. The counters SHALL be available to the diagnostic read and SHALL keep a bounded memory footprint. The cap SHALL be enforced even when measurement is disabled; only the counters are gated by that setting.

#### Scenario: Runaway paging
- **WHEN** one conversation makes a 61st page read within 60 seconds
- **THEN** the call is refused with guidance and no history is read

#### Scenario: Normal use
- **WHEN** a conversation reads a few pages of one or several targets
- **THEN** every read is served

#### Scenario: Diagnosis
- **WHEN** the diagnostic read is requested
- **THEN** it reports the number of reads per caller and per target for the recent window

### Requirement: Whole-record recovery is exempt from the page cap and separately bounded
Reads that recover one record with `record_seq` SHALL NOT count against the 60 page-read allowance; they SHALL be bounded by a separate cap of 2,000 recovery reads per caller per 60 seconds and refused with an explicit guidance error before any history read when exceeded. They remain authorized, are counted for the diagnostic, and SHALL complete even after the page-read allowance is exhausted so a long record can always be recovered whole.

#### Scenario: Whole-record recovery under the cap
- **WHEN** a caller whose recent page reads already reached the allowance reads one long record fragment by fragment with `record_seq` within 60 seconds
- **THEN** every fragment read is served without `READ_RATE_LIMITED`
- **AND** the concatenated fragments remain the complete record
- **AND** the recovery reads neither refuse nor extend the page-read allowance

#### Scenario: Runaway record recovery
- **WHEN** one caller makes a 2,001st record-recovery read within 60 seconds
- **THEN** the call is refused with guidance and no history is read

### Requirement: Agent guidance reads the newest page and does not page the whole history
The preset guidance and the user documentation for `read_conversation` SHALL direct agents to read the newest page, to use a larger `limit` instead of repeated paging when they need recent context, to page backward only to locate one specific record, and never to loop over the full history.

#### Scenario: Guidance present
- **WHEN** the shipped presets and the agent-tools documentation are read
- **THEN** each states that rule