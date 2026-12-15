# Tasks

## 1. Model and persistence
- [x] 1.1 Remove `autoStart` from `CoordinationGate`, `CoordinationGateInput`, gate views, `CoordinationRelease.origin`, `PendingTransition.coordinationAutoStart`, and the schema; keep a tolerant optional read that drops it on write (`src/shared/coordination.ts`, `src/domain/schema-parts.ts`, `src/shared/types.ts`).
- [x] 1.2 Add optional `activation` (id, time, message, maxParallel) and `wakes` to `lastActive`/plan, `finished` map, gate `updatedAt`, and the `waiting-for-slot` hold reason; extend the zod schemas as optional fields; document that a plan without `activation` is legacy.
- [x] 1.3 Test: an existing Hub document with `autoStart` and plan `maxInProgress` loads, drops them on the next write, and the plan keeps guarding.

## 2. Domain rules
- [x] 2.1 Implement `wakeAnalysis` with the reasons in the design; unit-test every reason and the in-progress-behind-gate case (`tests/domain/coordination-wake.test.ts`).
- [x] 2.2 Update `coordinationInProgress` to exclude finished members; add slot reservation for woken-but-unmoved members and `wakeCap`; test limit 4 with 5 in progress and limit 1 with three ready members.
- [x] 2.3 Add the `waiting-for-slot` hold to `evaluateCoordinationEntry` and the FIFO release order (last milestone proven, then member order); test queue order and that later-stage transitions are never held by the limit.
- [x] 2.4 Once-only context: record delivered gate ids in the wake, omit the paragraph at the later release, keep the frozen revision on the release; test both orders.
- [x] 2.5 `validateCoordinationPlan`: add `no-wakeable-member` with per-member reasons; remove the `unreachable-auto-start` and limit-range findings tied to the plan attribute.
- [x] 2.6 Restricted live patch of an active plan (gate has no release and no pending transition; member not in progress and not woken; reopen); refresh `lastActive` and bump the revision in one step; test each refusal names the offender and changes nothing.
- [x] 2.7 Replace `startCoordinationPlan` and `stopCoordinationPlan` so Start refuses an active plan or no wakeable member and records the activation and wakes; Stop with `halt_in_flight` computes the affected members.

## 3. Host
- [x] 3.1 Replace `autoStartPass`/`runAutoStartPlan` in `src/host/app.ts` with a wake reconciliation pass (wake waiting members up to `wakeCap`, release slot-held exits in FIFO order); drop the `autoStart` branch of `admitEntryTransition`; keep the single-flight/again guard.
- [x] 3.2 Deliver wake and halt messages through the inter-card delivery path with the deterministic identities, creating a conversation and worktree for a backlog member and addressing the stage-owner conversation for an in-progress member; retry unconfirmed deliveries; test replay sends once.
- [x] 3.3 Test the restart mid-Start case: the activation and wake records are committed, delivery resumes once, no card is moved.
- [x] 3.4 Test: a woken backlog member that declares its own transition enters with the paragraph delivered once; a card with a pending question is never woken; a running turn is woken.

## 4. Tools
- [x] 4.1 `create_coordination_plan`: only `owner_task_id`; empty draft; receipt (id, state, revision).
- [x] 4.2 `get_coordination_plan`: add `task_id` and `updated_since`; unfiltered stays whole; include per-gate paragraph, wake and release state.
- [x] 4.3 `patch_coordination_plan`: remove `max_in_progress` and `auto_start`; add `reopen_members`; compact receipt (≤ 2 KB for one gate in a 40-gate plan, asserted in a test).
- [x] 4.4 `start_coordination_plan`: add `message` and `max_parallel`; receipt of woken members only; refuse as specified.
- [x] 4.5 `stop_coordination_plan`: add `halt_in_flight` and `message`; receipt of affected members only.
- [x] 4.6 New `mark_coordination_work_done` (own task, idempotent, refused for a non-member), registered in `names.ts` and the tool index, not in the planner or manager allowlist; update the product tool name test.
- [x] 4.7 Update every tool description to the new contract (no `auto_start`, no `max_in_progress` on patch/create).

## 5. Client labels
- [x] 5.1 Replace the auto-start state labels in `src/client/coordination/*` and `src/domain/coordination-view.ts` with woken-not-moved, waiting-for-slot, finished, and slots in use; keep native drawer navigation and focus; update `tests/client/coordination-*.test.ts*`.
- [x] 5.2 Browser check at 390 and 1280 CSS pixels, light and dark, in the isolated verification lane (`docs/development/verification.md`), evidence in `.verification/` only.

## 6. Docs, skills, specs
- [x] 6.1 Rewrite the automatic-start section of `docs/user/coordination.md` as Start wakes cards; update `docs/user/agent-tools.md` and `docs/user/presets.md`.
- [x] 6.2 Update `docs/development/presets.md`, `presets/skills/kanban-project-planning/SKILL.md`, and `presets/skills/kanban-workflow-design/references/coordination.md` (drop `auto_start`/`max_in_progress` authoring; keep each file under its size ceiling).
- [x] 6.3 Run `openspec validate coordination-plan-wake-on-start --strict` and `pnpm run check` (documentation gate included).

## 7. Acceptance
- [x] 7.1 Fixture with 5 ready gates, limit 4, 3 in progress: Start wakes exactly 1 backlog member plus the in-progress members, returns only id, title, and stage.
- [x] 7.2 Woken card declares its transition and enters with its context exactly once.
- [x] 7.3 Exit without a slot is held and released FIFO when a slot opens.
- [x] 7.4 Start on an active plan and Start with nothing wakeable are refused.
- [x] 7.5 One-gate patch receipt ≤ 2 KB on a 40-gate plan; edit of a started gate refused.
- [x] 7.6 Legacy plan guards only until its first Start.
- [x] 7.7 Finished member receives no Start, no halt, holds no slot; reopen restores it.
- [x] 7.8 Member with a pending question is not woken.
- [x] 7.9 All unit, host, tool, and client coordination tests pass with deterministic replay, with no real model and no owner profile.
