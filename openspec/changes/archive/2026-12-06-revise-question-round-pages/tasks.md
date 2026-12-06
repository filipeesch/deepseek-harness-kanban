# Tasks

## 1. Stable Page Identity and Revision Commands

- [x] 1.1 Extend the existing question tool and projection with stable question IDs and distinct creation and replacement results. Verify that native and programmatic calls expose IDs, legacy pages retain draft keys, and replay does not add or reposition a revised page.
- [x] 1.2 Add conversation-scoped revision admission using the pinned, non-deprecated native prompt surface and a request identity distinct from answer submissions. Verify the transcript contains one ordinary user message with the question reference, reason, and that page's Notes only; cancel and duplicate admission must not send another message.
- [x] 1.3 Bind the request to its actual response turn and add revision guidance to the open-round notice without exposing other drafts. Verify queued and unrelated turns, cross-round and cross-conversation targets, late calls, and no-ID creation compatibility with host and tool tests.

## 2. Durable Resolution and Draft Integrity

- [x] 2.1 Stage valid replacements until the matching turn ends and resolve the selected and dependent pages together. Verify root-plus-dependency success and recovery with original drafts on send failure, interruption, or a turn without a valid replacement for the requested page.
- [x] 2.2 Publish the originating round's pending, failed, and updated states through the scoped feed independently of board projection. Verify reload, reconnect, task cleanup, and retry never replay the request or mutate other rounds, and that the round continues to hold auto mode until submitted or dismissed.
- [x] 2.3 Reconcile answers and drafts per stable page ID. Verify a context-only revision keeps the answer, changed wording/type/options clears the active answer including Other, attachments and Notes remain usable, and stale draft writes cannot restore an invalidated answer. Verify pending requests cannot race with dismissal or final submission.

## 3. Approved Question Dock Experience

- [x] 3.1 Implement the reason step and round-local pending and failure states using Question revision v1. Verify that Request revision is distinct from Other and Submit, Notes are reused, cancel and retry restoration work, the correct round locks, and the composer and other round blocks stay usable.
- [x] 3.2 Implement persistent review status and jumps across question pages and Additional Notes. Verify that Q1 gains context and keeps its answer, Q2 is unchanged, and Q3 requires a new answer but keeps Notes and its attachment. Verify no automatic page switch, restored stale answer, or reopened completed review, and that final Submit stays on Additional Notes.
- [x] 3.3 Verify keyboard focus and announcements, native light/dark theme, contrast and controls at 390 px and 1280 px, and the low-height fallback with long context. Use browser tests and fresh isolated runtime captures; changing a round must not steal focus or clear composer text.

## 4. Documentation and Integrated Verification

- [x] 4.1 Document Request revision in the existing Conversations guide and the tool contract in Agent Tools. Apply the release version bump for a changed installed artifact, and verify documentation and release rules with the repository checks.
- [x] 4.2 Run affected unit and browser tests and the isolated DSH composition lane with deterministic replay for native message delivery, successful dependent revision, pending restoration, and recovery. Run `pnpm run check`, affected Playwright coverage, and OpenSpec validation; keep implementation acceptance captures and results in ignored `.verification/` for technical and design review.
