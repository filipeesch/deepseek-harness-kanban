# Coordination plans

A Coordination Plan is a Hub-wide dependency map: it holds stage-entry gates across the cards of one Hub, and the harness applies them deterministically when an authorized entry reaches its destination. Start wakes free members with a message so each card can decide and declare its own transition; the host never moves a card because of a plan. The planner authors the plan; the host enforces its gates, delivers its context, and holds parallelism.

A plan belongs to one Hub and is owned by a planning card. Its owner may live on the planning board while members and milestones live on any board or registered project of that Hub; every step resolves its stage on the board of the card it names, including homonymous stage identifiers, and a destination project still follows the eligibility rules of the destination board. It is never published, exported with a workflow, or shared with a team, and its gates never decide a route, answer an approval, or execute a paragraph.

## Revisions, Start, and Stop

A plan is always at one authored revision. Creating it produces an empty, inert **draft**: a draft has no members or gates, and it starts nothing.

The planner patches a draft or a stopped plan in one atomic batch by stable member and gate identities. A patch that targets a stale revision is refused. On an active plan the planner can still edit its not-yet-started part: a gate with no committed release and no pending transition toward its destination, a member that is not in progress and was not woken in the current activation, and a finished member to reopen. A patch that touches a started part is refused with the offending identifier and changes nothing. Removing a member never deletes its card and never rewrites a release already recorded; it retires the gates that guarded that member's entries. An accepted live edit advances the revision and refreshes the active rules in the same transaction.

**Start** activates exactly the reviewed revision with a start message and a parallelism limit. It needs that revision number explicitly, refuses an already active plan, refuses a plan whose validation reports a blocking finding, and refuses a plan with no member it can wake. Start freezes the message and limit with the activation and wakes every free member: in-progress members receive the message regardless of free slots, and initial-stage members are woken only up to the free slots. The woken card receives the message as an inter-card message from the planning card, together with the paragraphs of the satisfied gates it is about to enter that guard a directly reachable destination. The card then decides and declares its own transition; the harness holds that transition until its gate and a free slot allow it. A wake record is committed per woken member and its delivery is retried with the same identity until confirmed.

**Stop** keeps the last active rules in force while refusing new wakes and releases: a request whose milestones are all proven still waits for Start. Stop moves, interrupts, or undoes no member already admitted. With `halt_in_flight`, Stop delivers its message once to every in-progress member that is not finished; the message arrives without interrupting a running turn. A stopped plan can be patched into a later revision, which the next Start activates.

A plan activated before wake-on-Start has no stored activation. It keeps guarding entries and wakes no card until it is stopped and started again.

A draft is validated before it is stored and again before Start. Validation reports a structure that cannot be stored, such as a gate on a card or stage that no longer exists; an activation finding, such as a prerequisite no workflow route lets the card reach; and a wake-eligibility report with a reason per member that cannot be woken: finished, terminal, scripted, busy, paused, pending user work, relocating, gate-pending, no-slot, or no-route. A reciprocal pair of cards is not a deadlock: only an entry the workflow routes cannot reach is reported.

## Stage-entry gates

A gate names one member card, one destination stage, the milestones that must be proven first, and the paragraph that entry delivers. A milestone is a proven entry of a named card into a named stable stage. A stage is named by its stable board identity, so a legitimate rename keeps the reference; removing a stage and recreating it under the same identifier does not.

- A card's entry into a required stage stays proven after the card leaves it.
- A skipped stage and a same-stage reorder prove nothing.
- A card can carry several gates for different destinations; each is enforced independently.
- Two gates for the same card and destination are refused.
- An empty milestone list is a meaningful reviewed gate: it is satisfied immediately and still delivers its paragraph once.
- A deleted card or stage is reported as an invalid reference rather than satisfying or dropping the milestone.

