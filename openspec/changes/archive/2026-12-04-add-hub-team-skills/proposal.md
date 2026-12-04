# Proposal

## Why

Teams need to maintain one copy of the skills they use across projects without putting them in each repository. Team Files already provide shared storage, but agents must know to look there instead of discovering those skills through DSH.

## What Changes

- Discover valid `team-files/skills/<name>/SKILL.md` definitions automatically from the Hub's existing Git, local folder, or Google Drive Local binding, with optional text resources in the same skill directory.
- Offer Hub skills through the normal DSH catalog and invocation paths in card conversations and in ordinary chats whose project workspace resolves to exactly one Hub. Preserve existing skill precedence; never guess a Hub for an unlinked or ambiguous chat.
- Reuse the existing Team Files tools for authorized, user-requested authoring. Scripts remain text resources that an agent can run when needed through an existing tool and only when its session policy permits. Discovery, synchronization, and loading never run scripts.
- Reflect locally available changes in open conversations without restarting them or rewriting history. Reuse DSH's append-only catalog updates and do not resend an unchanged catalog.

## Capabilities

### New Capabilities

- `hub-team-skills`: Hub-scoped native skill discovery, invocation, resources, and refresh backed by Team Files.

### Modified Capabilities

None. Existing Team Files authoring, synchronization, and authorization contracts remain in place.

## Impact

- Host-side integration with the DSH skill registry, Kanban task and workspace resolution, and the existing Team Files read boundary.
- No new storage binding, project copies, publication step, tool permissions, or Kanban settings or management UI. The visible change is the set of skills offered by existing DSH surfaces. The owner explicitly chose Propose without separate UX Designer sign-off; no approved design reference applies.
- Extend the existing Team Files guide and verify catalog behavior, isolation, refresh, and text helper execution with an isolated DSH profile and replay-only model traffic.
