# Coordinated Batches

Use `preview_workflow_batch` with `boards` when one agreed change spans related boards of the same
Hub. Send a bounded list of distinct boards, each with its ordered operations, and one
`expected_revision` for the Hub. The preview composes and reviews every board from that single Hub
snapshot. It returns a `manifestSha256` binding the reviewed revision, the board identities, and
every exact candidate; `boards` lists each board's name and digest, and the first board's candidate,
diff, report, and impact are readable directly.

Read any other board through the same preview with `board_id`, `part`, `offset`, and `limit`.
A single-board batch keeps the original `board_id` and `operations` form and its original receipt.

An invalid, duplicate, missing, or out-of-Hub member names the board, and the preview issues no handle,
so no member is stored and no partial set is reviewed. Nothing is written before the commit.

## Apply the exact set

Review each board's candidate and impacts with the person, then obtain explicit approval of the set.
Apply it with `apply_workflow_batch` and `expect_sha256` set to the manifest digest. The whole set
becomes visible in one Hub transaction at one revision, or none of it does. A stale Hub revision, a
mismatched digest, an invalid candidate, or a failed write saves nothing and releases no instruction
update. `verified: true` means every stored digest matches its reviewed one, and `committedRevision`
is the revision that write reached. Publishing stays a separate manual action.

## Instruction notices the commit releases

A committed edit to a stage instruction also notifies the cards already in that stage entry. Each
responsible conversation receives one labeled Kanban notice at its next already-admitted request,
naming the stage, superseding the earlier instruction, and carrying the current instruction or stating
its removal. The notice never starts, extends, or resumes a turn, and never changes a card's position,
entry, pause, or automation state. Repeated edits before delivery collapse to the latest version;
leaving the stage drops it; a preview, a dry run, or a refused write releases nothing. Do not send the
new instruction yourself with `send_task_message`: the commit is what activates it.
