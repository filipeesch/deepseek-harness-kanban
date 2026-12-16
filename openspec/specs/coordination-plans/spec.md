# coordination-plans Specification

## Purpose

Let a project planner author and review a local coordination plan whose stage-entry gates and destination context are applied deterministically by the harness.

## Requirements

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

### Requirement: Stage-specific gates and verified milestones
A gate SHALL target one member card and one stable destination stage resolved on that card's own board, carry its own nonblank context paragraph of at most 300 characters, and require all of its declared source milestones. A milestone SHALL mean a verified, released entry of a named card into a stable stage: arriving in the column while the entry is still held proves nothing. A card SHALL support multiple distinct gates. Conflicting gates for the same card and destination SHALL be refused.

#### Scenario: Accumulate distinct prerequisites
- **WHEN** a source card's entry into a required stage is released and it later leaves the stage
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

#### Scenario: Arrival without release proves nothing
- **GIVEN** a source card that reached a required stage while its own gate still holds that entry
- **WHEN** a dependent gate checks the milestone
- **THEN** the milestone is not proven until that entry is released

### Requirement: Preserve and release the authorized entry
The host SHALL enforce a matching active or stopped gate before delivering a stage entry. An authorized transition SHALL place the card in its destination at once, from any source stage. While the gate or a slot holds the entry, the host SHALL withhold the destination instruction, held messages, plan context, and script run, keep the entry durably, and release it once when eligible, without another route, a source turn, or bypassing guards.

#### Scenario: Hold two entries of the same card independently
- **GIVEN** a card has independent gates for two destinations
- **WHEN** the first authorized entry becomes eligible and the card later asks to enter the second destination after a completed turn
- **THEN** passing the first gate does not pass the second
- **AND** each held entry places the card in its destination with zero destination instructions, messages, and context sent until eligible
- **AND** each release delivers its instruction and context once and requires no new source turn

#### Scenario: Same behavior from every stage
- **GIVEN** one card in its board's initial stage and one in a later stage, each with a held entry
- **WHEN** each is observed
- **THEN** both sit in their destination with the entry held, and no rule treats the initial stage differently by name or position

#### Scenario: Apply the gate across entry paths
- **WHEN** a configured declaration, automatic route, confirmed manual move, human decision, or authorized scripted result targets a gated entry
- **THEN** the gate is checked before the entry is delivered
- **AND** the plan cannot invent a decision, authorize a restricted route, or modify script parameters or trust
- **AND** an unfinalized exceptional declaration never becomes a durable held entry merely because it names a gate

#### Scenario: Reconcile a held request
- **WHEN** the host restarts, the last milestone arrives, a slot frees, or a stopped plan starts
- **THEN** the same held entry is reconsidered without relying on a client or coordinator agent
- **AND** an obsolete entry or now-ineligible native context is not silently overridden or sent to a different stage

#### Scenario: Serialize Stop and release
- **WHEN** Stop races with a release
- **THEN** a release committed before Stop keeps its outcome and delivery ownership
- **AND** an entry not yet released remains held even if all milestones are met

#### Scenario: Entry held before the upgrade
- **GIVEN** a request retained at its source stage before the upgrade
- **WHEN** the host starts
- **THEN** it keeps the former retained behavior until it releases and is never moved or duplicated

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
The workflow SHALL identify only actually retained cards with a neutral gray indication and visible text naming the reason in the stage where it sits, which for a held entry is the destination. It SHALL preserve independent error, approval, and activity signals and SHALL NOT depend solely on color or hover.

#### Scenario: Observe held, working, and released cards
- **WHEN** a card is held, released, and held again for a later entry alongside a working member
- **THEN** only an actual hold, including a held entry placed in its destination, shows the coordination marker
- **AND** missing or invalid milestones and waiting for Start are distinguishable
- **AND** the marker clears on release even if delivery is pending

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

### Requirement: Slot occupancy
A member SHALL occupy a slot only while it has a released entry or wake in a stage that is not terminal and has an onward route, and it is not paused, held by the person or an agent, waiting for the person, finished, or held by a gate or a slot. A member whose entry is held SHALL NOT occupy a slot. A member that sits in a stage guarded by a gate of this plan whose milestones are not all proven SHALL NOT occupy a slot either, and the host SHALL hold its current entry so that it returns through the slot queue when the milestones are proven. A member with an unknown pending-work fact SHALL still occupy a slot. Occupancy SHALL be computed from current state, so a member that stops working frees its slot at once.

