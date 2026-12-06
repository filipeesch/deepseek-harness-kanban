# Design

## Context

The approved scope is in [the proposal](proposal.md). Plan against the integrated base containing #115 (`3128d3e`), not the older worktree snapshot at #98. The existing card mutation handlers delegate to the Kanban app and domain; some input rules are not reflected in the model-facing schema or guidance, and the shared task resolver currently treats an empty string as an omitted identifier.

## Goals / Non-Goals

**Goals:** Make the write contract visible to agents, enforce target selection before admitting a change, and verify declarations and persisted behavior independently.

**Non-Goals:** Changing UI, workflow definitions, role allowlists, native APIs, attachment or deletion transaction boundaries, routing semantics, or provider-specific argument generation. No designer sign-off, breakpoints, or visual verification applies.

## Decisions

1. **Require explicit destinations for card mutations with multiple possible targets.** Use required string declarations plus nonblank validation for the edit and deletion target. Reject malformed or unknown IDs without falling back to the source conversation. Do not infer the destination from the UI or require the person to provide an ID: the agent can resolve it from card context or discover it with card reads. For pause, resume, and note writes, keep the intentionally supported omission in a task conversation and reject a supplied blank ID. Keep the validation scoped to the audited writes rather than changing the general read resolver. A prompt-only fix would leave the demonstrated wrong-card write possible.
2. **Distinguish schema requirements from conditional rules and authorization.** Use the existing tool definition helper for unconditional fields. Keep conditional checks in the owning handler or domain and describe them at the relevant parameter. For example, deletion confirmation is a required Boolean that must be true; editing confirmation is needed only for a removal. The confirmation value does not replace the requirement for an explicit user request. Do not move transactional checks ahead of their owning command as a substitute for the real guard. Preserve the deletion preflight, Hub rules, cancellation boundary, and attachment atomicity. Keep title-only, description-only, and attachment-only edits; a supplied empty description is not an omitted field.
3. **Keep the existing protocol for related operations.** Preserve notes' content and tag semantics, relation batching and its validated limits, pause/resume behavior, and the transition tool's own-task scope and no-target clear call. Describe the transition reason and scripted parameter rules conditionally. For messages, distinguish the target task, the target workflow's agent, and a deferred stage on the sending task. Match the metadata and the contradictory message scenario to the current behavior rather than removing working specialist replies. Do not add a generic tool-schema abstraction or widen the allowlists.
4. **Test metadata and effects separately.** Assert required fields on the emitted definitions and use the registered host dispatch path where available for shape checks; exercise semantic refusals through the tool implementation and inspect state. Use an isolated two-board fixture that distinguishes the caller's card from the target. For creation with an instructed initial stage, block first-start preparation deterministically and prove the saved card receipt can return while the start is still pending. Reuse the #115 first-start suite and existing task tool tests. These checks cover the contract, not model first-attempt success rates.

## Risks / Trade-offs

- **Older instructions or integrations omit the target** — Reject explicitly with guidance to resolve and pass the card ID. Update stale shipped usage guidance where present, and document the migration.
- **A schema test passes while a handler is unsafe** — Assert unchanged cards, attachments, operation journals, notes, relations, transitions, or message side effects as appropriate after each invalid input; also verify valid calls.
- **Planning snapshot is older than the integrated correction** — Bring the implementation branch onto the integrated base containing #115 before editing code. Do not revert explicit creation fields or the observable background start.

## Migration Plan

Release the tool contract with its documentation and tests in the same version bump. Callers must pass the discovered ID before retrying an edit or deletion, even for the card that owns the chat. No stored state changes format. A revert requires no data migration but would restore the unsafe omission behavior; prefer fixing a caller or the validation rather than restoring the fallback.
