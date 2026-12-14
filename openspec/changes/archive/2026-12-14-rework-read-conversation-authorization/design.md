# Design

## Context

See proposal.md - Why. Today `authorizeTranscript` in `src/host/conversation-access.ts` resolves one Hub for every caller through `resolveHubSkillScope` and requires it to equal the Hub of a target that must be a card conversation (`locator.bySession`). For an ordinary chat the Hub comes only from its native workspace, accepted only when exactly one Hub's projects recorded that workspace. The same resolver serves Hub skills, and `authorizeStandaloneSend` has its own exactly-one-Hub rule; both stay as they are.

Evidence (Explore, base `d5ef0b4`): the owner's workspace is recorded by a project in the `quanto-andar` and `quinto-andar-product` Hubs, so the architect chat was refused. An isolated probe over copies of the two modules returned a refusal for a workspace in two Hubs and an authorization for a workspace in one Hub. An isolated vitest probe over a real standalone session log (218 events) produced 8 visible records with human and assistant senders using the unchanged transcript projection, so `src/domain/transcript.ts` needs no change.

## Goals / Non-Goals

**Goals:**
- Authorize by caller kind: a card caller stays Hub-bound; a standalone caller is not tied to a Hub.
- Let a standalone caller read root standalone conversations as well as card conversations.
- Keep the read passive, uniformly refused, and revalidated after the history read.

**Non-Goals:**
- No change to standalone send, `standaloneAffiliation`, the `currentHub` check, or Hub skill resolution; they keep the exactly-one-Hub rule.
- No new tool, no export, no change to paging, cursors, record recovery, or the visible-message projection.
- No workspace path, project, or title in a standalone result.

## Decisions

**1. Classify the caller from its lineage.** Export a small classifier from `src/host/hub-skill-scope.ts` that returns the existing three outcomes of the private lineage walk (card with its Hub, ordinary, unverifiable) without changing `resolveHubSkillScope`. A direct card session or a verified delegated descendant of one is a *card caller*; an ordinary chain is a *standalone caller*; anything unreadable, cyclic, or over the depth bound is refused. A delegate of a standalone chat is a standalone caller, which preserves what it could do before. *Alternative:* keep `callerScope` and special-case the ambiguity; rejected because the owner removed the workspace link for standalone callers entirely.

**2. Classify the target by what it is, not by who asks.**
- A card conversation (`ports.bySession` answers): allowed for a standalone caller in any Hub, and for a card caller only when the Hubs match.
- Otherwise, a standalone conversation is a session that no card owns, whose header lineage is readable, and whose origin is not `subagent`. It is allowed only for a standalone caller.
- Everything else, including a card-owned delegate, a subagent chat, an unreadable header, and an unknown ID, is refused with the single existing refusal. The target is classified before any history read. *Alternative:* also allow subagent chats; rejected as they are not user-facing conversations and expose delegated work.

**3. A discriminated authorization result.** `AuthorizedConversation` becomes `{ kind: 'card'; hubId; taskId } | { kind: 'standalone' }`. The tool recomputes it after the awaited history read and refuses when the kind, or for cards the Hub, differs from the first answer. `authorizeStandaloneSend` and `standaloneAffiliation` keep returning a card-shaped value; give them their own narrow return type rather than widening the union.

**4. Additive result metadata.** `TranscriptConversationView` becomes `{ kind: 'card'; taskId; agent?; open; columnId } | { kind: 'standalone' }`. The tool builds the view from the authorization kind: card from the committed Hub state as today, standalone as the bare kind. The `conversation` port in `src/index.ts` keeps answering for cards only; the tool must not treat `undefined` from the port as a refusal for a standalone result. A card result gains `kind` and nothing else changes.

**5. Wording.** The refusal and the `session_id` parameter text stop saying access is limited to the caller's verified Hub. The refusal stays one string for every denial and exposes no target metadata.

**6. Security record.** This is a deliberately weaker model for standalone callers, confirmed by the owner after the risk was stated: any standalone chat holding a session ID reads that conversation. The stronger option the owner rejected is requiring the caller's workspace to be recorded by a project of the target's Hub. The pull request description records endpoint, caller, what is not enforced, why, and the rejected option.

## Risks / Trade-offs

- [A standalone chat, or one steered by injected content, reads any card or root chat transcript it has an ID for] -> Accepted by the owner; the result stays limited to visible messages, is passive, and card callers remain Hub-bound with deny tests.
- [Behavior change for a delegate of a standalone chat reading a standalone target: the existing assertion in `conversation-access.test.ts` that this is refused used a card-only target] -> Change that assertion deliberately and keep the send assertion beside it unchanged.
- [The additive `kind` field could break a strict consumer] -> No in-repo consumer reads `conversation` strictly; the isolated coordination template reads `conversation.taskId`/`open` only.
- [Classifier export drifting from the skill resolver] -> It is a thin export of the same walk, and the existing `hub-skill-scope` tests stay unchanged and green.
