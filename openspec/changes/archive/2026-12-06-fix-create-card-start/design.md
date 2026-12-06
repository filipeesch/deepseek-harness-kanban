# Design

## Context

The product tool currently awaits card persistence, worktree preparation, first conversation creation, and prompt admission as one operation. In the reported case, a card had a ready worktree and an unresolved initial entry but no conversation. That narrows the failure window without proving the exact cause. In the worktree coordinator, the admitted job notifies settlement, but that notification is skipped while a newer per-task tail exists. Removing that last tail does not itself notify settlement. This is a concrete missed-wakeup path to verify with a forced interleaving; do not assume it explains the live incident until reproduced. The manual creation path has its own existing countdown and is not being redesigned.

## Goals / Non-Goals

**Goals:** Decouple the saved-card receipt from the agent start; make the actual start outcome observable; verify and correct the stalled first-start path.

**Non-Goals:** Changing the manual form or countdown, replaying the owner's session, adding a new public tool, or changing script activation, preset allowlists, or the logic of unrelated board-scoped reads. The owner explicitly chose to proceed without UX Designer sign-off; no user-interface states or breakpoints change.

## Decisions

1. **Validate at the tool boundary.** Mark both arguments required in the tool declaration and explicitly reject whitespace-only values in execution. Preserve valid Markdown as given. Use the supplied board for existing project-scope checks and validate before attachment resolution or mutation. Do not tighten shared task persistence: manual cards and existing cards keep their current rules.
2. **Capture background intent at creation.** Associate the receipt and startup intent with the persisted initial entry and the instruction the creation actually used. Do not recalculate eligibility from the caller’s board or an out-of-date workflow snapshot. Use a host-owned background path for worktree, conversation, and existing prompt admission; keep waits outside the global mutation lane where feasible, and use existing task serialization and entry guards to avoid duplicate work or a stale dispatch. Do not tie an admitted start to the calling turn’s lifetime. Keeping one synchronous result, even bounded, was rejected because it delays the card receipt on unrelated startup work.
3. **Project the result on the existing detail read.** Use a small entry-linked tool start record or existing durable state where it can distinguish pending, sent, failed, and not applicable. A sent result means native prompt admission, not completion of the agent's work. Record actionable failures without erasing the card or retrying. Reconcile interrupted pending state or any existing durable admission evidence on restart, without blindly resending an unconfirmed prompt. Older and manually created cards require no backfill or new automatic start. Keep background state out of the manual form and avoid a new status endpoint.
4. **Fix settlement, not just the caller wait.** Exercise the real transition from admitted worktree work to idle when another per-task tail follows it. Notify waiters when the last settlement blocker disappears, preserve the recorded failure for failed operations, and cover queue disposal. If the forced repro shows another blocking boundary, isolate that boundary in the same card-to-conversation path and fix it with a failing-then-passing regression. An outer timeout or a detached promise alone does not repair delivery of the original instruction.

## Risks / Trade-offs

- A workflow edit, move, or delete can overtake preparation. Recheck the exact entry and current context before side effects and dispatch; never send the stale instruction into a replacement entry.
- A hanging native call can still delay the background attempt. Keep the receipt and status read independent of preparation and make errors distinguishable from a pending or admitted start. Do not report a timeout as a confirmed refusal when native admission is unknown.
- Existing callers may omit either newly required parameter or interpret a successful create reply as a successful start. Update the tool guidance, test callers, and agent tools guide in the same change; consumers check the saved ID with `get_card` rather than repeating creation.
