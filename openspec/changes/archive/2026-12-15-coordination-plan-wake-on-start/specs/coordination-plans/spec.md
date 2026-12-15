## MODIFIED Requirements

### Requirement: Reviewed plan revisions
A planning card SHALL own at most one plan. A plan SHALL be local to its Hub: its members and milestones MAY live on any board or registered project of that Hub, and every gate and milestone SHALL resolve its stage on the board of the card it names, including homonymous stage identifiers. A plan SHALL NOT be published or exported with workflow definitions and SHALL NOT reference another Hub. Creation SHALL produce an empty inert draft. Only an explicit Start of the reviewed revision SHALL activate it. Stop SHALL retain the last active rules and prevent new wakes and releases without interrupting admitted work or losing milestones.

#### Scenario: Draft for review
- **WHEN** a planner creates a plan and patches gates into it
- **THEN** the draft alone does not move cards, start agents, wake cards, release entries, or impose its authored gates on existing cards
- **AND** a card explicitly created with planned first execution stays unstarted until authorized release

#### Scenario: Patch a stopped plan
- **GIVEN** a plan has stopped with a request held
- **WHEN** the planner submits a partial patch against its current revision
- **THEN** additions, edits, and removals are applied as one new editable revision or none are applied
- **AND** the last active gates continue to govern holds until Start
- **AND** removing a member does not delete the card or rewrite prior release records

#### Scenario: Refuse unsafe edits and starts
- **WHEN** a caller patches with a stale revision, patches a part of an active plan that already started, starts a plan that is already active, or starts a revision with blocking validation findings
- **THEN** the operation is refused without applying changes, waking a card, or releasing any request

#### Scenario: Start a stopped plan
- **WHEN** Start activates the reviewed revision
- **THEN** held requests are reevaluated under that revision without undoing completed work
- **AND** removing a gate can release its still-valid request under the reviewed revision without delivering the former gate's paragraph

### Requirement: Per-entry context and delivery outcome
The host SHALL freeze the releasing revision and paragraph with the entry. It SHALL deliver each gate's paragraph to one card at most once, either with the wake or with the destination entry, in the destination's normal agent context, or record it without a synthetic turn when no agent turn is designated. Entry and delivery SHALL have separately readable outcomes.

#### Scenario: Use the reviewed pending paragraph
- **WHEN** a stopped plan's gate paragraph changes and the new revision releases a pending request
- **THEN** the destination receives the new paragraph alongside any normal entry instruction and route context
- **AND** the earlier release still shows its original paragraph and revision
- **AND** the paragraph is attached even if the gate is already satisfied at admission and never visibly held the request

#### Scenario: Reconcile interrupted delivery
- **WHEN** the host stops around native admission or the result write
- **THEN** verified delivery of the exact entry is not repeated
- **AND** a verified absent delivery can be recovered using the same identity and current guards
- **AND** unreadable or ambiguous evidence reports an unconfirmed outcome rather than claiming delivery or sending again blindly

#### Scenario: Enter without an agent turn
- **WHEN** an eligible gated entry has no designated agent turn
- **THEN** its paragraph is recorded for inspection with a no-turn outcome
- **AND** no extra conversation turn is created and text does not become script input

#### Scenario: Never repeat a delivered paragraph
- **GIVEN** a gate paragraph was delivered with the card's wake
- **WHEN** the card later enters the gate's destination
- **THEN** the entry is released without delivering that paragraph again

## REMOVED Requirements

### Requirement: Opt-in automatic start per gate
**Reason**: The host no longer moves a card because of a plan. The plan wakes cards through Start and the card declares its own transition.
**Migration**: A stored `autoStart` value is ignored and dropped on the next write. A plan active before this change keeps guarding entries until its next explicit Start, which wakes cards under the new rules.

### Requirement: Per-plan in-progress limit
**Reason**: The limit is no longer a plan-level authored attribute that gates host moves; it is supplied at Start and holds the exit from the initial stage.
**Migration**: The stored plan limit is ignored; the next Start takes the limit as an argument and defaults to 6 when omitted.

### Requirement: Deterministic start queue
**Reason**: Replaced by the first-in-first-out hold queue for the initial-stage exit and by the slot-bounded wake.
**Migration**: None; no persisted queue state exists.

### Requirement: Authoring and activation of automatic start
**Reason**: `autoStart` is removed; the limit and start message move to Start.
**Migration**: Use Start's `message` and `max_parallel`.

