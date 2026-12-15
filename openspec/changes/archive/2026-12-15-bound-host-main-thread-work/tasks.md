# Tasks

## 1. Equivalence oracle first
- [x] 1.1 Keep the current `buildRounds`/per-event algorithm as a test-only oracle and add a deterministic generator for question-bearing logs (turns, nested calls, pages, revisions, aborted turns, dismissals, shuffled arrival).
- [x] 1.2 Add the deterministic reference-log generator: 23,556 events with the measured proportions, no owner data and no model.

## 2. Linear question projection
- [x] 2.1 Rewrite `buildRounds` to use per-build indexes by call id, nested start id, and turn, with a "last entry before seq" helper; keep every ownership, revision, and completion rule.
- [x] 2.2 Use the same indexes in `turnOfCall` and `serializeEvents`.
- [x] 2.3 Add `applyAll` (one rebuild and one emit per batch) and use it in `foldRounds` and `prepareQuestions`, keeping `humanReply` collection, the forgotten-session check, and retirement order.
- [x] 2.4 Make `apply` skip the rebuild, the revision bump, and the notification for `call`, `ptc-start`, `human`, and `turn-start` that arrive above the highest admitted seq; confirm `observe` still persists them and `questionsFollow`/attention consumers still see every change.
- [x] 2.5 Property tests: batch vs per-event vs oracle produce identical rounds and serialized projection; inert events never change rounds; out-of-order and revision events always rebuild.

## 3. `read_conversation`
- [x] 3.1 Add the bounded projection reuse keyed by cut, highest seq, and event count; invalidate on conversation forget; never populate it for a refused call.
- [x] 3.2 Add the per-caller sliding-window cap (60 reads in 60 s) with `READ_RATE_LIMITED` guidance, refused before the history read, and the per-caller and per-target counters.
- [x] 3.3 Tests: page-by-page equality with the previous implementation, one projection for the pages of one read, projection again after the log grows, cursor and continuation behavior unchanged, unauthorized call leaves no cache, cap refusal and normal use.
- [x] 3.4 Update the shipped guidance (`presets/skills/kanban-project-orchestration/SKILL.md`, `presets/skills/kanban-workflow-design/references/conversation-reads.md`) and `docs/user/agent-tools.md`: read the newest page, use `limit`, page only to locate a record, never loop over the whole history.

## 4. Snapshot path and process sweeps
- [x] 4.1 Memoize `sharingSignature` per repository revision in `SnapshotAssembler`; test unchanged and changed repositories.
- [x] 4.2 Make the snapshot use the last Drive discovery and refresh in the background (stale-while-revalidate), publishing when it completes; keep the mount guard on a current proof; test stale, fresh, first-call, and refresh-failure cases.
- [x] 4.3 Make the process table reads asynchronous (Darwin and Linux) with the same timeout, buffer limit, locale, exclusions, and ownership proof; test that timers run during a sweep and that a stalled listing still fails the proof.

## 5. Diagnostics and budget
- [x] 5.1 Add the event-loop delay recorder and the per-kind work recorder (`question-apply`, `transcript-project`, `snapshot`, `process-sweep`, `facts-read`) with bounded rings and a budget-breach counter; expose them beside `snapshotMetrics()`; wire the timers around the existing calls only.
- [x] 5.2 Tests: bounded memory, disabled measurement keeps no sample and changes no output, breach counted.
- [x] 5.3 Add the fixture lane to `pnpm run check` (projection under 100 ms, average apply under 2 ms, oracle equality) and document the budget and the attach procedure in `docs/development/verification.md`.

## 6. Verification on the real Host (same method as the baseline)
- [x] 6.1 After the change is installed in the real Host without restarting it for measurement, repeat the three windows (idle; 6+ active agents; one `read_conversation` over the 23.5k-event conversation) with the same scripts and analysis, then close the inspector and confirm port 9229 stopped listening; save the `.cpuprofile`, analyses, native sample, machine context, and a side-by-side summary under `.verification/`.
- [x] 6.2 Confirm the acceptance thresholds: `projectTranscript`/`QuestionIndex` below 5% of samples; no plugin-attributable busy streak above 50 ms; event-loop p99 below 50 ms with 6+ agents; 23,556-event projection under 100 ms.

## 7. Findings outcomes
- [x] 7.1 Record the outcome of each finding (corrected, measured with no action, forwarded to DSH) in the verification summary, and write the DSH diagnosis and proposed patch for the DSH-side items as a separate document under `.verification/`, without changing DSH.
- [x] 7.2 Run `pnpm run check` and `pnpm run test:browser`; bump `version` in `package.json` as the release rules require.