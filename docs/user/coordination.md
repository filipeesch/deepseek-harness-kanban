# Coordination plans

A Coordination Plan is a Hub-wide dependency map: it holds stage-entry gates across the cards of one Hub, and the harness applies them deterministically when an authorized entry reaches its destination. Start wakes free members with a message so each card can decide and declare its own transition; the host never moves a card because of a plan. The planner authors the plan; the host enforces its gates, delivers its context, and holds parallelism.

A plan belongs to one Hub and is owned by a planning card. Its owner may live on the planning board while members and milestones live on any board or registered project of that Hub; every step resolves its stage on the board of the card it names, including homonymous stage identifiers, and a destination project still follows the eligibility rules of the destination board. It is never published, exported with a workflow, or shared with a team, and its gates never decide a route, answer an approval, or execute a paragraph.

## Revisions, Start, and Stop

A plan is always at one authored revision. Creating it produces an empty, inert **draft**: a draft has no members or gates, and it starts nothing.

The planner patches a draft or a stopped plan in one atomic batch by stable member and gate identities. A patch that targets a stale revision is refused. On an active plan the planner can still edit its not-yet-started part: a gate with no committed release and no pending transition toward its destination, a member that is not in progress and was not woken in the current activation, and a finished member to reopen. A patch that touches a started part is refused with the offending identifier and changes nothing. Removing a member never deletes its card and never rewrites a release already recorded; it retires the gates that guarded that member's entries. An accepted live edit advances the revision and refreshes the active rules in the same transaction.

**Start** activates exactly the reviewed revision with a start message and a parallelism limit. It needs that revision number explicitly, refuses an already active plan, and refuses a plan whose validation reports a blocking finding. It also refuses a plan with nobody to wake and nobody already woken; a plan whose members were all woken before can start again, which is how the planner changes the limit or the message without re-sending anything. The start message is one short general line of at most 300 characters, such as "start your work"; the card-specific action belongs in the gate context. Start freezes the message and limit with the activation and wakes every free member: a member that is working receives the message regardless of free slots, and a member that is not yet working is woken only up to the free slots. The woken card receives the message as an inter-card message from the planning card, together with the context of the stage it is woken in. The card then decides and declares its own transition; the harness holds that stage's instruction and context until its gate and a free slot allow it. A wake record is committed per woken member and its delivery is retried with the same identity until confirmed. A member already woken by this plan is never woken again by a later Start unless the planner reopens it.

**Stop** keeps the last active rules in force while refusing new wakes and releases: a request whose milestones are all proven still waits for Start. Stop moves, interrupts, or undoes no member already admitted. With `halt_in_flight`, Stop delivers its message once to every member that occupies a slot, never to a finished member or to one whose entry the plan holds; the message arrives without interrupting a running turn. A stopped plan can be patched into a later revision, which the next Start activates.

A plan activated before wake-on-Start has no stored activation. It keeps guarding entries and wakes no card until it is stopped and started again.

Validation judges every plan exactly as the next Start would, in every state: an active plan is judged as the Start that follows a Stop, with the members already woken, so it never reports a plan as valid that Start would then refuse. It names the parallelism limit it assumed, which is the frozen limit of an active plan unless you pass `max_parallel`; pass the value you will give to Start. It also returns `suggestions`, apart from the findings: when a plan of at least four members chains its cards so that fewer can work at once than the limit allows, validation asks whether each late milestone is really needed and names at most three gates to reconsider, with the change that would let the cards overlap. A suggestion is a question, never a finding, never blocks Start, and never changes whether the plan is valid.

A draft is validated before it is stored and again before Start. Validation reports a structure that cannot be stored, such as a gate on a card or stage that no longer exists; an activation finding, such as a prerequisite no workflow route lets the card reach; a missing context, and a wake-eligibility report with a reason per member that cannot be woken: finished, terminal, scripted, busy, paused, pending user work, relocating, gate-pending, no-slot, or no-route. A missing context is a member with no gate context for its current stage or for any agent stage it can reach; the finding names the card and the stage, and Start is refused until each one has a context. Stages that run a script or carry no instruction are exempt. A gate context is one short sentence of at most 300 characters. A reciprocal pair of cards is not a deadlock: only an entry the workflow routes cannot reach is reported.

## Stage-entry gates

A gate names one member card, one destination stage, the milestones that must be proven first, and the paragraph that entry delivers. A milestone is a proven entry of a named card into a named stable stage. A stage is named by its stable board identity, so a legitimate rename keeps the reference; removing a stage and recreating it under the same identifier does not.

