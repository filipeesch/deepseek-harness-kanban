## ADDED Requirements

### Requirement: Opt-in automatic start per gate
A gate SHALL carry an optional `autoStart` attribute that defaults to off. While its plan is active, the host SHALL start a member whose `autoStart` gate has every milestone proven by admitting the member's already configured route to the gate's destination, without a source turn, auto mode, a client, or a coordinator agent. A gate without `autoStart` SHALL only guard entries, and a draft or stopped plan SHALL start nothing.

#### Scenario: Start a member when its milestones are proven
- **GIVEN** an active plan whose gate for a backlog card names a configured destination, has `autoStart` on, and has all milestones proven
- **WHEN** the host reconciles the plan
- **THEN** the card has exactly one destination entry, exactly one release recording the plan revision and paragraph, and exactly one agent delivery
- **AND** no source turn, auto mode, or board client was required

#### Scenario: Gate without opt-in keeps guarding
- **GIVEN** a gate with all milestones proven and no `autoStart`
- **WHEN** the host reconciles the plan
- **THEN** the member has zero destination entries and zero sends until someone authorizes the entry

#### Scenario: Plan not active
- **WHEN** the plan is a draft or stopped, or a milestone is reached while it is stopped
- **THEN** no member starts
- **AND** Start of the reviewed revision starts the eligible members within the in-progress limit

#### Scenario: Not startable right now
- **GIVEN** a satisfied `autoStart` gate whose member is in a stage with no direct allowed route to the destination, or in a decision or scripted stage
- **WHEN** the host reconciles the plan
- **THEN** the member does not move and the gate stays a guard
- **AND** the plan reports it as not startable now, not as an error, and starts it if the member later reaches an eligible source stage

#### Scenario: Busy or paused member
- **WHEN** the member has an operation, a pending or held transition, a pending question or approval, a running turn, a pause set by pause_task, or its project is relocating
- **THEN** it is not started and its gate remains visibly pending

#### Scenario: No duplicate start
- **WHEN** the host restarts between deciding and committing a start, or two reconciliations run concurrently
- **THEN** the member has exactly one destination entry and one release
- **AND** an admission that loses a race with a manual or Manager move is dropped without error or a second entry

#### Scenario: Entry without an agent turn
- **WHEN** the started destination designates no agent turn
- **THEN** the paragraph is recorded with a no-turn outcome and never becomes script input

### Requirement: Per-plan in-progress limit
A plan SHALL have a `maxInProgress` limit, an integer from 1 to 20 whose effective default is 6, frozen with each activated revision. The host SHALL start a member automatically only while the in-progress count is below the limit, evaluated in the same durable transaction that admits the start. The limit SHALL NOT block or move starts made by a person, the Manager, or an agent.

#### Scenario: Limit one with three ready gates
- **GIVEN** a limit of 1 and three satisfied `autoStart` gates for backlog members
- **WHEN** the host reconciles the plan
- **THEN** exactly one member starts and the in-progress count never exceeds 1 at any committed state
- **AND** when that member reaches a terminal stage, the next in queue order starts in the same reconciliation

#### Scenario: Count already above the limit
- **GIVEN** more members in progress than the limit, started by other actors
- **WHEN** the host reconciles the plan
- **THEN** no automatic start happens and no member is moved back

#### Scenario: Invalid limit
- **WHEN** a planner submits a limit outside 1 to 20 or a non-integer
- **THEN** the write is refused and no revision changes

### Requirement: In-progress definition
A member SHALL count as in progress when its current stage is neither its board's initial stage nor a terminal stage, or when an admitted transition is pending toward such a stage.

#### Scenario: Count members
- **GIVEN** members in backlog, in an active stage, in done, and one with a pending transition toward an active stage
- **WHEN** the in-progress count is computed
- **THEN** only the active-stage member and the pending-transition member count

### Requirement: Deterministic start queue
Satisfied `autoStart` gates that do not fit under the limit SHALL wait in a first-in-first-out queue ordered by the moment each gate's last milestone was proven, ties broken by member order in the plan. A queued gate SHALL start in the same reconciliation in which a slot frees.

#### Scenario: Queue order
- **GIVEN** two queued gates whose last milestones were proven at different times
- **WHEN** a slot frees
- **THEN** the gate proven earlier starts first

### Requirement: Authoring and activation of automatic start
Only the project planner's plan tools SHALL write `autoStart` and `maxInProgress`, in the same atomic revision batch as other plan edits. An active plan or a stale revision SHALL refuse the edit, and Start of the exact reviewed revision SHALL be the authorization for the plan's automatic starts.

#### Scenario: Enable on an active plan
- **WHEN** the planner needs to turn `autoStart` on for an active plan
- **THEN** a patch is refused until Stop, the patch writes the next revision, and Start of that exact revision activates it
- **AND** repeating Start on the active revision starts nothing again

#### Scenario: Non-planner roles
- **WHEN** the manager or any non-planner role is active
- **THEN** it has no surface to set `autoStart` or `maxInProgress`

### Requirement: Automatic start validation and Stop
Validation SHALL report an activation finding for an `autoStart` gate whose destination no configured route reaches from any stage the member can occupy. A committed start SHALL keep its own revision and paragraph if the gate is later edited or removed. Stop SHALL start nothing new without moving, interrupting, or undoing members already admitted.

#### Scenario: Unreachable destination
- **WHEN** a planner starts a revision with an `autoStart` gate whose destination no configured route reaches
- **THEN** Start is refused with that finding and nothing starts

#### Scenario: Stop after a start
- **WHEN** a plan stops after a member was started automatically
- **THEN** the member keeps its entry and delivery and no further member starts until Start

### Requirement: Automatic start states in drawers
The planner drawer and the member drawer SHALL report, read-only, the gate state "ready, waiting for a slot" for a satisfied `autoStart` gate that is queued or not startable now, "started automatically" for a release that began with an automatic start, and the plan's slots in use out of its limit. These states SHALL be distinct from held, SHALL NOT use the neutral gray hold marker on the workflow, SHALL NOT rely on color alone, and SHALL keep native navigation and focus behavior.

#### Scenario: Review a queued start
- **WHEN** a plan has queued, not-startable, and automatically started members
- **THEN** the drawers show each state with its reason and the slot count
- **AND** the workflow marks only real holds
- **AND** at 390 and 1280 CSS pixels in light and dark themes there is no horizontal drawer overflow and live updates do not take focus
