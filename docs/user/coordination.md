# Coordination plans

A Coordination Plan is a Hub-wide dependency map: it holds stage-entry gates across the cards of one Hub, and the harness applies them deterministically when an authorized entry reaches its destination. The planner authors the plan; the host decides when an entry may place and what context it carries. A gate can also opt into starting its member automatically while the reviewed plan is active and every milestone is proven, so a plan can coordinate cards without a source turn, auto mode, board client, or coordinator agent.

A plan belongs to one Hub and is owned by a planning card. Its owner may live on the planning board while members and milestones live on any board or registered project of that Hub; every step resolves its stage on the board of the card it names, including homonymous stage identifiers, and a destination project still follows the eligibility rules of the destination board. It is never published, exported with a workflow, or shared with a team, and its gates never decide a route, answer an approval, or execute a paragraph.

## Revisions, Start, and Stop

A plan is always at one authored revision. Creating it produces an inert **draft**: a draft moves nothing, starts nothing, and imposes none of its authored gates.

The planner patches a draft or a stopped plan in one atomic batch by stable member and gate identities. A patch that targets a stale revision is refused, and so is any patch to an active plan. Removing a member never deletes its card and never rewrites a release already recorded; it retires the gates that guarded that member's entries.

**Start** activates exactly the reviewed revision. Start needs that revision number explicitly, and it refuses a revision whose validation reports a blocking finding. Repeating Start on the already-active revision changes nothing. Start of the exact reviewed revision is the authorization for every automatic start that revision contains; an active plan is immutable, so enabling automatic start on a running plan takes Stop, patch, and Start of the new revision.

**Stop** keeps the last active rules in force while refusing new releases: a request whose milestones are all proven still waits for Start. Stop starts nothing new without moving, interrupting, or undoing a member already admitted. A stopped plan can be patched into a later revision, which the next Start activates.

A draft is validated before it is stored and again before Start. Validation reports two kinds of finding: a structure that cannot be stored, such as a gate on a card or stage that no longer exists, and an activation finding, such as a gate whose milestone the workflow cannot reach from the source card's current stage. A reciprocal pair of cards is not a deadlock: only an entry the workflow routes cannot reach is reported.

## Stage-entry gates

A gate names one member card, one destination stage, the milestones that must be proven first, and the paragraph that entry delivers. A milestone is a proven entry of a named card into a named stable stage. A stage is named by its stable board identity, so a legitimate rename keeps the reference; removing a stage and recreating it under the same identifier does not.

- A card's entry into a required stage stays proven after the card leaves it.
- A skipped stage and a same-stage reorder prove nothing.
- A card can carry several gates for different destinations; each is enforced independently.
- Two gates for the same card and destination are refused.
- An empty milestone list is a meaningful reviewed gate: it is satisfied immediately and still delivers its paragraph.
- A deleted card or stage is reported as an invalid reference rather than satisfying or dropping the milestone.

The host checks a gate before committing any authorized entry: a transition the task declared, an automatic advance, a confirmed move, a decision a person made, and a saved scripted result all pass through the same check. An unsatisfied gate retains the same authorized request where it is, with no destination entry, no destination instruction, and no substitute route. The request keeps a written reason: a missing milestone, an invalid reference, or a stopped plan. A stopped plan names only Start when every milestone is already proven; when one is not, it still names that missing stage entry so Start alone is never implied to be enough.

When the last milestone lands, when the plan starts, or when a patch or Stop changes the rules, the host re-evaluates the retained request on that change; it does not poll and does not need a turn in the source stage. A committed release keeps its own revision and paragraph even if the gate is later edited or removed. Removing a gate releases its still-valid request under the reviewed revision without delivering the removed paragraph.

A matching gate that is already satisfied at admission places normally: it never visibly holds the entry, and the paragraph still rides that entry.

## Automatic start

A gate marked `autoStart` opts into automatic start for its member while the plan is active. When every milestone is proven, the host admits the member's already configured route to the gate's destination through the same placement, gate, release, worktree, and delivery path as an ordinary entry; when the destination authors an entry instruction, the automatic start uses the instructed entry path so the instruction and the paragraph deliver together, and a destination without an instruction moves without starting an agent turn. A source stage that authors no transition list permits any other stage and therefore counts as a configured route. The paragraph is delivered once with that entry, the release records the plan revision and paragraph, and no source turn, auto mode, board client, or coordinator agent is involved. Once a gate commits a release for a member, it never starts that member again, even after Stop and Start of the same revision or when a milestone card leaves and re-enters its stage; removing and re-authoring the gate creates a new gate that may start again. A gate without `autoStart` only guards entries that are already authorized, and a draft or stopped plan starts nothing.