- A card's entry into a required stage stays proven after the card leaves it. The entry is proven when it is released, not when the card arrives in the column: a card that sits in a stage while the plan still holds its entry proves nothing there yet.
- A skipped stage and a same-stage reorder prove nothing.
- A card can carry several gates for different destinations; each is enforced independently.
- Two gates for the same card and destination are refused.
- An empty milestone list is a meaningful reviewed gate: it is satisfied immediately and still delivers its paragraph once.
- A deleted card or stage is reported as an invalid reference rather than satisfying or dropping the milestone.

The host checks a gate before committing any authorized entry: a transition the task declared, an automatic advance, a confirmed move, a decision a person made, and a saved scripted result all pass through the same check. An unsatisfied gate places the card in its destination at once and holds that entry there: the destination instruction, the messages held for that stage, the plan context, and any script run wait, and no substitute route is chosen. The same rule applies from every stage, including a board's first one; no stage is special by name or position. The entry keeps a written reason: a missing milestone, an invalid reference, a stopped plan, or a free slot. A request retained at its source by an earlier version keeps that behavior until it releases. A stopped plan names only Start when every milestone is already proven; when one is not, it still names that missing stage entry so Start alone is never implied to be enough.

When the last milestone lands, when a slot opens, when the plan starts, or when a patch or Stop changes the rules, the host re-evaluates the held entry on that change; it does not poll and does not need a turn in the source stage. A card that is paused, or that has a question or approval waiting for the person, is not released until that clears. A committed release keeps its own revision and paragraph even if the gate is later edited or removed. Removing a gate releases its still-valid request under the reviewed revision without delivering the removed paragraph.

## Slots and finished members

The activation's parallel limit decides how many members work at once. A member occupies a slot only while it is working: it has a released entry in a stage that has an onward route and is not its board's first stage, and it is not paused, held, waiting for the person, finished, or held by a gate or the queue. A card that is paused, whose question or approval waits for the person, whose entry the plan holds, or that is finished gives its slot back at once. If the host cannot tell whether a card is waiting for the person, the card keeps its slot rather than freeing it by guess.

Lowering the limit changes only admission. Nothing running is interrupted, moved, or revoked; no new member is woken or released until fewer members occupy slots than the limit allows. Before this, a card that was paused kept counting, and lowering the limit from ten to four could leave nine slots occupied; that no longer happens.

Entries wait in a first-in-first-out queue ordered by when each card started waiting, or when the last milestone of its gate was proven if that is later, then by member order. The same rule applies to the entry into any stage with an onward route, whichever stage the card leaves. In the reconciliation in which a slot opens, the earliest waiting entry is released or woken next, and the host never wakes a member with a pending transition, an operation, a pause, pending user work, or a relocating project.

A card that sits in a stage whose own gate still waits for a milestone of another card does not occupy a slot either: it cannot do the work that stage stands for, so it gives the slot back and its entry is marked as waiting. A card that is working and only cannot leave its stage yet keeps its slot. When the milestone is proven, the card returns through the queue ahead of members that never started, the one that started first going first, and it is told once that it may continue; no running turn is interrupted. Stop with `halt_in_flight` messages only the members that occupy a slot.

A card that stopped occupying a slot and is resumed when no slot is free goes to the end of the queue: its current entry is marked as waiting for a slot, nothing it is running is interrupted, and when its turn comes it receives one short message that it may continue. A member that is waiting in the queue because of pending user work keeps its position until that work clears.

A card declares its own plan work finished with `mark_coordination_work_done`. Finishing is idempotent, changes no stage or milestone, and excludes the member from wakes, Stop messages, and slots. Only the planner can reopen a finished member with a patch; reopening makes it eligible for a wake again.

## Delivered context

A gate's context is delivered to one card exactly once, either with the wake, when the gate guards the stage the member is woken in, or with the released entry of that stage. The plan keeps a delivery ledger per member and gate identifier, and the wake record stores the gate identifiers it delivered; the entry release keeps the frozen paragraph and records where it was delivered, so neither a later Start after Stop nor the entry text repeats a paragraph already delivered. If a wake is dropped because the member finished before delivery, the ledger entries for that wake are removed so reopening and starting again can deliver the paragraph once. A gate paragraph edited after it was delivered with a wake is not delivered again: the release history shows the current gate text under the label **Delivered with the wake**, meaning that gate's context reached the card with the wake; the text actually sent is the paragraph that was current when the wake was committed. The paragraph is context; it never becomes script input, never answers a question, and never creates an extra conversation turn.

