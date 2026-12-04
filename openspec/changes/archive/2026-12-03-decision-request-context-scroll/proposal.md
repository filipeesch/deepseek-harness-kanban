# Proposal

## Why

Long explanations in decision requests can leave readers unsure how to reach the question, and keyboard navigation can skip the explanation entirely. Readers should be able to understand the decision and answer it without losing their place in the conversation.

## What Changes

- Keep the full Markdown explanation before the question in the same native vertical scroll surface as the answer controls. Retain the conversation-based height budget, visible header and normal dock footer, and existing compact fallbacks.
- Make an overflowing question body keyboard-reachable, start at the top on explicit navigation to an overflowing question, and show a contextual **More below** cue when the question is entirely below the visible body in the normal dock.
- Instruct the agent to explain what is being decided, why it matters, and the relevant constraints or trade-offs in each page’s context. Keep the existing optional context field and render pages without it as before.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `structured-questions`: Specify readable overflow and explanatory context guidance for decision requests in task conversations and ordinary chats.

## Impact

The question form, its styles, the model-facing `decision_request` tool description, and the relevant user guidance and regression tests are affected. No new dependencies, storage changes, workflow changes, or changes to how answers are submitted are planned.

The owner-approved UX reference is [Decision request: readable context v1.1](../../../design/decision-request-scroll.md). Implementation requires Design Review against that version.