A plan has a `maxInProgress` limit: an integer from 1 to 20 whose effective default is 6, frozen with each activated revision. A member counts as in progress when its current stage is neither its board's initial stage nor a terminal stage, or when an admitted transition is pending toward such a stage. Automatic starts are admitted only while that count is below the limit, evaluated in the same durable transaction that admits the start; the limit counts every member in progress, including members started by a person, the Manager, or an agent, but it never blocks or moves those other starts. Satisfied automatic-start gates beyond the limit wait in a first-in-first-out queue ordered by when each gate's last milestone was proven, with ties broken by member order, and a queued gate starts in the same reconciliation in which a slot frees.

An automatic start is not attempted while its member is busy or paused: the member has an operation, a pending or held transition, an unresolved stage entry instruction, a pending question or approval, a running turn, a pause set by `pause_task`, or its project is being relocated. A gate whose destination no configured route reaches from a stage the member can occupy stays a guard and is reported as not startable now, not as an error; it starts if the member later reaches an eligible source stage. Start refuses a revision whose `autoStart` gate names a destination no configured route can reach.

Validation and Start are the authorization boundary: validation refuses an out-of-range limit and an unreachable automatic-start destination, the planner tools are the only surface that writes `autoStart` and `maxInProgress`, and a committed start keeps its own revision and paragraph if the gate is later edited or removed. A gate for a destination that designates no agent turn records the paragraph with a no-turn outcome and never hands it to a script.

## Delivered context

On release, the host freezes the plan revision and the paragraph with the entry and includes the paragraph once in the destination's normal entry context, beside the stage instruction and route details. The paragraph is context; it never becomes script input, never answers a question, and never creates an extra conversation turn.

A destination that designates no agent turn records the paragraph with a **recorded without a turn** outcome instead of starting anything. Each release keeps a separately readable outcome: **pending**, **confirmed**, **unconfirmed** (the host could not verify the delivery, for example after an interruption), or **recorded without a turn**. A retry reuses the same native request identity, so an entry is never delivered twice.

## Planned card creation

A planner can create a card for planned first execution by naming the editable plan. The card and its membership become visible together and its first execution is retained: no worktree preparation, countdown, conversation, script run, or agent turn happens until the plan is active and the card's own gate is satisfied. An ordinary creation without a plan keeps its usual behavior.

## The planning drawer

The planning card's drawer carries a read-only **Coordination plan** section. It states the plan's state and authored revision, and for a draft or a stopped plan it states the pending revision and the last active revision separately. A draft never claims an active gate hold.

Three compact views share the section:

- **Held** is the default. It lists the requests the host actually retains, with the card, its current stage, the destination, and the written reason. A future rule, a stopped plan, or a pending delivery is not a hold.
- **Issues** lists invalid references and deliveries the host could not confirm. These are independent of Held: an invalid held gate appears in both, and an unconfirmed delivery need not be held.
- **All cards** lists every member, including one that authors no gate yet, and shows a member's automatic-start state when one applies.

The index also states the plan's slots in use out of its limit. The states read distinctly: a satisfied `autoStart` gate that is queued, not startable, busy, or ready for the host's next reconciliation reads **ready, waiting for a slot** with its written reason, and a member whose release began with an automatic start reads **started automatically**. A ready gate whose only blocker is a running turn or pending user work that the board projection cannot see shows the generic reason that the host will admit the start. These are not holds and never use the workflow's hold marker. The index never expands a paragraph. It is read-only: the planner's plan tools are the only writers. The chosen view survives closing and reopening the drawer and switching tasks.

## The member drawer

A member card's drawer carries a read-only **Entry gates** section. For each destination it states the gate's state, the destination stage, the card's current stage, its milestones as navigable cards with reached, missing, or invalid state, the full paragraph, and the release history with the revision each release used. The states read distinctly: future rule, held, ready, waiting for a slot (with its reason, including the generic host-admission reason when native busy facts are not projected), started automatically, released with delivery pending, confirmed, unconfirmed, and recorded without a turn.

Opening a milestone card keeps the native drawer navigation. Returning restores the overview's view, scroll position, and the row that was focused when it survives; when the row is gone, focus returns to a meaningful control in the same overview. Live updates do not take focus or reset the view.

## Holds on the workflow

Only a card the host actually retains is marked on the workflow, with a neutral gray line that names the destination and the written reason at the source stage. A working member, a released member, a future rule, and a pending delivery are not marked, and the marker clears when the entry places even if its delivery is still pending. Error, approval, and activity signals stay independent; red remains an error signal, and color is never the only carrier of meaning.

## Retired card links

Typed links between cards no longer exist as an active feature. An upgrade copies any stored links into an installation-local inert record before dropping the active representation; that copy resolves no milestone, starts no work, joins no plan, and never appears in a published board or an exported workflow. Coordination between cards is expressed as gates in a plan.

## Limits

A plan is local to its Hub and spans that Hub's boards and projects, so there is no cross-Hub or shared-plan execution, no visual editor, and no manual bypass of a gate. Start requires the reviewed revision, not an automatic consequence of saving. Stopping a plan never moves a card and starts nothing new, and deleting a card leaves any gate that names it reported as an invalid reference rather than waived.
