# Tasks

## 1. Reproduce and correct the stalled first start

- [x] 1.1 Add a deterministic host regression that gates the admitted worktree job and queues a later tail for the same task. Show whether settlement is missed after both finish, with the worktree ready but no first conversation. If the incident-shaped test reaches a different blocking boundary, isolate that boundary and record the failing repro without using the owner’s profile.
- [x] 1.2 Fix the confirmed blocking path at its source. Verify the repro settles and creates the first conversation and admits the instruction once; cover successful settlement, recorded failure, and disposal of outstanding waits.

## 2. Require explicit, complete creation inputs

- [x] 2.1 Update the create_card declaration and runtime validation. Test missing and whitespace-only inputs in both chat contexts, wrong or disallowed destinations, and no card, attachment write, or execution on rejection. Verify explicit cross-board creation and unchanged contextual board reads.
- [x] 2.2 Update affected tool test callers to pass complete arguments; retain coverage for project scope, attachments, pre-mutation cancellation, and auto mode without changing the manual creation rules.

## 3. Separate the receipt from execution and expose the outcome

- [x] 3.1 Record the creation-time first-start intent and return persisted identity and scope without awaiting worktree, conversation, or dispatch. Verify with gated preparation and dispatch, including a queued workflow save, a board without an agent instruction, and an independent unrelated tool call.
- [x] 3.2 Use the existing first-execution path from a host-owned background attempt. Test single dispatch for the original entry and no stale or duplicate dispatch when the card moves, the workflow changes, or a start competes with the background attempt. Preserve scripted activation and the manual countdown.
- [x] 3.3 Expose the result through get_card without blocking on the first-start attempt. Test pending, dispatched, not applicable, and actionable preparation or dispatch failure on the same saved card, plus restart reconciliation without blind resend or erasure of the card. Before using or changing any DSH host API, check its pinned declaration for deprecation.

## 4. Document and verify

- [x] 4.1 Update docs/user/agent-tools.md with the required inputs, receipt semantics, and separate lookup; run pnpm run check.
- [x] 4.2 Run the affected deterministic host/tool, worktree, scripted activation, and manual first-start checks plus strict OpenSpec validation. Keep acceptance evidence local and uncommitted; no visual verification is required unless the implementation unexpectedly changes UI.
