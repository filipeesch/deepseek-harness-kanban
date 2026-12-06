# Tasks

## 1. Baseline and regression fixture

- [x] 1.1 Bring the implementation branch onto an integrated base containing #115, keeping these artifacts. Verify that `git merge-base --is-ancestor 3128d3e HEAD` succeeds and that the existing first-start regression tests pass. Do not rewrite shared history.
- [x] 1.2 Add a deterministic contract test fixture with a calling card and a destination card on two boards. Check required fields on the emitted schemas for all audited write tools, including nested relation fields; use the registered host dispatch path where available for missing/wrong-type inputs, and assert runtime refusals and durable state separately.

## 2. Card creation, editing, and deletion

- [x] 2.1 Align `create_card` guidance with its required values and board project eligibility. Verify that missing, blank, unknown, or ineligible inputs fail before card, attachment, or first-start side effects; verify that a valid request creates exactly one card on the named destination board and returns the saved receipt while a controlled first start is still pending. Keep the #115 lifecycle tests passing.
- [x] 2.2 Require an explicit nonblank target and document each edit argument and the at-least-one-change rule. Verify refusals for omitted, empty, whitespace-only, and unknown targets, no-op patches, and unconfirmed removals, with no text or attachment changes. Verify valid edits to the calling card and the other board's card, attachment-only edits, description preservation on omission, and clearing with an empty string.
- [x] 2.3 Require an explicit nonblank `task_id` and required `confirmed` in `delete_card`. Verify omission, blank and unknown IDs, missing/false confirmation, and Hub mismatches cause no consequence read or admission as appropriate. Verify explicit own-card and same-Hub cross-board deletion with the existing preflight, cleanup, and cancellation tests.

## 3. Other audited writes

- [x] 3.1 Align note, relation, pause, and resume declarations with their existing scopes, required fields, limits, and conditional inputs. Reject explicitly blank task IDs on note writes, pause, and resume without changing intentional omission in task conversations. Verify missing/blank targets, invalid note patches, tag clearing, invalid relation batches, and pause reason boundaries against the stored results.
- [x] 3.2 Align transition declaration and clear guidance with the current-task scope, nonblank reason limit, and scripted parameters. Verify invalid input leaves the recorded transition unchanged and a valid no-target clear and valid declaration are still accepted.
- [x] 3.3 Correct message and parameter guidance for the target task, target workflow agent, nonblank message, and same-task-only deferred stage. Verify delivery to a specialist on another card in the same Hub, valid same-task handoff, and no delivery or hold for a blank target or a stage named on another task. Keep existing reply and delivery behavior intact.

## 4. Documentation and verification

- [x] 4.1 Update the agent tools guide and any affected shipped tool-use guidance for explicit targets, conditional arguments, and migration. Verify no preset tool allowlist or UI changes; run the documentation gate and distribution tests with the version bump required for an installed-artifact change.
- [x] 4.2 Run the affected deterministic host and tool tests and `pnpm run check`, plus `openspec validate harden-card-tool-contracts --strict`. Use only project-owned test fixtures or isolated replay, never the owner's profile or a real model. Store any acceptance evidence under ignored `.verification/` or in Git history, and report that visual verification is not applicable.