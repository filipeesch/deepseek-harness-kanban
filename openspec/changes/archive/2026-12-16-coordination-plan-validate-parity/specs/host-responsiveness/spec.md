# Spec Delta

## MODIFIED Requirements

### Requirement: Plugin main-thread runs stay below the budget under a large coordination plan
With an active coordination plan of at least 40 members and six or more active conversations, no main-thread run attributed to the plugin SHALL reach 100 ms, and the event-loop delay p99 of every 10-second window SHALL stay below 50 ms. The deterministic budget lane SHALL include a scenario with a 45-member active plan and fail when a Hub copy, or a run of 50 ms or more, appears in the coordination pass. The lane SHALL also include a 100-member plan with chained gates and fail when computing its validation, critical path, and width copies a Hub or takes 50 ms or more of synchronous work.

#### Scenario: Profile of the running Host
- **WHEN** the running Host is profiled for 120 seconds at 1 ms sampling with a coordination plan of at least 40 members active
- **THEN** no run attributed to the plugin reaches 100 ms
- **AND** copies of Hubs under plugin frames are below 0.3% of the window

#### Scenario: Critical path of a 100-member plan
- **WHEN** the validation of a plan of 100 members whose gates form a chain is computed over a Hub of 250 tasks
- **THEN** no Hub is copied and the synchronous work stays under 50 ms
