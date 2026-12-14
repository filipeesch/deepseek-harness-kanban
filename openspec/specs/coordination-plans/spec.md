# coordination-plans Specification

## Purpose

Let a project planner author and review a local coordination plan whose stage-entry gates and destination context are applied deterministically by the harness.

## Requirements

### Requirement: Reviewed plan revisions
A planning card SHALL own at most one plan. A plan SHALL be local to its Hub: its members and milestones MAY live on any board or registered project of that Hub, and every gate and milestone SHALL resolve its stage on the board of the card it names, including homonymous stage identifiers. A plan SHALL NOT be published or exported with workflow definitions and SHALL NOT reference another Hub. Creation SHALL produce an inert draft. Only an explicit Start of the reviewed revision SHALL activate it. Stop SHALL retain the last active rules and prevent new releases without interrupting admitted work or losing milestones.

#### Scenario: Draft for review
- **WHEN** a planner creates and patches a draft
- **THEN** the draft alone does not move cards, start agents, release entries, or impose its authored gates on existing cards
- **AND** a card explicitly created with planned first execution stays unstarted until authorized release

#### Scenario: Patch a stopped plan
- **GIVEN** a plan has stopped with a request held
- **WHEN** the planner submits a partial patch against its current revision
- **THEN** additions, edits, and removals are applied as one new editable revision or none are applied
- **AND** the last active gates continue to govern holds until Start
- **AND** removing a member does not delete the card or rewrite prior release records

#### Scenario: Refuse unsafe edits and starts
- **WHEN** a caller patches an active plan, patches or starts with a stale revision, or starts a revision with blocking validation findings
- **THEN** the operation is refused without applying changes or releasing any request

#### Scenario: Start a stopped plan
- **WHEN** Start activates the reviewed revision
- **THEN** held requests are reevaluated under that revision without undoing completed work
- **AND** removing a gate can release its still-valid request under the reviewed revision without delivering the former gate's paragraph
- **AND** repeating Start on the already-active revision does not repeat a release

### Requirement: Stage-specific gates and verified milestones
A gate SHALL target one member card and one stable destination stage resolved on that card's own board, carry its own nonblank context paragraph, and require all of its declared source milestones. A milestone SHALL mean a verified entry of a named card into a stable stage. A card SHALL support multiple distinct gates. Conflicting gates for the same card and destination SHALL be refused.

#### Scenario: Accumulate distinct prerequisites
- **WHEN** a source card enters a required stage and later leaves it
- **THEN** its recorded entry still satisfies the milestone
- **AND** a skipped stage, same-stage reorder, or an ambiguous historical column label does not prove a milestone
- **AND** a second prerequisite remains unsatisfied until its own stage entry is proven

#### Scenario: Validate a stage-level deadlock
- **WHEN** validation sees a set of gates that cannot make progress from verified milestones and reachable workflow routes because they depend on one another
- **THEN** it reports the participating card and stage references
- **AND** it does not reject reciprocal card references solely because they point in both directions when the entry gates can progress

#### Scenario: Invalidated reference
- **WHEN** a referenced card or stage is deleted or replaced
- **THEN** a pending gate depending on it reports an issue rather than silently dropping the prerequisite or matching a reused name
- **AND** a legitimate rename of the same stable stage keeps the reference

### Requirement: Preserve and release the authorized entry
The host SHALL enforce a matching active or stopped gate before committing a stage entry. It SHALL retain the authorized request durably while held, including its source entry, destination and route data. It SHALL revalidate and release the same request when eligible, without selecting another route, requiring another source turn, or bypassing existing guards.

#### Scenario: Hold two entries of the same card independently
- **GIVEN** a card has independent gates for two destinations
- **WHEN** the first authorized entry becomes eligible and the card later asks to enter the second destination after a completed turn
- **THEN** passing the first gate does not pass the second
- **AND** each held request leaves the card at its actual source with zero destination entries and zero destination sends until eligible
- **AND** each release records one destination entry and requires no new source turn

