## ADDED Requirements

### Requirement: Revision summaries name the stages they changed

The summary of a revision recorded after this change SHALL name the stages it added, removed, and changed, each up to five by stage identifier in workflow order, followed by the count of the rest. The summary SHALL still state a layout, group, workflow-setting, or decision change, and SHALL keep its existing wording when no stage changed. Revisions recorded earlier SHALL be listed with the summary they were stored with, and the stored summary format SHALL NOT change.

#### Scenario: Name two changed stages

- **WHEN** a write changes the instructions of two stages
- **THEN** the new revision's summary names both stages

#### Scenario: Count the rest

- **WHEN** a write changes seven stages
- **THEN** the summary names five and states that two more changed

#### Scenario: Keep older summaries

- **WHEN** revisions recorded before this change are listed
- **THEN** each shows its stored summary unchanged
