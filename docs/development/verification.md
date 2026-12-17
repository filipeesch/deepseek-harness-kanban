# Verification

## Acceptance boundary

Acceptance checks this plugin's public DSH extension-point contracts, its own product state machine, real temporary Git repositories, client integration tests, and isolated real DSH composition lanes. Native conversation, model, scheduler, and history engines remain DSH responsibilities and are not requalified here.

Acceptance uses a scripted, test-only model adapter. No real-model request is part of the acceptance path, and a real-model end-to-end conversation is not claimed.

## Fast gates

`pnpm run check` covers both TypeScript programs, the full vitest suite, the documentation gate, and the build. `pnpm run test:browser` is the separate Playwright harness. Keep both separate: the check stays portable, and the browser harness needs its own browser install. See [Setup](setup.md) for the commands.

## Composition scenarios

The manual lane selects one scenario with `--only`: `background-delete`, `board`, `conversation`, `deletion`, `hubs`, `schedules`, `override`, `native-drawer`, `sidebar`, `auto-run`, `auto-mode`, `declared`, `create-start`, `prepare`, `board-model`, `project`, `messages`, `history`, `workflow-architect`, `planner`, `scripted`, `sharing`, `deletion-perf`, `archive-outcome`, `question-notice`, `question-revision`, `question-scroll`, or `transit`. Running without `--only` flattens every group.

## Isolated web instance

Do not run UI smokes against the desktop app, the owner's `~/.dsh` profile, or the owner's board and session data. Use a throwaway `DSH_HOME` and a profile cloned from the shipped web template. This is a separate test backend; it does not update or replace an existing GUI.

1. Build the current worktree with `pnpm run build`.
2. Create an isolated profile. `DSH_BIN` names the `dsh` executable: the CLI inside the DSH app bundle on macOS, or the equivalent executable on another platform.

   ```sh
   export SMOKE_HOME=$(mktemp -d)
   export DSH_BIN="/path/to/dsh"
   DSH_HOME="$SMOKE_HOME" "$DSH_BIN" kanban-smoke --from-default-profile web --dump-config
   DSH_HOME="$SMOKE_HOME" "$DSH_BIN" plugin --profile kanban-smoke add link:"$PWD"
   ```

   Verify `$SMOKE_HOME/profiles/kanban-smoke/package.json` contains `dsh-kanban` in `dsh.profile.bundles` and links to the current worktree.
3. Start the instance in a managed background job and keep the printed loopback token URL out of screenshots, logs, evidence, and chat.

   ```sh
   DSH_HOME="$SMOKE_HOME" "$DSH_BIN" kanban-smoke --no-open --port 0
   ```
4. Use Playwright from the repository. Open the token URL, choose **Continue** on the Preview Notice, and press Escape to dismiss **Get started** (do not enter credentials). Open **Kanban**.
5. Exercise the smoke checklist:
   - New task starts with an empty, required project select, including with a project filter active.
   - A drawer stage change to an instructed stage for a task that already has a conversation moves immediately, stays in the current section, and shows the cancelable five-second countdown; **Cancel** leaves the move in place and restores the card play action.
   - The card and drawer countdowns both cancel; a reload during the window sends nothing and restores the play action.
   - Unsent composer text and attachments are untouched by the timed send.
   - A task without a conversation presents the worktree question before an instructed move or the card play action: it asks about the worktree when none exists, closes on the answer, and then moves or sends while the checkout and the first conversation are prepared in the background. The countdown is armed once that conversation exists, and no model step is presented. Canceling the question leaves the card in place and creates nothing. A failed background creation reports on the card and leaves the entry unresolved.
   - A task whose worktree binding is preparing or in error does not move and does not execute from that preparation; the dialog explains that the binding must be resolved in the Git section and offers no create or continue action.
   - For a task that already has a conversation, the card play action sends the stage instruction without a dialog, leaves the stage and position unchanged, and disappears after a prompt is sent.
   - The play action is hidden without an unresolved instructed-stage entry.
   - A later instruction does not add another task-context message.
   - A new conversation receives its own first-turn context, visible as the inline native task-context row in the drawer and ordinary native Chat.
   - A delivered stage instruction appears as its own collapsed native context row whose summary names the entering stage; expanding the row shows the orientation block and the instruction, and no user message records it.
   - A task moved without an instruction reaching its conversation shows one collapsed stage notice row before the next input; expanding it shows the orientation block and no instruction text, no user message records it, no turn starts from it, and the conversation title does not change because of it.
6. The isolated instance has no model credentials. A send fails after the pre-step with `MISSING_CREDENTIAL`; this is acceptable for UI and context-log checks, but not for model execution. Verify context injection in the isolated session log under `$SMOKE_HOME/sessions` and in the inline native task-context, stage-instruction, and stage-notice rows.
7. Capture screenshots and a short report under `.verification/`; never include tokens, credentials, or owner data. Stop the background job and remove `$SMOKE_HOME` when finished.

