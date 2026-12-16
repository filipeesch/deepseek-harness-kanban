# Coordination Plan authoring

A Coordination Plan is Hub state written by the seven plan tools, not a plan file. It is the deterministic dispatcher: you author, once, what every card must do in every stage it can reach, and the host delivers it when that card's turn comes.

## Context per card and stage

- Write one gate for each agent stage a card is in or can reach. Its context is one sentence of at most 300 characters, phrased as the action to take on arrival (`start now`, `merge the work in flight of card X, then continue`).
- A card woken in a later stage gets a different sentence than one woken at the start of the flow. Decide it per card.
- Stages that run a script or carry no instruction need none.
- Start is refused while any context is missing and names each card and stage. `validate_coordination_plan` lists the same gaps, so validate before you ask to start.

## Start message and limit

- The start message is one short general line of at most 300 characters (`start your work`, `resume your work`). Never put a card-specific rule in it.
- `max_parallel` is an integer from 1 to 20 (default 6).
- Start of the exact reviewed revision refuses an already active plan, blocking validation findings, and a plan with nobody to wake and nobody already woken.

## Entry, milestones, and slots

- A card moves to its destination at once when it declares a transition. The plan holds that stage's instruction and your context until every milestone is proven and a slot is free, then delivers them together, once.
- A milestone is proven when its entry is released, not when the card arrives in the column.
- A gate with no milestones releases at once and carries only its context.
- A slot is occupied only by a card that is working. A paused card, one waiting for the person, one held by a gate or the queue, one whose own stage waits for a milestone, and a finished one give the slot back. A card that resumes after a pause with no free slot goes to the end of the queue; a card whose milestone was proven returns ahead of cards that never started, the one that started first going first.
- Lowering the limit changes admission only; nothing is interrupted.

## Changing the limit and waking again

- To change the limit or the message, stop and start again. A card already woken is never woken twice, so nothing is re-sent to cards already working.
- Reopen a finished member with `reopen_members` to wake it again.
- Stop allots a halt message with `halt_in_flight`; the host never interrupts a running turn.

## Validating and asking about parallelism

- `validate_coordination_plan` judges the plan as Start would, in every state; an active plan is judged as the Start that follows a Stop. Pass the `max_parallel` you will give Start: the result states the limit it assumed.
- `suggestions` is a separate list of questions. It appears for a plan of at least four members whose cards wait on each other so that fewer than the limit can work at once, and it names at most three gates to reconsider. Ask the person whether each dependency is real, then move the milestone to an earlier stage or remove it with a patch. A suggestion never blocks Start and never changes `ok`.

## Reading the plan

- `get_coordination_plan` returns a summary. A card listed as woken-not-moved has not acted on its wake: write to it with `send_task_message`. A line without `ready` shows the first milestone the card waits for (`blockedBy`) and how many more (`moreMissing`).
- Pass `include: "full"` to read every gate with its paragraph before a patch.
- `members` is always the list of identifiers; the eligibility report is `wakeReport`.
