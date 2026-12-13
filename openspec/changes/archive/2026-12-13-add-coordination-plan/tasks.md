# Tasks

## 1. Plan storage, revisions, and milestones

- [x] 1.1 Add local plan, effective snapshot, membership, gate, and stable stage-entry facts to the Hub aggregate. Test atomic placement evidence, legacy current-placement seeding, rename vs remove-and-recreate, skipped stages, and same-stage reorder.
- [x] 1.2 Implement create, atomic partial patch by ID, validation, Start, and Stop in the domain and repository. Test active edit refusal, stale revisions, deleted references, conflicting gates, reciprocal cards with reachable stages vs genuine deadlock, and effective vs pending revision isolation. Document the revision lifecycle alongside tool exposure.

## 2. Host admission and delivery

- [x] 2.1 Preserve otherwise authorized requests before placement in the confirmed and scripted drains, including the completed-turn, manual, human decision, and finalized exceptional paths. Test that a hold neither moves nor sends, a route cannot be substituted or bypassed, and pending approvals, worktree guards, scripted trust, and declared parameters are preserved.
- [x] 2.2 Add indexed host reconciliation for reached milestones, Start and startup, with exact request identity and current route/context revalidation. Test Stop versus release, changes to pending gates while stopped, superseded or invalidated requests, and two independent gates on the same card without another source turn.
- [x] 2.3 Add planned creation's atomic membership and durable first-execution hold. Test no preparation, countdown, conversation, script start, or agent wake before eligible Start, and that unplanned creation and existing Git/folder policies are unchanged.
- [x] 2.4 Freeze release revision and paragraph with entry; deliver once via native destination context or record without a turn. In host and real-composition replay tests, verify normal entry content survives, an already-satisfied gate still carries its paragraph, and faults before native admission and around result persistence recover with the same identity without blind retry. Keep pending, confirmed, unconfirmed, and no-turn outcomes distinct.

## 3. Tools and compatibility

- [x] 3.1 Expose the seven scoped plan tools, add the planner-only planned-creation argument, and project hold status in route and card reads. Test explicit revisioned Start, ordinary read-only validation, nonempty scoped patch validation, and role composition (including no manager writes and no relaxation of the planner sandbox). Update the tool reference and planner/manager guidance with the reviewed workflow, patch behavior, and distinction from task auto mode.
- [x] 3.2 Preserve legacy links in an idempotent, local inert copy before removing relation tools, projections, epic roll-up, and Relations. Test upgrade/reopen, unchanged notes and conversation deletion behavior, plan reference invalidation via both deletion surfaces, and exclusion of plan and legacy records from publication and workflow export. Update the owned docs, index, rollback guidance, and any preset references to old links.

## 4. Approved visual behavior

- [x] 4.1 Project actual holds to the shared workflow card and drawer without treating a future gate or pending delivery as a hold. Verify neutral gray with written cause and destination, remaining in the source stage, distinct missing/invalid milestone vs waiting for Start, and independent errors, approvals, and activity.
- [x] 4.2 Build the read-only planning drawer overview with revision and compact Held, Issues, and All cards views; draft and stopped views distinguish pending and last active revisions. Browser-test dozens of cards, overlapping Held/Issues, normal working members, and no expanded paragraphs in the index. Document these views in the owning user guide.
- [x] 4.3 Build the member Entry gates drawer with full per-destination paragraphs, navigable milestones, and historical outcomes. Browser-test keyboard navigation, return to filter/scroll/row focus, and stable focus under live updates. At 390 and 1280 CSS pixels in light and dark, preserve native drawer header, resizing and scroll, wrapping, and visible focus. Capture actual production UI states and explain material adaptations from the approved guide without committing evidence.

## 5. Integrated acceptance

- [x] 5.1 Run the deterministic same-card two-gate journey under the conditions in design.md: for each hold prove zero entries and zero sends while blocked, then one entry and one context delivery without an extra source turn. Include a Stop–patch–Start cycle, a preserved earlier release, and restart/recovery. Run the focused host, replay, and browser lanes in isolated profiles, run pnpm run check, and record evidence locally.
- [x] 5.2 Verify bundle and preset mounting with the isolated composition and update the package version under the release rules. Check that the upgraded product offers only the intended controls and that unplanned workflows still behave as before.

## Correction CP-APPLY-01

- [x] CP-01: fixed-point validation of all effective gates in the Hub; cyclic gates refused with the participating card/stage; stopped plans evaluated against their last-active gates; verified facts kept distinct from reachable possibilities.
- [x] CP-02/05: saved requests bound to the exact source entry and a stable destination; replacement refused, true rename followed; native pending work and context re-read before a retained or releasing placement; same-column reorder is not an entry.
- [x] CP-03: one release per entry with a pinned native identity; only a durable append confirms; queued stays pending; absent/unreadable is unconfirmed; startup reconciliation and retry reuse; manual move and scripted handoff covered; instructed scripted destinations are pending, not no-turn.
- [x] CP-04: linked creation revisions membership atomically; deferred release re-reads the live plan inside the committing transaction; released intent survives restart and clean open; scripted initial entry retained with trust and Play refusal.
- [x] CP-06: mounted planner predicate wired and proven through registration; Start authorization boundary documented as a review guard, not consent. Owner directive applied: plans are Hub-wide, members/milestones may live on any board and project of the Hub, and each step resolves on its own card's board (spec, design, docs, tools, validation, creation, release, tests updated).
- [x] CP-07: real holds (entry/scripted/first-start), authored vs effective stopped facts, frozen release paragraphs independent of live gates, and reached/reachable/invalid milestones reach domain, drawer, card marker, and workflow presentations; client unit and browser evidence.
- [x] CP-E1: dedicated isolated coordination composition replay extended to two successive declared gates on the mounted transition tool with auto mode off and two instructed destinations; each hold 0 entries/0 sends, each release 1 entry + 1 exact append of its own revision paragraph, no extra source turn; Stop-patch-Start and four native reload/reopen boundaries (held Alpha, held patched Beta, receipt fault after durable append, exact-identity reopen) confirmed without blind resend; separate manual no-agent case retained; production browser projection 15 passed.