### Requirement: Automatic start validation and Stop
**Reason**: There is no automatic move to validate; validation now requires a wakeable card, and Stop gains the optional halt message.
**Migration**: None.

### Requirement: Automatic start states in drawers
**Reason**: Replaced by the wake and slot states of the new drawer requirement.
**Migration**: None; the former states derived from live data and were never stored.

## ADDED Requirements

### Requirement: Start wakes free cards
Start SHALL activate the reviewed revision and send the start message to every member that is free, recording one wake per member for that activation. The host SHALL NOT move a card because of Start. The woken card SHALL decide and declare its own transition, which an existing gate or slot hold governs.

#### Scenario: Wake and let the card decide
- **GIVEN** an inactive plan with a free backlog member whose first transition has no pending gate and a free slot
- **WHEN** the planner starts it with a message
- **THEN** the member receives the start message once, in its own conversation
- **AND** the member stays in its stage until it declares a transition
- **AND** the receipt lists only that member's identifier, title, and current stage

#### Scenario: Refuse an active plan
- **WHEN** Start names a plan that is already active
- **THEN** it is refused and no card is woken
- **AND** the planner must stop the plan, let cards finish their turn, and start again

#### Scenario: Refuse a plan with nobody to wake
- **GIVEN** every member is blocked, finished, terminal, or without a free slot
- **WHEN** the planner starts the plan
- **THEN** Start is refused with a reason per member and the plan stays inactive

### Requirement: Wake eligibility
A member SHALL be woken only when it is free. A member in its board's initial stage SHALL be free only when no gate toward a stage reachable by one configured route is pending and a slot is free. A member in progress SHALL be free regardless of a gate on its next transition.

#### Scenario: Initial-stage member behind a gate
- **GIVEN** a backlog member whose gate toward its next stage has an unproven milestone
- **WHEN** the plan starts
- **THEN** the member is not woken and its reason is reported by validation

#### Scenario: In-progress member behind a gate
- **GIVEN** a member in an active stage whose gate toward a later stage is unsatisfied
- **WHEN** the plan starts
- **THEN** the member receives the start message
- **AND** the gate holds only the member's later transition

### Requirement: Members never woken
A finished member, a member in a terminal or scripted stage, a member with an operation or pending transition, a paused member, a member with a pending user question or approval, and a member whose project is relocating SHALL NOT be woken, and each SHALL be reported with its reason by validation.

#### Scenario: Member waiting for the person
- **WHEN** a member has a pending question or approval for the person
- **THEN** it is not woken and its reason is reported by validation
- **AND** a member with a running turn is woken and receives the message at its next step

### Requirement: Start message and parallelism limit
Start SHALL accept one start message, sent to every woken member on every Start in addition to that member's gate context, and a parallelism limit, an integer from 1 to 20 with default 6, frozen with the activation. The host SHALL reuse the last start message for members woken later in the same activation.

#### Scenario: Reuse the message for a later wake
- **GIVEN** an active plan whose start message was "start your work"
- **WHEN** a milestone is proven and a waiting backlog member becomes free
- **THEN** that member is woken with the same message in the same activation

#### Scenario: Invalid limit
- **WHEN** Start receives a limit outside 1 to 20 or a non-integer
- **THEN** it is refused and the plan stays inactive

### Requirement: Gate context delivered once
Each gate SHALL deliver its paragraph to one card exactly once: with the wake when the gate guards the transition from the initial stage the member is waking from, and with the destination entry in every other case. The paragraph SHALL be frozen with the plan revision that delivered it, and a member without a gate SHALL receive only the start message.

#### Scenario: Context at wake and not again at entry
- **GIVEN** a backlog member with a satisfied gate toward explore
- **WHEN** it is woken and later enters explore
- **THEN** the paragraph arrived once with the wake and the entry delivers no second copy

#### Scenario: Context at a later entry
- **GIVEN** a member in progress with a gate toward a later stage
- **WHEN** the member enters that stage after the gate is satisfied
- **THEN** the paragraph arrives once with the entry

### Requirement: Parallelism holds the initial-stage exit
An active plan SHALL hold a member's transition out of its board's initial stage while the members in progress meet or exceed the limit. A woken member still in the initial stage SHALL reserve a slot. The limit SHALL NOT block or move transitions made from a later stage by a person, the Manager, or an agent.