#### Scenario: Count members
- **GIVEN** members with a released entry in an active stage, one paused in an active stage, one waiting for the person's answer, one held on a milestone in its destination, and one in a terminal stage
- **WHEN** occupancy is computed
- **THEN** only the member with a released entry that is working counts

#### Scenario: Pause frees the slot
- **GIVEN** a limit of four with four working members
- **WHEN** the person pauses one of them
- **THEN** its slot frees and the plan can wake or release the next member in the queue

#### Scenario: Waiting for the person frees the slot
- **WHEN** a member has a pending question or approval for the person
- **THEN** it does not occupy a slot while it waits

#### Scenario: A member blocked by its own stage gate gives the slot back
- **GIVEN** a limit of one, a member in a stage whose gate waits for a milestone of a second member, and the second member waiting for a slot
- **WHEN** occupancy is computed, validated, and started
- **THEN** the blocked member does not occupy the slot and the second member is woken
- **AND** validation does not report the plan as stalled

#### Scenario: The blocked member returns when its milestone is proven
- **GIVEN** a blocked member whose current entry is held for a milestone
- **WHEN** the milestone is proven and a slot is free
- **THEN** the member continues without a new instruction and occupies the slot again
- **WHEN** the milestone is proven and no slot is free
- **THEN** the member waits in the queue for a slot and no running turn is interrupted

#### Scenario: Lowering the limit still changes admission only
- **GIVEN** an active plan whose blocked members were released before the limit was lowered
- **WHEN** the limit is lowered below the number of occupying members
- **THEN** nobody is interrupted, moved, or revoked and nothing is admitted until occupancy drops

### Requirement: Start wakes free cards
Start SHALL activate the reviewed revision and send the start message to every member that is free, recording one wake per member for that activation, together with the context of the stage the member is in. The host SHALL NOT move a card because of Start. The woken card SHALL decide and declare its own transition, which an existing gate or slot hold governs.

#### Scenario: Wake and let the card decide
- **GIVEN** an inactive plan with a free member whose stage has a context and a free slot
- **WHEN** the planner starts it with a message
- **THEN** the member receives the start message and its stage context once, in its own conversation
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
A member SHALL be woken only when it is free. A member with no released entry, such as one in its board's initial stage, SHALL be free only when no gate toward a stage reachable by one configured route is pending and a slot is free. A member with a released entry SHALL be free regardless of a gate on its next transition, unless it is paused, held, or waiting for the person.

#### Scenario: Initial-stage member behind a gate
- **GIVEN** a member in its initial stage whose gate toward its next stage has an unproven milestone
- **WHEN** the plan starts
- **THEN** the member is not woken and its reason is reported by validation

#### Scenario: In-progress member behind a gate
- **GIVEN** a member in an active stage whose gate toward a later stage is unsatisfied
- **WHEN** the plan starts
- **THEN** the member receives the start message and its stage context
- **AND** the gate holds only the member's later entry

### Requirement: Members never woken
A finished member, a member in a terminal or scripted stage, a member with an operation or pending transition, a paused member, a member with a pending user question or approval, and a member whose project is relocating SHALL NOT be woken, and each SHALL be reported with its reason by validation.

#### Scenario: Member waiting for the person
- **WHEN** a member has a pending question or approval for the person
- **THEN** it is not woken and its reason is reported by validation
- **AND** a member with a running turn is woken and receives the message at its next step

### Requirement: Start message and parallelism limit
Start SHALL accept one general start message of at most 300 characters, sent to every woken member on every Start in addition to that member's stage context, and a parallelism limit, an integer from 1 to 20 with default 6, frozen with the activation. The host SHALL reuse the last start message for members woken later in the same activation.

#### Scenario: Reuse the message for a later wake
- **GIVEN** an active plan whose start message was "start your work"
- **WHEN** a milestone is proven and a waiting member becomes free
- **THEN** that member is woken with the same message in the same activation

#### Scenario: Invalid limit
- **WHEN** Start receives a limit outside 1 to 20, a non-integer, or a message above 300 characters
- **THEN** it is refused and the plan stays inactive

### Requirement: Gate context delivered once
Each gate SHALL deliver its paragraph to one card exactly once: with the wake when the gate guards the stage the member is in when it is woken, and with the released destination entry in every other case. The paragraph SHALL be frozen with the plan revision that delivered it, and a member without a gate SHALL receive only the start message.

#### Scenario: Context at wake and not again at entry
- **GIVEN** a member with a satisfied gate for the stage it is in
- **WHEN** it is woken and later its entry into that stage is released
- **THEN** the paragraph arrived once with the wake and the entry delivers no second copy

