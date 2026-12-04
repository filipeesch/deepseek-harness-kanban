# Design

## Context

The dock submits the reply first and asks Kanban to retire the round after successful admission. The agent may enter a step with the admitted reply before that retirement. The notice currently consults only the conversation's question projection, even though the shared pre-step helper already exposes the messages the entering step will consume.

## Goals / Non-Goals

- Make notice selection depend on the exact form replies delivered in the step, not on the timing of an independent write.
- Leave durable retirement, pending-work and draft ownership, ordinary composer behavior, and legacy history reconciliation unchanged.
- Change no form or transcript layout, style, breakpoints, or controls. No approved visual design applies; verify the presence and content of the existing transcript row as a functional outcome.

## Decisions

### Correlate the native prompt with its submitted round

Route both form submission paths through the current native session prompt adapter, passing the round identity from the dock and preserving the queued human reply, text, and ordered file receipts. Give each logical form submission a fresh, versioned, Kanban-namespaced native request ID carrying an unambiguous encoding of the originating round ID and a random nonce. The round ID already includes the conversation ID; the notice must still match it against that conversation's actual eligible rounds. Treat the request ID as a correlation key only, not as authority to retire a round. Do not add anything to the model-facing reply text or replace its human source.

The package lock pins DSH SDK 0.2.2-rc.1. In the matching host source tag, the client session's public prompt method accepts an explicit request ID; the host prompt builds a human message source with that ID as its rpcId, and the agent loop passes the claimed messages into pre-step. These integration points are not marked deprecated. Native scoped text send already delegates to queued session prompt, and the existing file path already uses that prompt with staged receipts. Keep the current submission errors and channel routing, including native restrictions on file delivery. Verify the namespaced ID survives the SDK and actual host admission in replay rather than relying on a mocked prompt alone.

A host-side pending map would need registration before admission and cleanup on rejection, withdrawal, restart, and agent re-creation. Parsing answer Markdown cannot distinguish identical questions or a pasted ordinary message. The native request ID avoids both problems and still travels with the reply if queued. Retiring before admission could lose the form or its draft on error and is not a substitute for correct notice selection.

### Filter only the entering step's notice candidates

Read only recognized human request metadata from the entering message batch. Ignore malformed or unrelated identities. Exclude the exact matching round IDs before applying the five-round and character limits; use the same filtered list for notice text, overflow count, and source round IDs. Multiple form replies delivered together exclude their respective rounds. If the list is empty, return no injection. Do not modify the entering replies or other context injections. Failed admission provides no entering reply, so it cannot suppress a reminder, and the existing draft retry path remains intact.

## Risks / Trade-offs

- Queued admission and immediate admission can overlap with retirement in different orders. Match the delivered reply, not the current submission state, and verify with a controlled retirement delay.
- Request IDs participate in native prompt deduplication. Use a nonce so distinct submissions never coalesce just because they target the same round; do not change the IDs of ordinary prompts.
- A genuinely open round can have the same question text as the answered round. Use round identity, not text, to preserve it.

## Migration Plan

No storage migration. Existing, unmarked replies and existing notice events remain unchanged. A rollback restores the prior notice behavior without rewriting history.
