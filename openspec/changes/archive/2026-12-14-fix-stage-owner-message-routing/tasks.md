# Tasks

Test setup: this worktree has no `node_modules`. Symlink the project's one temporarily (`ln -s <project>/node_modules node_modules`), run the suites, and remove the link before committing. Never commit it.

## 1. Recipient resolution rule

- [x] 1.1 Add a domain helper in `src/domain/conversation-role.ts` that returns the agent to address from the workflow, the requested agent (absent, `main`, or an agent), and a stage identifier: `main` or an agent-less stage gives undefined (main), an explicit agent gives that agent, an absent request gives the stage's agent. Verify with a unit test in `tests/domain` covering absent/`main`/explicit agent against an agent stage, a no-agent stage, and an unknown stage.

## 2. Immediate message routing

- [x] 2.1 In `src/host/inter-card-messaging.ts` use the helper in `send` (target task, using the target's current stage), `sendStandalone`, and `sendWithinTask` so an unaddressed message to an agent stage goes through the same `prepareAgent` path as an explicit agent, and a main recipient keeps the existing main preparation. Verify with tests in `tests/host/inter-card-messaging.test.ts` and `tests/host/standalone-message.test.ts`: the probe scenario (stage owned by `principal`, conversations [main, principal], bare send delivers to the principal conversation and not to main) fails before the change and passes after; stage without an agent still delivers to main; `agent: main` delivers to main during an agent stage; an explicit agent is unchanged; an agent stage without an open conversation creates that agent's conversation and no main; an unavailable preset rejects the send with nothing created or delivered.
- [x] 2.2 Make the final authority check of an unaddressed send also require that the target's current stage still resolves to the same agent, refusing with the existing recipient-changed error otherwise. Verify with a test that changes the target's stage between preparation and delivery and asserts nothing is delivered.

## 3. Held message recipient

- [x] 3.1 In `sendWithinTask` resolve the recipient of a message with `deliver_at` from the destination stage when no agent is named, store it in the existing held-message `agent` field (undefined for main), and keep `agent: main` mapped to main. Verify with tests in `tests/host/inter-card-messaging.test.ts` that the held write carries the destination stage's agent, and in `tests/host/held-message-batch.test.ts` that a message held for an agent stage is released once, with the stage instruction's first step to the agent's conversation, and never reaches the main conversation. A message already held with no agent still routes to main (add a test).

## 4. Reply handle

- [x] 4.1 In `src/shared/task-message.ts` make the reply instruction of `buildTaskMessageText` and `buildSameTaskMessageText` name `agent "main"` when the sender has no agent record; leave the standalone text unchanged. Update `tests/domain/task-message.test.ts` and any message-text assertions in `tests/host`, and verify with a test that a reply built from a main-sender message, sent to a task whose stage is owned by an agent, is delivered to that task's main conversation.

## 5. First conversation of an execution preparation

- [x] 5.1 Add an optional stage identifier to the `conversation.create` command in `src/shared/types.ts` and `src/remote.ts`, and in the `conversation.create` handler of `src/host/app.ts` call the existing stage-conversation path when it is present (agent stage: reopen or create the agent's conversation; otherwise the current main path with `ensureFirst`); without it keep today's behavior. Verify with host tests that the command with an agent stage creates one agent conversation and no main, reopens a closed one, returns its model and preset outcomes, holds the entry with no conversation created when the preset is unavailable, and that the command without a stage is unchanged.
- [x] 5.2 Pass the entry's stage from `src/client/execution-preparation/preparation-run.ts` and `use-execution-preparation.tsx` to `conversation.create`. Verify with `tests/client/preparation-run.test.ts` and `tests/client/execution-preparation.test.tsx`: moving into an agent stage results in exactly one conversation requested for the stage (previously two), a no-agent stage still requests the main conversation, and the countdown targets the created conversation.

## 6. Stage ownership statement

- [x] 6.1 In `src/host/stage-notice.ts` build the notice for a conversation that does not own the current stage (`ownsStage` false for that session) with one sentence naming the owning conversation (agent name, or "the main conversation"), and for an agent stage replace the "Its entry instruction has not been sent in this conversation" status with the fact that the instruction goes to the owner; pass the ownership from `registerStageNotice`. Leave the owner's notice and the orientation block unchanged. Verify with the existing stage-notice tests (find them under `tests/host`): a non-owner notice names the owner and no longer claims the instruction is undelivered here, an owner's notice is identical to before, a decision/scripted/no-instruction stage notice still carries its status plus the owner sentence for a non-owner, and each conversation still gets its own notice once per entry.
- [x] 6.2 Add to the `set_next_transition` description in `src/host/tools/transitions.ts` that a conversation that does not own the current stage keeps answering normally and declares a transition only when the user or the owning conversation explicitly asks; add no host refusal. Verify with the transition tool tests asserting the wording and that a declaration from a non-owner is still accepted (unchanged behavior).

## 7. Tool text, documentation, and specs

- [x] 7.1 Update the `send_task_message` description and its `task_id` and `agent` parameter descriptions in `src/host/tools/messages.ts` (default is the stage owner; `agent: main` reaches the main conversation; the reply rule). Verify with the existing tool tests in `tests/host/task-message-tool.test.ts` updated to assert the new wording.
- [x] 7.2 Update `docs/user/agent-tools.md` (the "main conversation by default" sentences, the held-message paragraph, the reply paragraph), `docs/user/conversations.md` (which conversations reach main), `docs/user/workflows.md` (a stage belongs to one conversation; others answer normally and do not declare transitions unprompted), and `presets/skills/kanban-workflow-design/references/agents-and-stage-conversations.md` (address main with `agent: main`). Verify with `pnpm run check` (documentation gate) passing.
- [x] 7.3 Check `tests/e2e-dsh/kanban-messages.e2e.template.ts` and its replay override for any assumption that an unaddressed message reaches main and adjust it deterministically, without a real model. Verify by running the affected deterministic suites.

## 8. Integration checks

- [x] 8.1 Run the seven baseline suites that were green before the change (`inter-card-messaging`, `standalone-message`, `held-message-batch`, `first-execution`, `preparation-run`, `execution-preparation.test.tsx`, `task-message`) plus the new tests, `pnpm run check`, and the TypeScript typecheck, and verify they all pass. Run `openspec validate fix-stage-owner-message-routing` and verify it passes.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied; archiving syncs the delta specs into `task-messages`, `task-conversations`, and `kanban-board`.
- Never commit acceptance evidence; keep reports and probes in the ignored `.verification/` directory.