The plugin claims the plugin-owned `kanban-task` message with an exclusive visible Chat Definition and delegates rendering to the host's context-row component. The row is therefore part of the native chat flow in both the drawer and ordinary native Chat; the native `kanban-task` message remains the model-facing record. A delivered stage instruction and a stage notice are claimed the same way: an exclusive Chat Definition over the plugin's own message source, delegating to the host's native context-row renderer with an inline fallback. Do not expect a separate overlay in the Kanban **Conversations** panel.

## Deterministic model traffic

The real-composition lane runs with replay-only model fixtures and either a committed session fixture or a hand-authored `tests/e2e-dsh/**/replay.override.json`. Never call a real model in acceptance checks, and never record against a personal profile.

## Appearance evidence

For appearance evidence, switch `page.emulateMedia({ colorScheme: 'light' | 'dark' })`, confirm the host `data-ds-dark-theme` state, assert the host theme tokens and contrast that the plugin actually renders, and store screenshots under `.verification/`.

## Snapshot cost profile

Profile the running Host with the Node inspector: send `SIGUSR1` to the Host process to open its inspector, connect to the inspector endpoint, run `Profiler.enable`, `Profiler.start`, wait 30 seconds while six or more task conversations are active, then run `Profiler.stop` and save the returned `cpuprofile` under the ignored `.verification/` directory.

Attribute inclusive samples to `KanbanApp.snapshot` -> `scriptedSummaries` -> `ScriptedSurface.summaries` and to `structuredClone`, and read garbage-collection and idle shares from the same profile. Use the same Host data, task count, active conversation count, and sampling interval for every comparison.

The reference baseline for this procedure is a 30-second profile of 152 tasks across three Hubs: 69.3% of samples under the snapshot clone chain, 15.6% in garbage collection, and 7.5% idle. The acceptance targets for the snapshot cost are at most 5% under the clone chain and at least 50% idle under the same load.

`KanbanApp.snapshotMetrics()` is the diagnostic read for published snapshot cost: it reports the count, latest, maximum, 95th percentile duration, and per-second rate of snapshot assemblies over the elapsed span of the retained samples, capped at a 30-second window. Each duration is wall time for the snapshot assembly, including any awaited work. The accessor copies no state and performs no I/O, and it is neither a wire message nor a setting.

## Hub transfer work

Export and import of a Hub stream large session logs, so the work is cut by size instead of by count: both session loops return to the event loop after about 256 KiB of serialized or parsed text, however many events that is. `tests/host/workflow-transfer-budget.test.ts` asserts that bound as bytes per turn, because a wall-clock limit on a shared machine measures the scheduler as much as the code; the test fails when either yield is removed, and it logs the measured longest turn on every run. Large bundles and attachments never pass through the main thread: Git writes a bundle to a file and the attachment store streams with backpressure.

## Main-thread responsiveness budget

Synchronous plugin work on the Host main thread is budgeted at 50 ms per unit: one question-projection event, one transcript projection, one snapshot assembly, one process-table sweep, or one conversation-facts read. With six or more active conversations, event-loop delay p99 is budgeted at 50 ms. Projecting the deterministic 23,556-event reference log takes under 100 ms, and applying one event to it averages under 2 ms. The deterministic fixture lane is `tests/host/host-responsiveness-lane.test.ts`, which `pnpm run check` runs with the rest of the suite; it builds the reference log without a model, network, or owner data, runs it with six active conversations, and fails when either budget or the previous-algorithm equality check regresses.

`KanbanApp.hostMetrics()` is the diagnostic read beside `snapshotMetrics()`: it reports event-loop delay p99 and maximum over the recent window, the count, latest, maximum, 95th percentile, and budget-breach count for each work kind (`question-apply`, `transcript-project`, `digest-project`, `transfer-export`, `transfer-import`, `snapshot`, `process-sweep`, `facts-read`), and the recent `read_conversation` counts per caller and target conversation. `question-apply`, `transcript-project`, `digest-project`, `transfer-export`, and `transfer-import` time one synchronous computation (for a transfer, the serialization or parse of one session event, so a long log is many small samples); `snapshot`, `process-sweep`, and `facts-read` are wall-clock durations of whole operations that await storage, child processes, or host services, so a breach on those kinds includes waiting time and is not proof of main-thread blocking; event-loop delay is the blocking signal. Reading resets the event-loop window and keeps a bounded ring per kind. It copies no state, performs no I/O, and with measurement disabled keeps no sample and changes no published snapshot or output. The `read_conversation` page-read cap is always enforced, including when measurement is disabled; only its counters are gated. A `get_conversation_digest` call counts against the same per-caller allowance, and its synchronous fold is recorded as `digest-project`. Whole-record recovery reads are exempt from the page cap, counted for the diagnostic, and bounded by a separate cap of 2,000 recovery reads per caller per 60 seconds.

