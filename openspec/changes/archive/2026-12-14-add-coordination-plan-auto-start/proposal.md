## Why

A Coordination Plan today only guards stage entries: it holds an entry that someone already authorized and releases it when the prerequisite milestones are proven. It never starts a card. In the owner's live Hub, the active plan of the "projeto rust dsh" card (44 members, 40 gates, revision 1, active since 2026-12-14T13:22Z) has three gates whose milestones are all proven (RD-71 to explore, RD-75 to explore, RD-75 to merge) while the cards remain in backlog, with 0 held requests, 0 releases, and 0 destination entries. Auto mode is off on all 107 cards of that board, so nothing authorizes those entries and the plan appears not to coordinate. This is the documented contract, not a regression; the missing capability is letting a reviewed plan start a card on its own.

## What Changes

- A gate gains an opt-in `autoStart` attribute (default off). Existing and new gates without it keep guarding only.
- A plan gains `maxInProgress` (integer 1 to 20, effective default 6): the maximum number of members that may be in progress at once because of automatic starts.
- While a plan is active, the host admits the configured route of a member whose `autoStart` gate has all milestones proven, subject to the eligibility conditions and the in-progress limit, through the same placement, gate, release, worktree, and delivery path as an ordinary entry. The paragraph the planner authored for the gate is delivered once with that entry.
- Started cards beyond the limit wait in a deterministic first-in-first-out queue and start as members finish, in the same pass.
- Planner tools accept `autoStart` on gates and `max_in_progress` on plans; an active plan still refuses edits, so enabling it takes Stop, patch, Start of the exact revision.
- Planner and member drawers show the new read-only states "ready, waiting for a slot" and "started automatically", plus the plan's slot usage, reusing the approved Coordination Plan v3 components.
- Documentation and the `coordination-plans` spec are updated; the statement that a plan never starts work is replaced by the opt-in rule.

Non-goals: no auto start for gates without the attribute, no route invention or restricted-route override, no hardware-aware scheduling, no cross-Hub behavior, no new screens, no change to Manager (RD-MGR) behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `coordination-plans`: adds opt-in automatic start per gate, a per-plan in-progress limit with a deterministic queue, and the read-only states that report them.

## Impact

- Code: `src/shared/coordination.ts`, `src/domain/coordination-plan.ts`, `src/domain/coordination-view.ts`, `src/domain/schema-parts.ts` and `src/domain/hub-schema.ts`, `src/host/app.ts` (new start pass and shared move admission), `src/host/coordination.ts`, `src/host/tools/coordination-plans.ts`, `src/preset-tools.ts`, `src/client/coordination/`.
- Docs and presets: `docs/user/coordination.md`, planner skill and `docs/development/presets.md` where they state the contract.
- Data: optional fields on stored Hub records; absence preserves today's behavior. No migration rewrite.
- Compatibility: older writers ignore the fields; downgrade follows the existing pre-upgrade snapshot rule.
- UI: label-level additions inside approved components; UX Designer is not involved by the owner's decision.