The host checks a gate before committing any authorized entry: a transition the task declared, an automatic advance, a confirmed move, a decision a person made, and a saved scripted result all pass through the same check. An unsatisfied gate retains the same authorized request where it is, with no destination entry, no destination instruction, and no substitute route. The request keeps a written reason: a missing milestone, an invalid reference, a stopped plan, or a free slot. A stopped plan names only Start when every milestone is already proven; when one is not, it still names that missing stage entry so Start alone is never implied to be enough.

When the last milestone lands, when the plan starts, or when a patch or Stop changes the rules, the host re-evaluates the retained request on that change; it does not poll and does not need a turn in the source stage. A committed release keeps its own revision and paragraph even if the gate is later edited or removed. Removing a gate releases its still-valid request under the reviewed revision without delivering the removed paragraph.

## Slots and finished members

The activation's parallel limit holds a member's transition out of its board's initial stage while the members in progress meet or exceed the limit. A member already in progress is never gate-pending and leaves the initial stage only through its own declared transition. A woken member still in its initial stage reserves a slot. A member that is finished releases its slot and is no longer woken, held, or counted.

A transition from the initial stage waits in a first-in-first-out queue ordered by when the last milestone of its gate was proven, then by member order, and in the same reconciliation in which a slot opens the earliest member is released or woken next. The host wakes waiting members only up to the free slots and never wakes a member with a pending transition, an operation, a pause, pending user work, or a relocating project. A move to a later stage after the initial one is never held by the limit. Because a declared exit is queued from Hub state without reading session facts, an earlier-ordered member with pending user work still occupies its queue position until that work clears; a later exit therefore keeps waiting even when a slot is idle, and the queue advances as soon as the pending work is answered.

A card declares its own plan work finished with `mark_coordination_work_done`. Finishing is idempotent, changes no stage or milestone, and excludes the member from wakes, Stop messages, and slots. Only the planner can reopen a finished member with a patch.

## Delivered context

A gate's paragraph is delivered to one card exactly once, either with the wake when the gate guards a directly reachable initial-stage destination that is already satisfied, or with the entry that releases the gate. The plan keeps a delivery ledger per member and gate identifier, and the wake record stores the gate identifiers it delivered; the entry release keeps the frozen paragraph and records where it was delivered, so neither a later Start after Stop nor the entry text repeats a paragraph already delivered. If a wake is dropped because the member finished before delivery, the ledger entries for that wake are removed so reopening and starting again can deliver the paragraph once. A gate paragraph edited after it was delivered with a wake is not delivered again: the release history shows the current gate text under the label **Delivered with the wake**, meaning that gate's context reached the card with the wake; the text actually sent is the paragraph that was current when the wake was committed. The paragraph is context; it never becomes script input, never answers a question, and never creates an extra conversation turn.

A destination that designates no agent turn records the paragraph with a **recorded without a turn** outcome instead of starting anything. Each release keeps a separately readable outcome: **pending**, **confirmed**, **unconfirmed** (the host could not verify the delivery, for example after an interruption), or **recorded without a turn**. A retry reuses the same native request identity, so an entry is never delivered twice.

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

Only a card the host actually retains is marked on the workflow, with a neutral gray line that names the destination and the written reason at the source stage. A working member, a released member, a future rule, and a pending delivery are not marked, and the marker clears when the entry places even if its delivery is still pending. Error, approval, and activity signals stay independent; red remains an error signal, and color is never the only carrier of meaning.

## Retired card links

Typed links between cards no longer exist as an active feature. An upgrade copies any stored links into an installation-local inert record before dropping the active representation; that copy resolves no milestone, starts no work, joins no plan, and never appears in a published board or an exported workflow. Coordination between cards is expressed as gates in a plan.

## Limits

A plan is local to its Hub and spans that Hub's boards and projects, so there is no cross-Hub or shared-plan execution, no visual editor, and no manual bypass of a gate. Start requires the reviewed revision, not an automatic consequence of saving, and the host never moves a card because of a plan. Stopping a plan never moves a card and starts nothing new, and deleting a card leaves any gate that names it reported as an invalid reference rather than waived.