#### Scenario: Context at a later entry
- **GIVEN** a member in progress with a gate toward a later stage
- **WHEN** the member enters that stage after the gate is satisfied
- **THEN** the paragraph arrives once with the entry

### Requirement: Parallelism admits released entries
An active plan SHALL hold the release of an entry, and the wake of a free member, while the members occupying a slot meet or exceed the limit. A member woken and not yet moved SHALL reserve a slot. Lowering the limit SHALL change only admission: it SHALL NOT interrupt a turn, move a card, or revoke a released entry.

#### Scenario: Limit one with three ready members
- **GIVEN** a limit of 1 and three satisfied members
- **WHEN** the plan starts
- **THEN** exactly one member is woken and occupancy never exceeds 1 at a committed state
- **AND** when that member reaches a terminal stage, is marked finished, or stops occupying, the member proven earliest is woken next

#### Scenario: Count above the limit
- **GIVEN** more members occupying slots than the limit
- **WHEN** the plan starts or reconciles
- **THEN** no further member is woken or released and nobody is moved back or interrupted

#### Scenario: Declared exit without a slot
- **WHEN** a member's entry has its milestones proven but no slot is free
- **THEN** the member sits in its destination with the entry held waiting for a slot, visible with the hold marker and reason
- **AND** the entry is released, once, when its turn in the queue arrives

### Requirement: Deterministic slot queue
Held entries and waiting members SHALL be admitted in first-in-first-out order by when each gate's last milestone was proven, then by member order. A member that stopped occupying a slot and is resumed with no free slot SHALL join the end of the queue and its entry SHALL be held until its turn. A member returning because the milestone that blocked its own stage was proven SHALL be admitted before members that never started, ordered by when it started first, then by member order, then by identifier. The host SHALL admit waiting members only up to the free slots, in the same reconciliation in which a slot frees. Two evaluations of the same state SHALL name the same member first.

#### Scenario: Queue order
- **GIVEN** two held entries whose last milestones were proven at different times
- **WHEN** a slot frees
- **THEN** the member proven earlier is released and woken first

#### Scenario: Resumed member returns to the queue
- **GIVEN** a limit of four whose slot a paused member gave to another member
- **WHEN** the paused member is resumed while no slot is free
- **THEN** its entry is held waiting for a slot at the end of the queue and no running turn is interrupted

#### Scenario: A started member goes before a member that never started
- **GIVEN** one slot, a member that was blocked after it started and whose milestone is now proven, and a member that never started whose milestones were proven earlier
- **WHEN** the slot frees
- **THEN** the member that started first is admitted, and the other follows when the next slot frees

#### Scenario: A resumed member still goes last
- **GIVEN** a member resumed after a pause while no slot is free
- **WHEN** a returning member and a never-started member are also waiting
- **THEN** the resumed member is admitted after both

### Requirement: Stop with optional halt message
Stop SHALL bar new wakes and releases. When `halt_in_flight` is set, Stop SHALL deliver its message to every member of the plan that occupies a slot without interrupting a running turn or moving any card, and SHALL return only the affected members.

#### Scenario: Stop without halting
- **WHEN** the planner stops the plan without `halt_in_flight`
- **THEN** in-flight members continue and no message is sent
- **AND** no new member is woken until the next Start

#### Scenario: Stop and halt in-flight work
- **WHEN** the planner stops with `halt_in_flight` and a message
- **THEN** each member occupying a slot receives the message once and its running turn is not interrupted
- **AND** the receipt lists those members with identifier, title, and stage

#### Scenario: Members that hold no slot are not halted
- **GIVEN** a working member, a member whose entry is held, and a member blocked by its own stage gate
- **WHEN** the planner stops with `halt_in_flight`
- **THEN** only the working member receives the message and the receipt lists only it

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

### Requirement: Context required for every reachable stage
Start SHALL be refused unless every member that is not finished and not in a terminal stage has a gate context of at most 300 characters for its current stage when that stage is an agent stage, and for every agent stage it can reach by configured routes. Stages that run a script or carry no instruction SHALL be exempt. The refusal SHALL name each missing member and stage.

#### Scenario: Start refused without context
- **GIVEN** a member in an agent stage with no context for that stage
- **WHEN** the planner starts the plan
- **THEN** Start is refused, nobody is woken, and the finding names the member and the stage

#### Scenario: Short context accepted
- **WHEN** a gate context is one sentence of at most 300 characters
- **THEN** it is accepted and delivered once with the release of its entry or with the wake