To verify responsiveness on a running Host, attach the Node inspector without restarting it: find the Host process, send `kill -USR1 <pid>`, read the inspector target list at `127.0.0.1:9229`, connect to its WebSocket, and run `Profiler.enable`, `Profiler.setSamplingInterval(1000)`, `Profiler.start`, a 30-second window, and `Profiler.stop`. Repeat for an idle window, a window with six or more active agents, and a window containing one `read_conversation` over the large conversation. Save each `.cpuprofile` and its self/inclusive frame analysis, take `sample <pid> 5` for the native stack, record the Host CPU/RSS, swap, load, loopback traffic, and TCP connections, then close the inspector with `process._debugEnd()` and confirm port 9229 no longer listens. Keep the evidence under the ignored `.verification/` directory.

## Stored question projection

The durable projection of a conversation's questions keeps every event that is not a `call` or `ptc-start`, the `call` or `ptc-start` events a kept page or revision page names, and every `call` of a turn with no later `end`. A record containing a `revision-request` keeps every event, so revision evidence stays whole across the legacy turn lookup. Calls of ended turns that no stored page names are dropped. A conversation with no events and no dismissed turns has no record: the host removes it instead of saving an empty record.

A compacted record is recoverable: the canonical conversation history replays into the question index and rebuilds every dropped event, so compaction never changes a round, revision state, completeness, or dismissal. At startup the Host rewrites stored records in the background, one record per conversation on its persist lane, writing only when the compacted record is smaller, removing a record left empty, keeping the original when a write fails, yielding between records, and stopping on shutdown or abort. Each record's synchronous compaction stays within the main-thread work budget.

## Host responsiveness acceptance

The same lane runs a plan of 100 members whose gates form a chain over a frozen Hub of 250 tasks, computes its validation with the critical path, the width, and the per-member blocks of the summary, and fails when any run copies a Hub or reaches 50 ms of synchronous work.

Using the attachment and sampling method above, run one 120-second window with a coordination plan of at least 40 members active, recording the active agent count, load average, plan size, and date with the profile under the ignored `.verification/` directory. Compare measured values with these absolute thresholds rather than with a before/after ratio: `structuredClone` under plugin frames below 0.3% of the window; `findTask`, `findTaskBySession`, `HubRepository.get`, and `HubRepository.list` each below 0.3%; no main-thread run attributed to the plugin of 100 ms or more; plugin inclusive frames, excluding `policiesFor`, projection reads, and process spawn, below 2%; and event-loop delay p99 below 50 ms in each 10-second window. A full heap snapshot under comparable load attributes less than 50 MB to the Hub-skill service and less than 40 MB to the question `sessions` table, with the question store as a whole below 60 MB. The Host restart onto a new build and the full heap snapshot each need the owner's authorization at that moment.

## Copy and parse cost

The cost of copying Hubs and of parsing workflow documents is judged by counts, not by elapsed time, because wall-clock milliseconds on the Host move with machine load. `tests/host/hub-copy-and-parse-cost.test.ts` counts `structuredClone` calls over a 150-task Hub: a worktree default, a worktree-store read, a snapshot assembly, and a Hub write make no Hub copy beyond the single one that persists the record (plus the transaction's own working copy), and the storage adapter hands its record to the storage domain without copying it. `tests/domain/workflow-parse-facts.test.ts` counts parses: a workflow text is parsed at most once while it stays in the bounded cache, and a cached result equals a fresh parse, including its errors. `tests/host/attention-coordinator.test.ts` counts conversation-fact reads per reconcile tick. None of these assertions reads the clock.

To compare a build with another, run the same fixed sequence of operations on a 150-task Hub and record, per operation, the number of Hub copies, the number of parses, and the CPU time from `process.cpuUsage()` (user plus system), together with the load average. Counts decide; CPU time supports them and is only comparable at similar load. Keep the results under the ignored `.verification/` directory. A profile of the running Host, when one is taken, is compared the same way: by the plugin's CPU time and call counts, with the load recorded.

## Evidence policy

Acceptance evidence is never committed. Screenshots, reports, raw QA JSON, and native conversation content belong in `.verification/`, which is ignored, or in Git history. A tracked document never carries a test count, run timestamp, or build fingerprint. A failed historical run is not relabelled a pass, and a time-scoped resource observation is not rewritten as current evidence.

## Host limitations

Native Files and the sandbox origin are not migrated by a working-directory change. Actual policy and confinement can deny operations. An unreadable native record prevents safe shared-target exclusion and therefore physical cleanup in that profile; that is a safe refusal, not a reason to weaken checks or repair native data.