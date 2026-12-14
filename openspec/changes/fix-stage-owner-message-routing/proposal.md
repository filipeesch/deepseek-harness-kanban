# Proposal

## Why

Since agent stages run in their agent's own conversation, a task message that names no agent still lands in the task's main conversation. During an agent stage this wakes a conversation that does not own the stage, so two conversations execute in parallel and write the same artifacts. It was observed on a 3P Execution card: orchestrator messages sent during Explore and Propose (owned by the Principal Engineer agent) woke the Software Engineer main conversation four times, with about four minutes of simultaneous execution inside one Principal turn range and duplicate OpenSpec artifacts. The same card also showed an empty main conversation created when the card moved into an agent stage, which the first-conversation rules say must be only the stage owner's conversation.

## What Changes

- A message that names no agent SHALL be delivered to the conversation that owns the target task's current stage: the declared agent's conversation for an agent stage, the main conversation otherwise. This applies to a message to another task, to the sending task, and to a standalone send.
- An explicit agent keeps its exact meaning, and the reserved `main` agent identifier SHALL address the main conversation whatever stage the task is in. **BREAKING**: a caller that relied on "no agent means main" while the target is in an agent stage must now pass `agent: "main"`.
- A message held with `deliver_at` and no agent SHALL be held for the conversation that owns the destination stage, resolved when the message is held. Messages already held keep their stored recipient.
- A reply SHALL reach the conversation that asked: the model-facing header of a message sent from the main conversation names `agent "main"` as its reply handle, so a reply is not captured by the stage owner of the asking task.
- Moving a card into an instructed agent stage, or running its card action, SHALL create only the conversation that owns that stage, never an additional main conversation. `conversation.create` accepts an optional stage identifier for this purpose.
- A stage notice delivered to a conversation that does not own the current stage SHALL state, as a fact, which conversation owns it, and no longer says its entry instruction "has not been sent in this conversation". The conversation stays open and keeps answering normally. The `set_next_transition` description says that a conversation that does not own the stage declares a transition only when the user or the owning conversation explicitly asks. This is guidance only: the host adds no new refusal, and it already ignores a non-owner's completed turn for advancing.
- Tool descriptions, user documentation, and the workflow-design skill reference stop describing "main by default".

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `task-messages`: default recipient follows the stage owner, `main` is addressable explicitly, held messages resolve their recipient from the destination stage, and the reply handle of a main-conversation sender is explicit.
- `kanban-board`: the execution preparation after a move or run action creates only the conversation that owns the entered stage.
- `task-conversations`: a cross-card message needs the main conversation only when it resolves to it.
- `stage-orientation`: the stage notice names the owning conversation to a conversation that does not own the stage.
- `product-tools`: the `set_next_transition` declaration states the non-owner rule.

## Impact

- Host: `src/host/inter-card-messaging.ts`, `src/domain/conversation-role.ts` (new helper), `src/host/app.ts` (`conversation.create` command), `src/shared/task-message.ts` (reply wording), `src/shared/types.ts` and `src/remote.ts` (command shape), `src/host/tools/messages.ts` (tool text).
- Stage notice: `src/host/stage-notice.ts` (and its registration) state ownership; `src/host/tools/transitions.ts` carries the non-owner wording.
- Client: `src/client/execution-preparation/preparation-run.ts` and `use-execution-preparation.tsx` pass the entered stage.
- Docs and skill text: `docs/user/agent-tools.md`, `docs/user/conversations.md`, `docs/user/workflows.md` (ownership of a stage), `presets/skills/kanban-workflow-design/references/agents-and-stage-conversations.md`.
- No persisted data shape changes, no new screens, no dependencies.