#### Scenario: Oversized context refused
- **WHEN** a patch authors a context above 300 characters
- **THEN** the patch is refused with the offending gate and nothing changes

#### Scenario: Exempt stage
- **GIVEN** a reachable stage that runs a script and has no instruction
- **WHEN** the planner starts the plan
- **THEN** no context is required for it

### Requirement: A member is woken once per plan
A member that already received a wake SHALL NOT receive another wake in a later activation, unless the planner reopens it. Stop followed by Start SHALL re-send nothing to a member that was already woken and keeps its place.

#### Scenario: Stop and start again
- **GIVEN** a member woken in the first activation that is still working
- **WHEN** the planner stops the plan and starts it again
- **THEN** that member receives no second start message and keeps its slot or place in the queue

#### Scenario: Reopened member
- **WHEN** the planner reopens a finished member
- **THEN** it is eligible for a wake like any member that was never woken

#### Scenario: Restart to change the limit
- **GIVEN** every member of a stopped plan was already woken
- **WHEN** the planner starts it again with a new limit
- **THEN** Start succeeds, applies the new limit and message, and wakes nobody
- **AND** a plan with nobody to wake and nobody already woken is still refused

### Requirement: Validation agrees with Start in every plan state
Validation SHALL report every finding that would make the next Start refuse, in every plan state: structural findings, milestones that can never be proven, a missing gate context, and the absence of any member that can be woken. In an active plan it SHALL evaluate the Start that would follow a Stop, with the members already woken and the pending-work facts as they are. It SHALL return the wake eligibility of every member in every state, state the parallelism limit it assumed, and accept an optional limit, which defaults to the frozen limit of an active plan and to the limit Start uses when none is given otherwise. Validation SHALL report the plan as valid only when that Start would not refuse for a plan finding. It SHALL NOT change the plan, move a card, or send a message.

#### Scenario: Active plan with a member that has no context
- **GIVEN** an active plan to which a member was added with no gate context for a stage it can reach
- **WHEN** the planner validates it
- **THEN** validation reports the same missing context, by member and stage, that Start reports after the plan stops

#### Scenario: Same answer when the plan is stopped
- **GIVEN** the plan of the previous scenario after Stop
- **WHEN** the planner validates it and then starts it
- **THEN** the findings are identical and Start refuses with them

#### Scenario: Eligibility of an active plan
- **WHEN** the planner validates an active plan
- **THEN** the result lists each member with whether it can be woken and why not, as for a draft or stopped plan

#### Scenario: Same limit, same answer
- **WHEN** the planner validates with a limit and starts with the same limit
- **THEN** both agree on whether anybody can be woken
- **AND** the validation result states the limit it used

### Requirement: Parallelism suggestions
Validation SHALL return, apart from its findings, suggestions that tell the planner when the milestone graph may hold back parallelism. A suggestion SHALL NOT be a finding, SHALL NOT block Start, and SHALL NOT change whether the plan is valid. The host SHALL compute the critical path in cards and the width, the most cards that can work at the same time, with the same slot rule it uses to admit members, including the limit assumed. It SHALL suggest only for a plan of at least four members that are not finished and whose width is below the smaller of the limit and half the members. It SHALL phrase each suggestion as a question, because it cannot know whether a dependency is real, and SHALL list at most three candidate links, each naming the gate and the milestone, with the change that would let the cards overlap. It SHALL compute suggestions only when asked and SHALL NOT write anything.

#### Scenario: Sequential plan
- **GIVEN** six members each waiting for the previous one and a limit of six
- **WHEN** the planner validates the plan
- **THEN** one suggestion states the critical path of six cards and a width of one
- **AND** it asks whether the late milestones are needed and lists at most three candidate links with their gate identifiers
- **AND** the plan is still valid

#### Scenario: Wide plan
- **GIVEN** eight members with no dependencies and a limit of four
- **WHEN** the planner validates the plan
- **THEN** no suggestion is returned

#### Scenario: Small plan
- **GIVEN** three members that wait for each other in a chain
- **WHEN** the planner validates the plan
- **THEN** no suggestion is returned

#### Scenario: The limit is the host rule
- **GIVEN** a plan whose width equals the limit assumed
- **WHEN** the planner validates it with a lower limit and then with a higher one
- **THEN** the lower limit never produces a suggestion that the higher limit hides because of slots

#### Scenario: A way out
- **WHEN** a suggestion lists a candidate link
- **THEN** it names the gate to edit, the card and stage it waits for, and the earlier milestone or the removal that would let the cards overlap
