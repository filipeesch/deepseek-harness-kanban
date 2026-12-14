# Tasks

## 1. Authorize by caller kind

- [x] 1.1 Export a lineage classifier from `src/host/hub-skill-scope.ts` without changing `resolveHubSkillScope`; verify `tests/host/hub-skill-scope.test.ts` passes unchanged (including "refuses two Hubs that share the same workspace").
- [x] 1.2 Rework `authorizeTranscript` in `src/host/conversation-access.ts` with the discriminated `AuthorizedConversation`, the caller classification, and the target classification from design.md; keep `authorizeStandaloneSend` and `standaloneAffiliation` behavior and give them their own return type. Verify `pnpm run typecheck` passes.
- [x] 1.3 Extend `tests/host/conversation-access.test.ts`: a standalone caller reads a card of Hub A and of Hub B with its workspace in two Hubs, in one Hub, and in none, and reads a root standalone target; deny cases for a card caller reading a card of another Hub (history never read), a card caller reading a standalone target, an unknown or unverifiable caller, an unknown target, a card-owned delegate target, and a subagent-chat target; change the delegated-caller transcript assertion deliberately and keep the `authorizeStandaloneSend` shared-workspace refusal. Verify the file passes.

## 2. Tool contract and wiring

- [x] 2.1 Update `src/host/tools/conversation.ts`: additive `TranscriptConversationView` with `kind`, view built from the authorization kind, revalidation comparing kind and Hub, the single refusal wording, the tool description, and the `session_id` text. Verify `pnpm run typecheck` passes.
- [x] 2.2 Update the `conversation` and `authorize` wiring in `src/index.ts` so a standalone target needs no card lookup, and the isolated coordination template `tests/e2e-dsh/kanban-conversation-coordination.e2e.template.ts` only where it asserts the conversation view. Verify typecheck passes and any template edit is exercised only in the isolated lane from `docs/development/verification.md`. Note: no edit to `src/index.ts` or the template was needed because the existing conversation port answers card conversations only and the tool branches on the authorization kind.
- [x] 2.3 Extend `tests/host/conversation-read.test.ts`: a standalone caller reads a card and a standalone target with the new `kind` views and visible messages; deny cases never call `history`; revalidation after the read still denies; existing cases pass. Verify the file passes.

## 3. Documentation

- [x] 3.1 Rewrite the last paragraph of "Reading a conversation without waking it" in `docs/user/agent-tools.md` and the access paragraph in `presets/skills/kanban-workflow-design/references/conversation-reads.md` for the caller-kind rule, the standalone target, and the `kind` field; keep the standalone-send wording unchanged. Verify `pnpm run check` (documentation gate) passes.

## 4. Integration

- [x] 4.1 Verify `pnpm run typecheck`, `pnpm test` (including `standalone-message`, `card-conversation-index`, `workflow-architect-preset`, and `product-tool-names` unchanged), and `pnpm run check` all pass.
- [x] 4.2 Run `openspec validate rework-read-conversation-authorization --strict` and verify it passes.

## Workflow follow-up

- Put the security record from proposal.md (endpoint, caller, what is not enforced, why, rejected stronger option) in the pull request description.
- Archive the change after review and verify the archived main spec.
