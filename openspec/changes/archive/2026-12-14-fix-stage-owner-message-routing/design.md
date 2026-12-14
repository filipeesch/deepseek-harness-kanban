# Design

## Context

See proposal.md - Why. Verified facts on revision d5ef0b4:

- `InterCardMessaging` resolves a message without `agent` through `mainConversationId` in three paths: to another task, standalone, and within the sending task. It never reads the target's current stage.
- `src/domain/conversation-role.ts` already derives the stage owner (`stageConversationId`, `ownerConversationId`) and `src/domain/agents.ts` already resolves a stage's agent (`stageAgentId`). Explicit-agent sends already use the `prepareAgent` path, which reopens a closed agent conversation, creates a missing one with the agent's preset and model, and holds the entry when the preset is unavailable.
- A held message stores `agent` (undefined means main). Release and batch code compare it through `addressedConversationId`, so a stored agent already routes correctly.
- The client execution preparation sends `conversation.create` with `ensureFirst` (a main conversation) after the worktree is ready. The first execution created by the host (task creation) already creates the stage owner's conversation through `ensureStageConversation`.
- The stage notice is injected into every task conversation that was not told about the current entry (`registerStageNotice`), and for an agent stage it says the entry instruction "has not been sent in this conversation" with no mention of who owns the stage. Only the owner receives the instruction, and only the owner's completed turn can advance the task (`ownsStage` in `turn-advance.ts`). `set_next_transition` itself checks no ownership, so a non-owner's ordinary declaration is recorded and resolves when the owner ends a turn.
- A reply handle today is `agent` when the sender is an agent conversation and omitted when it is the main conversation, which relied on bare meaning main.

## Goals / Non-Goals

**Goals:**
- One rule for the default recipient, used by every send path, that cannot wake a conversation that does not own the target's current stage.
- The main conversation stays addressable by an explicit identity, so replies and deliberate main-targeted messages keep working.
- Preparation creates the stage owner's conversation only.

**Non-Goals:**
- No change to explicit-agent sends, the batch instruction pipeline, the stage entry hold, scripted or decision stages, host first-start, or the persisted task and held-message shapes.
- No attempt to serialize two conversations that the user or an explicit `agent` deliberately addresses.
- No migration of already held messages.

## Decisions

1. **Resolve the recipient agent once, in a domain helper.** Add a helper beside `conversationAgent`/`stageConversationId` that takes the workflow, the requested agent (possibly absent), and a stage identifier, and returns the agent identifier to address or undefined for the main conversation: an explicit `main` or an agent-less stage gives undefined, an explicit agent gives that agent, and an absent request gives `stageAgentId` of the stage. Rationale: the three send paths and the hold path share one rule and one unit test. Alternative considered: patch each call site inline; rejected because the paths already diverged once.
2. **The stage that decides is the target task's current stage for an immediate send and the destination stage for a held message.** For a held message the owner is resolved at hold time and stored in the existing `agent` field, so release, batching, and discard behave as for an explicit agent and no stored shape changes. Alternative: store a marker and resolve at release; rejected because it would change the persisted shape and the batch recipient comparison.
3. **Reuse the explicit-agent preparation for an agent owner.** When the resolved agent is not main, use `prepareAgent` exactly as an explicit agent does, so reopen, creation with preset and model, and the `AGENT_PRESET_UNAVAILABLE` refusal are unchanged. When it is main, keep the existing main preparation.
4. **Refuse rather than misroute when the owner changes mid-send.** For an implicit resolution the final authority check also requires that the target's current stage still resolves to the same agent; otherwise the send fails with the existing recipient-changed error and nothing is delivered. Explicit agents keep the current check.
5. **Make the reply handle explicit for the main conversation.** `buildTaskMessageText` and `buildSameTaskMessageText` name `agent "main"` when the sender has no agent record. Without it a reply from a task in an agent stage would be captured by that stage's owner instead of the main conversation that asked. The standalone header is unchanged because it has no task to reply to.
6. **Add an optional stage to `conversation.create`.** With a stage identifier the host calls the existing stage-conversation path (`ensureStageConversation`): the agent's conversation for an agent stage (reopened if closed, created with preset and model), the main conversation otherwise. Without it the command behaves as today, so the explicit plus action and every other caller are unaffected. The client preparation passes the entry's stage. Alternative: have the client skip conversation creation and let the countdown create it; rejected because the countdown must not be armed from a conversation that does not exist yet.
7. **State ownership to a non-owner conversation, as a fact.** When the notice is built for a conversation whose `ownsStage` answer is false, it adds one sentence naming the owning conversation (the agent's name, or "the main conversation") and replaces the "not sent in this conversation" status of an agent stage with the fact that the instruction goes to the owner. The orientation block stays facts-only and unchanged, and the owner's notice is unchanged. The behavioral rule (a non-owner keeps answering normally, does not execute the stage, and declares a transition only when the user or the owning conversation explicitly asks) lives in the `set_next_transition` description and the docs, not in a command inside the notice. Alternative considered: refuse `set_next_transition` from a non-owner in the host; rejected because it needs an exception for explicit user requests that the host cannot verify, and the owner-only advance rule already prevents a non-owner turn from moving the card.
8. **Tool, docs, and skill text follow the behavior** (default is the stage owner; `agent: "main"` reaches the main conversation).

## Risks / Trade-offs

- [A caller that relied on bare meaning main during an agent stage is now routed to the agent] -> Document `agent: "main"`, update the tool description, the user documentation, and the workflow-design skill reference, and cover the unchanged explicit cases with tests.
- [A bare message to an agent stage whose preset is unavailable now fails with an actionable error instead of landing in main] -> Intended: the stage is already held by the same condition; covered by a test.
- [A bare same-task message sent by the owning agent addresses itself] -> Accepted: the rule is uniform; agents address other conversations with `agent` or `deliver_at`, which is what stage handoffs already do.
- [A non-owner's earlier declaration is consumed by the owner's next completed turn] -> Accepted and documented; the new wording discourages the declaration and the host behavior is not changed in this change.
- [The notice differs per conversation] -> Intended: each conversation already receives its own notice; only the ownership sentence is conversation-specific.
- [Stage owner changes between resolution and delivery] -> Decision 4 refuses the send.
- [Held messages written before this change keep a stored absent recipient (main)] -> Preserved on purpose; no migration.
