## ADDED Requirements

### Requirement: The conversation digest stays inside the main-thread budget

The synchronous projection of one conversation digest SHALL complete within 50 ms for the 23,556-event reference workload, SHALL NOT grow faster than linearly with the log size, and SHALL be recorded as its own work kind in the diagnostic read. The history read it depends on SHALL stay asynchronous. The budget lane SHALL fail when the digest of the reference log exceeds the budget.

#### Scenario: Digest of the reference log

- **WHEN** the digest of the 23,556-event reference log is projected
- **THEN** the projection completes in under 50 ms
- **AND** the diagnostic read reports it under its own work kind

#### Scenario: Linear growth

- **WHEN** the log doubles in size
- **THEN** the projection time stays within twice the previous time plus a fixed tolerance