#### Scenario: Limit one with three ready members
- **GIVEN** a limit of 1 and three satisfied initial-stage members
- **WHEN** the plan starts
- **THEN** exactly one member is woken and in progress count never exceeds 1 at a committed state
- **AND** when that member reaches a terminal stage or is marked finished, the member proven earliest is woken next

#### Scenario: Count above the limit
- **GIVEN** more members in progress than the limit
- **WHEN** the plan starts or reconciles
- **THEN** no further member is woken and nobody is moved back

#### Scenario: Declared exit without a slot
- **WHEN** an initial-stage member declares a transition while no slot is free
- **THEN** its request is held waiting for a slot, visible with the hold marker and reason
- **AND** it enters its destination, once, when its turn in the queue arrives

### Requirement: Deterministic slot queue
Held exits SHALL be released in first-in-first-out order by when each gate's last milestone was proven, then by member order. The host SHALL wake waiting members only up to the free slots, in the same reconciliation in which a slot frees.

#### Scenario: Queue order
- **GIVEN** two held exits whose last milestones were proven at different times
- **WHEN** a slot frees
- **THEN** the member proven earlier is released and woken first

### Requirement: Stop with optional halt message
Stop SHALL bar new wakes and releases. When `halt_in_flight` is set, Stop SHALL deliver its message to every in-progress member of the plan without interrupting a running turn or moving any card, and SHALL return only the affected members.

#### Scenario: Stop without halting
- **WHEN** the planner stops the plan without `halt_in_flight`
- **THEN** in-flight members continue and no message is sent
- **AND** no new member is woken until the next Start

#### Scenario: Stop and halt in-flight work
- **WHEN** the planner stops with `halt_in_flight` and a message
- **THEN** each in-progress member receives the message once and its running turn is not interrupted
- **AND** the receipt lists those members with identifier, title, and stage

### Requirement: Finished members
A member SHALL be able to declare its own plan work finished. A finished member SHALL NOT receive a Start message or a Stop halt message, SHALL NOT be woken by the host, and SHALL NOT occupy a slot. Finishing SHALL NOT change the member's stage or the milestones it proved, and only the planner SHALL reopen it through a patch.

#### Scenario: Finish and keep milestones
- **WHEN** a member finishes and the plan later stops and starts
- **THEN** the member receives nothing and holds no slot
- **AND** a milestone it already proved still satisfies other gates

#### Scenario: Reopen
- **WHEN** the planner reopens a finished member by patch
- **THEN** the member is eligible for the next wake like any other member

### Requirement: Live edit of the not-yet-started part
An active plan SHALL accept a patch that changes only gates, and members, that have not started: a gate with no committed release and no pending transition toward its destination, and a member that is not in progress and not woken in the current activation. Such a patch SHALL write the next authored revision and the matching active rules together, or change nothing.

#### Scenario: Edit a gate that has not started
- **GIVEN** an active plan and a gate with no release
- **WHEN** the planner patches its paragraph or milestones
- **THEN** the next revision becomes the active revision and the earlier releases keep their own revision and paragraph

#### Scenario: Refuse a started part
- **WHEN** a patch edits or removes a gate that already released, or removes a member that is in progress or woken in this activation
- **THEN** the whole patch is refused with the offending identifier and nothing changes

### Requirement: Legacy active plans only guard
A plan whose active rules were frozen before wake-on-Start existed SHALL keep guarding entries and SHALL NOT wake any card until its next explicit Start.

#### Scenario: Upgrade with an active plan
- **WHEN** the host starts with such a plan
- **THEN** no card is woken or moved and held requests keep their reasons
- **AND** the next Start wakes cards under the new rules

### Requirement: Wake and slot states in drawers
The planner drawer and the member drawer SHALL report, read-only, woken members that have not left their stage since the wake, members waiting for a slot, finished members, and the slots in use out of the limit. These states SHALL be distinct from held, SHALL NOT rely on color alone, and SHALL keep native navigation and focus behavior.

#### Scenario: Observe a member that ignored the wake
- **GIVEN** a member woken in this activation that is still in its initial stage
- **WHEN** the planner opens the overview
- **THEN** the member reads as woken and not yet moved, with the wake time
- **AND** at 390 and 1280 CSS pixels in light and dark themes there is no horizontal drawer overflow and live updates do not take focus
