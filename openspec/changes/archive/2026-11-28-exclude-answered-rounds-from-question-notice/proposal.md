# Proposal

## Why

Submitting a structured question round can inject an `Open questions` notice that lists the round the user just answered. The agent sees a stale instruction to wait for a reply, and the transcript gets an unnecessary context block when no other rounds are open.

## What Changes

- Exclude the submitted round from the notice on the step that receives its reply, even if durable retirement has not finished.
- Continue to report other unresolved rounds in the same conversation under the existing bounds. If none remain, inject no notice and record no notice block.
- Apply the same rule in task conversations and ordinary chats, with or without answer attachments. Preserve ordinary composer messages, the question form, the reply text and attachments, and the existing retirement and retry behavior. Do not rewrite existing history.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `structured-questions`: Scope the open-round notice to rounds not answered by the incoming step.

## Impact

The change affects form reply admission and the host pre-step notice. It does not change the layout, controls, or styling of the question form. No approved visual design reference applies.
