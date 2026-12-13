# Tasks

## 1. Discover sessions without fetching message bodies

- [x] 1.1 Add the detailed card conversation index and metadata-only activity path, preserving legacy fields, existing first-start recovery, compact payloads, and other activity consumers. Prove with a main or specialist owner, a side tab, and a closed session that the tool describes and projects ownership correctly and never calls the message-history reader, even for cold activity facts.

## 2. Authorize and project passive reads

- [x] 2.1 Implement and wire the shared caller/target policy from the design, using native tool dispatch restrictions and verified Hub affiliation. Test Manager and standalone Architect access, out-of-Hub and unverified callers, task-descendant non-escalation, and loss of authorization before response. Assert denial before content observation on a denied first call or continuation.
- [x] 2.2 Use the existing passive session observer to implement the allowlisted transcript and sender projection. Test committed human input, visible form pages and submitted responses, card and native agent messages, and a mixed assistant event with text, private reasoning, and a tool call. Assert no tool data, system material, automatic context, pending inbox entries, or hidden assistant parts, and no target activation for live or closed sessions.
- [x] 2.3 Implement and document the bounded visible-message count, backward cursor, and oversize recovery; prove chronological pages, no gaps or duplicates with a concurrent append, and refusal of wrong-session and invalidated anchors. Update the product-tool registration, descriptions and role guidance, including the Manager and Planner allowlists for this read only; verify installed masks still prevent card or workflow writes where prohibited and the Planner remains confined.

## 3. Deliver ordinary messages from verified standalone chats

- [x] 3.1 Extend the existing scoped task-message service and immutable sender record. Test one delivery across repeated calls, including a target that needs preparation; assert the addressed specialist or main session is correct. Test explicit addressing, no destination stage for standalone sends, refusal before preparation when initially unauthorized, and no delivery when access is revoked before native message admission. Re-run same-task, same-Hub peer, destination-stage handoff, and descendant-refusal cases.
- [x] 3.2 Render and read the actual standalone sender through the existing context row and transcript projection. Verify old records continue to render, current card senders keep existing identities, and standalone senders have no fictional card or reply address. Update the tool descriptions, the Architect guidance, and the owning conversation and task-messaging guides; verify ordinary messages retain native wake-on-message behavior.

## 4. Review and commit a coordinated batch

- [x] 4.1 Extend batch preview to compose per-board operations from one expected Hub revision and retain exact per-board review pages and a bound set digest. Verify three boards with large review parts can be reviewed without rereading live YAML, and invalid candidates, duplicate board IDs, and mixed Hubs yield no apply handle. Preserve the single-board tool contract and architect gate.
- [x] 4.2 Implement validated receipt and whole-Hub commit using one draft and the existing guards; reconcile task state that affects eligibility as part of the write. Verify exact bytes and one visible revision behind a storage barrier; stale revision, wrong or expired preview owner, mismatched digest, late validation failure, and storage failure save nothing. Verify existing script authorization, revision attribution, and no implicit publishing. Update the batch tool and Architect reference and the owning workflow guide.

## 5. Deliver committed instruction notices passively

- [x] 5.1 Persist an additive pending instruction version for occupied changed stages at the successful write boundary, with lifecycle invalidation, latest-wins coalescing, and no notice on invalid, dry, or failed writes. Test coordinated and single-board commits, aborted transactions, instruction removal, edits that do not change effective text, unaffected cards, and movement away and back.
- [x] 5.2 Implement the pinned DSH admission-only context adapter and durable deduplication from the design. Verify tool-only continuation receives the update without interrupting ongoing work, a concluded turn and idle card wait, an eligible natural request in a paused card does not lift the pause, and a nonowner or missing conversation cannot take delivery. Cover abort before append, restart after commit and before admission, restart after durable append, retries, and unrelated context refresh with no duplicate. Assert zero extra turn starts or model requests against the same deterministic input and replay without the notice.
- [x] 5.3 Reuse the native context row for a clearly labeled Kanban notice with stage, supersession, and current instruction or removal. Verify placement and expansion in the task drawer and native Chat, native light/dark styling and fallback, preservation of earlier context, and no human message or duplicate notice. Update the owned stage-notice guidance and docs.

## 6. Verify integrated behavior in isolation

- [x] 6.1 Run the deterministic DSH composition lane with the Manager and standalone Architect. Verify two small pages while appending, a denied read, no read-triggered execution, correct standalone delivery exactly once, and the isolated three-board success/refusal and notice matrix. Use the same scripted model inputs for the notice and control runs, observe the target session log and request counters, and do not use the owner's profile or live model traffic.
- [x] 6.2 Run the affected browser, host, preset, and release gates including `pnpm run check`, the changed native-context browser checks, and OpenSpec change validation. Report strict-mode warnings separately from structural validation errors. Keep acceptance evidence and UI captures in ignored `.verification/` or Git history, never in the tracked tree. Apply the repository's version rule for the changed installed artifact.

## Workflow follow-up

- Owner-approved deferrals: revalidate authorization inside DSH workspace registration, session attachment to a workspace, working-directory changes, and preset selection when the host exposes supported commit-time integration. This release retains pre-submission and pre-delivery checks; already-submitted operations may complete after access is revoked. Do not treat the deferred checks as passed.

- Obtain independent Code Review before archive and merge; preserve the normal release gates and do not imply a separate UX design was approved.
