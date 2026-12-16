# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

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
