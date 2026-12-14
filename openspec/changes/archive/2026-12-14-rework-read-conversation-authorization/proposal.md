# Proposal

## Why

A Workflow Architect working in an ordinary DSH chat cannot read the conversations of a card it is diagnosing: `read_conversation` answers `CONVERSATION_ACCESS_DENIED`. The tool accepts a standalone caller only when its native workspace is recorded by the projects of exactly one Hub, and the owner's workspace is recorded by projects of two Hubs, so the Hub scope is ambiguous and the read fails closed. The same tool also cannot read another standalone conversation, which the owner wants for examples and diagnosis.

## What Changes

- A caller that is a card conversation, or a verified delegated descendant of one, keeps reading only card conversations of its own Hub.
- A caller whose verified lineage is not card-owned (a standalone chat) reads any card conversation of any Hub and any other root standalone conversation. No workspace or Hub association is required. **This is a deliberately weaker model chosen and confirmed by the owner**: for standalone callers the session ID becomes effectively the credential.
- The read result names the kind of conversation it describes: a card result keeps its task, agent, open state, and stage and gains `kind: "card"`; a standalone result is `kind: "standalone"` and carries no path, workspace, Hub, or title.
- The refusal wording and the tool description stop claiming Hub-bound access for every caller.
- Out of scope and unchanged: sending a message from a standalone chat and Hub skills keep requiring exactly one verified Hub.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `task-conversations`: the passive conversation read authorizes by caller kind instead of one verified Hub for every caller, and can read a standalone conversation.

## Impact

- Host: `src/host/conversation-access.ts`, a small lineage classifier exported from `src/host/hub-skill-scope.ts` (no change to Hub skill resolution), `src/host/tools/conversation.ts`, and the conversation wiring in `src/index.ts`.
- Tool description, parameter text, refusal wording, `docs/user/agent-tools.md`, and `presets/skills/kanban-workflow-design/references/conversation-reads.md`.
- Tests: `tests/host/conversation-access.test.ts`, `tests/host/conversation-read.test.ts`, and the isolated coordination template when it asserts the conversation view.
- No interface change: no screen, state, or breakpoint is affected. The owner chose to continue to Apply without UX Designer.
- Security record for the pull request: endpoint `read_conversation`; callers are standalone chats; not enforced is any link between a standalone caller and the target's Hub or workspace; the reason is that the architect must read card conversations regardless of how workspaces are registered across Hubs; the stronger option the owner rejected is requiring the caller's workspace to be recorded by a project of the target's Hub.
