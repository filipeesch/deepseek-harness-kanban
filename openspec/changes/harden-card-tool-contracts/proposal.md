# Proposal

## Why

The Qwencraft v1 planning conversation showed two ways an incomplete call could silently hit the wrong destination: creating on the conversation's board and editing its own card instead of the requested execution card. The creation fix in #115 already prevents silent board selection and separates saving from first execution; the remaining write tools should expose their real requirements and reject incomplete calls before they change anything.

## What Changes

- **BREAKING**: Require a nonblank `task_id` for `edit_card` and `delete_card`, even when the intended target owns the conversation. Mark deletion's existing `confirmed: true` requirement in the schema and preserve its Hub boundary and background safeguards.
- Preserve the explicit destination, eligible project, nonblank title and description, and background first-start contract of `create_card`; verify the contract across two boards.
- Document which edit inputs preserve, replace, or clear data and when attachment removal needs confirmation. Refuse an edit without a change.
- Align model-facing descriptions, unconditional schema requirements, and conditional runtime validation of card notes, relation writes, pause and resume, transition declarations, and task messages. Keep intentional omission rules; an explicit blank card identifier must never activate an implicit target.
- Document caller migration and verify emitted tool declarations and resulting state with deterministic tests. Do not change client UI, presets or permissions, board administration, workflow authoring, or native model behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `product-tools`: Explicit edit and deletion targets, visible required and conditional write inputs, and safe handling of blank task identifiers.
- `task-messages`: Align descriptions and scenarios with existing same-Hub specialist addressing and current-task-only deferred delivery.

## Impact

Host-side Kanban tool definitions, target validation, OpenSpec requirements, user documentation, and deterministic test fixtures are affected. Existing callers that omit `task_id` when editing or deleting must resolve and pass the card identifier. Stored cards and workflows require no migration. The owner explicitly chose to proceed without a separate UX Designer stage; no UI behavior changes and no visual sign-off is claimed.