#### Scenario: Apply the gate across entry paths
- **WHEN** a configured declaration, automatic route, confirmed manual move, human decision, or authorized scripted result targets a gated entry
- **THEN** the gate is checked before placement and destination execution
- **AND** the plan cannot invent a decision, authorize a restricted route, or modify script parameters or trust
- **AND** an unfinalized exceptional declaration never becomes a durable release request merely because it names a gate

#### Scenario: Reconcile a held request
- **WHEN** the host restarts, the last milestone arrives, or a stopped plan starts
- **THEN** the same pending request is reconsidered without relying on a client or coordinator agent
- **AND** an obsolete request or now-ineligible native context is not silently overridden or sent to a different stage

#### Scenario: Serialize Stop and release
- **WHEN** Stop races with a release
- **THEN** a release committed before Stop keeps its outcome and delivery ownership
- **AND** a request not yet committed remains held even if all milestones are met

### Requirement: Per-entry context and delivery outcome
The host SHALL freeze the releasing revision and paragraph with the entry. It SHALL include that paragraph once in the destination's normal agent context, or record it without a synthetic turn when no agent turn is designated. Entry and delivery SHALL have separately readable outcomes.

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

### Requirement: Plan-owner triage
The planning card's drawer SHALL expose a read-only overview with state and revision, compact Held and Issues views, and All cards. Held SHALL identify actual retained requests with card, origin, destination, and reason. Issues SHALL include invalid references and unconfirmed delivery independently of Held. The index SHALL NOT expand every context paragraph.

#### Scenario: Review many cards
- **WHEN** a plan with dozens of members contains routine holds, an invalid held gate, and an unconfirmed delivery after entry
- **THEN** Held shows actual holds, Issues shows both issues, and All cards also includes members without holds
- **AND** the invalid gate can appear in both Held and Issues, while an unconfirmed delivery need not be held

#### Scenario: Distinguish draft and stopped revisions
- **WHEN** the planner inspects a draft or stopped plan
- **THEN** the draft does not claim an active gate hold
- **AND** a stopped plan identifies the last active and pending revisions and separates waiting for Start from missing or invalid milestones

### Requirement: Individual entry-gate inspection
The member card's drawer SHALL expose its gates by destination, current stage, navigable available milestone cards, full context, and delivery history with the revision used. It SHALL distinguish future, held, released with delivery pending, confirmed, unconfirmed, and recorded without a turn.

#### Scenario: Inspect and return
- **WHEN** a person opens a member detail from the plan overview, reads the two distinct paragraphs, and returns
- **THEN** the native drawer navigation restores the previous overview filter, scroll, and row focus when the row survives
- **AND** if the row is gone, focus returns to a meaningful control in the same overview
- **AND** live updates do not steal focus or reset the view

### Requirement: Workflow indication for actual holds
The workflow SHALL identify only actually retained cards with a neutral gray indication and visible text naming the destination and reason in the source stage. It SHALL preserve independent error, approval, and activity signals and SHALL NOT depend solely on color or hover.

#### Scenario: Observe held, working, and released cards
- **WHEN** a card is held, released, and held again for a later entry alongside a working member
- **THEN** only an actual hold shows the coordination marker
- **AND** missing or invalid milestones and waiting for Start are distinguishable
- **AND** the marker clears on entry even if delivery is pending

#### Scenario: Review at narrow and desktop sizes
- **WHEN** the workflow and drawers are exercised with keyboard at 390 and 1280 CSS pixels in light and dark themes
- **THEN** reason, destination, navigation, and focus remain visible without relying on hover or introducing horizontal drawer scrolling
- **AND** native drawer header, resizing, scroll, and conversation behavior stay intact

### Requirement: Inert historical link retention
Upgrade SHALL preserve existing typed links in an installation-local, inert copy before dropping their active representation. Legacy data SHALL NOT become a plan, resolve a milestone, trigger an execution, or appear in team publication or workflow export.

#### Scenario: Upgrade and reopen
- **WHEN** a Hub with legacy epic and related links is upgraded and reopened
- **THEN** the original identifiers, types, and endpoints remain in the inert copy without duplication
- **AND** no historical relation tool, payload, epic roll-up, or drawer section is exposed
- **AND** repeating the migration creates no coordination state or activity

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