A destination that designates no agent turn records the paragraph with a **recorded without a turn** outcome instead of starting anything. Each release keeps a separately readable outcome: **pending**, **confirmed**, **unconfirmed** (the host could not verify the delivery, for example after an interruption), or **recorded without a turn**. A retry reuses the same native request identity, so an entry is never delivered twice.

## Reading a plan

`get_coordination_plan` returns a summary by default: the header, the activation with its limit and message, the counts, the member identifiers, and one line per member with its stage and state. A line also says whether the card can be woken now (`ready`) and, for a card that waits for a milestone, the first one it still needs as a card and stage in `blockedBy` plus how many more in `moreMissing`; a card that waits for another reason carries it in `waitsFor`. The lines stay inside a fixed size: a very large plan drops titles first and then the last lines, and `memberLinesOmitted` says how many, while the counts and the wake report still cover every member. A member is **not woken**, **woken**, **woken and not moved** (with since when), **waiting for a milestone**, **waiting for a free slot**, or **finished**. A woken card that has not acted on its wake is visible, and the planner can write to it. The wake-eligibility report is a separate field from the member identifiers. Pass `include: "full"` for every gate with its paragraph, the form a patch is authored against, or filter by card or time for only the matching gates.

## Planned card creation

A planner can create a card for planned first execution by naming the editable plan. The card and its membership become visible together and its first execution is retained: no worktree preparation, countdown, conversation, script run, or agent turn happens until the plan is active and the card's own gate is satisfied. An ordinary creation without a plan keeps its usual behavior.

## The planning drawer

The planning card's drawer carries a read-only **Coordination plan** section. It states the plan's state and authored revision, and for a draft or a stopped plan it states the pending revision and the last active revision separately. A draft never claims an active gate hold.

Three compact views share the section:

- **Held** is the default. It lists the requests the host actually retains, with the card, its current stage, the destination, and the written reason. A future rule, a stopped plan, or a pending delivery is not a hold.
- **Issues** lists invalid references and deliveries the host could not confirm. These are independent of Held: an invalid held gate appears in both, and an unconfirmed delivery need not be held.
- **All cards** lists every member, including one that authors no gate yet, and shows a member's wake state: **Woken**, **Waiting for a free slot**, or **Finished**.

The index also states the plan's slots in use out of its limit. A gate held only by the parallelism limit reads **Waiting for a free slot**, distinct from an entry gate hold. These states are not holds and never use the workflow's hold marker. The index never expands a paragraph. It is read-only: the planner's plan tools are the only writers. The chosen view survives closing and reopening the drawer and switching tasks.

## The member drawer

A member card's drawer carries a read-only **Entry gates** section. For each destination it states the gate's state, the destination stage, the card's current stage, its milestones as navigable cards with reached, missing, or invalid state, the full paragraph, and the release history with the revision each release used. The states read distinctly: future rule, held, waiting for a free slot, released with delivery pending, confirmed, unconfirmed, and recorded without a turn.

Opening a milestone card keeps the native drawer navigation. Returning restores the overview's view, scroll position, and the row that was focused when it survives; when the row is gone, focus returns to a meaningful control in the same overview. Live updates do not take focus or reset the view.

## Holds on the workflow

Only a card whose entry the host actually holds is marked on the workflow, with a neutral gray line that names the reason in the stage where the card sits, which for a held entry is its destination. A working member, a released member, a future rule, and a pending delivery are not marked, and the marker clears when the entry places even if its delivery is still pending. Error, approval, and activity signals stay independent; red remains an error signal, and color is never the only carrier of meaning.

## Retired card links

Typed links between cards no longer exist as an active feature. An upgrade copies any stored links into an installation-local inert record before dropping the active representation; that copy resolves no milestone, starts no work, joins no plan, and never appears in a published board or an exported workflow. Coordination between cards is expressed as gates in a plan.

## Limits

A plan is local to its Hub and spans that Hub's boards and projects, so there is no cross-Hub or shared-plan execution, no visual editor, and no manual bypass of a gate. Start requires the reviewed revision, not an automatic consequence of saving, and the host never moves a card because of a plan. Stopping a plan never moves a card and starts nothing new, and deleting a card leaves any gate that names it reported as an invalid reference rather than waived.
