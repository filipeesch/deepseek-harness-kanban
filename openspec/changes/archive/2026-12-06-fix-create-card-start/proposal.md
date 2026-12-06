# Proposal

## Why

In the Qwencraft v1 planning conversation, an omitted destination put cards on the caller’s board rather than the intended boards. With an explicit destination, the card could already be saved while `create_card` remained blocked waiting for the first execution, leaving the caller unsure whether retrying would create a duplicate.

## What Changes

- **BREAKING**: Require an explicit `board_id` and a nonblank Markdown `description` on every `create_card` call. Reject invalid input before creating a card or writing attachments.
- **BREAKING**: Return the saved card ID and destination without awaiting preparation or dispatch of the first agent execution. Use `get_card` to distinguish a pending start, a dispatch, a failed start, and a card with no applicable agent start.
- Queue first agent execution on the host when the saved initial stage has an agent entry instruction. Diagnose and fix the blocking path, and retain an actionable outcome without recreating the card or automatically retrying a failed start.
- Preserve the manual creation form and its current behavior, scripted stage activation, and existing product tool permissions.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `product-tools`: Require explicit creation inputs, separate the creation receipt from agent start, and expose its outcome on a detailed card read.
- `kanban-board`: Reference the background agent-tool start contract without changing the manual start and countdown.

## Impact

Affects card tool declarations and results, host first-execution orchestration, card detail projection, deterministic host regression tests, and the agent tools guide. The owner explicitly chose Propose without UX Designer sign-off. No visual changes, new UI states, or breakpoints are in scope.
