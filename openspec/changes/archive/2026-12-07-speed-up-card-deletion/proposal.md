# Proposal

## Why

Cards can spend minutes in “Checking…” before cleanup starts, delaying their removal and the cards queued behind them. A live diagnosis points to the worktree-sharing checks, while the initial isolated comparison did not show a repeatable individual speedup; users also need confidence that successful deletion leaves their chats archived and readable.

## What Changes

- Reduce avoidable Git repository and conversation idleness reads in the existing deletion flow. Keep the session ownership checks authoritative; this delivery does not claim a verified latency improvement for representative individual or bulk deletion.
- Preserve the existing confirmation, progress, failure, and recovery flow. The board remains usable and a card is not hidden or reported deleted before success. Keep the existing safety checks, repository queue rules, and restart behavior.
- Verify that successful deletion takes each retained top-level task conversation out of DSH's active list and makes it available in the existing archive with its history intact. Fix any confirmed integration defect within the plugin; leave unrelated conversations unchanged.
- No sidebar or board redesign, new labels, breakpoints, early hiding, historical cleanup, or migration. The owner explicitly chose Propose without separate UX Designer sign-off; no new visual design was approved.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `task-lifecycle`: Make the expected native active/archive list outcome explicit. The repeatable latency target remains deferred, not part of the synchronized product contract.

## Impact

- Kanban host deletion preflight, checkout-sharing checks, and native session integration as supported by measurements. Individual, bulk, and agent admission use the same path; worktree-only removal shares some helpers and needs regression coverage if those helpers change.
- Host regression tests and isolated DSH end-to-end coverage. No new public command, storage format, host dependency, or UI contract beyond the expected archive state.
