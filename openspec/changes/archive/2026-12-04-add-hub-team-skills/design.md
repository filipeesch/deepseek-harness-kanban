# Design

## Context

See [the proposal](proposal.md) for the motivation. Kanban already resolves direct card conversations through its task locator, gets descendant lineage from native session topology, and records the DSH workspace IDs associated with projects. Team Files resolves each Hub's active binding through a file-store interface. Its public tool results are paginated or rendered for people and agents; they are not a complete discovery or raw file interface.

The pinned DSH source exposes the non-deprecated skill provider registry with scoped registration, ranked candidates, and invalidation. The native skill tool and native user invocation use the agent scope and an append-only catalog update. A catalog update contains the current list, not a per-skill patch. A body-only edit does not need new model-facing catalog metadata.

## Goals / Non-Goals

**Goals:** Use one Hub resolution rule for all native skill paths; retain DSH's existing skill selection and invocation policy; keep provider work bounded and storage reads local.

**Non-Goals:** A second catalog, custom chat messages, project installation or mirroring, new sandbox capabilities, settings or management UI, or a new kind of storage binding.

## Decisions

### Bind discovery to native session scope, not the working directory

Use the existing host application composition to mount a provider in the live agent's DSH scope, with lifecycle disposal and late resolution of eligibility. Reuse card ownership and verified descendant lineage first. For ordinary chats, match native workspace membership to the persisted project workspace identities across Hubs; require exactly one distinct Hub. Do not infer the Hub from the current UI selection, working directory, path ancestry, or the default used by general Team Files tools. Resolve current membership for list and load; ambiguous or unavailable evidence yields no contribution. Use the supported agent lifecycle and workspace/session adapters, without changing native workspace visibility or scope ancestry. Cover freshly created, restored, and delegated sessions, including inheritance of provider layers: an inherited provider must not serve an unrelated session or a different Hub.

The alternative of configuring a global skill directory is simpler but leaks contributions between chats that share a directory. A plugin-only prompt or bespoke tool would bypass the native catalog or split invocation behavior, so neither is used.

### Make Team Files a fallback, not an override

Keep ordinary DSH resolution intact. Scoped layers shadow ancestor layers independently of rank: a low rank alone does not enforce this rule. For a provider attached to the exact agent layer, exclude names of non-Team-Files winners visible in the ancestor/global view using the registry without re-entering the current provider; assign Team Files lower priority than ordinary entries in the same layer. Distinguish the contributing provider from ordinary providers in ancestor results. Test the actual host's handling of parent and child scopes, project and user/global sources, and settings that disable either invocation surface. No custom name prefix or replacement command is introduced.

### Use bounded local reads and native catalog invalidation

Add a read-only discovery/load adapter over the existing Team Files binding and rooted path checks. Enumerate only reserved entry points, not the full team document tree, and apply bounded UTF-8 reads and DSH-compatible frontmatter validation. Treat a malformed or missing entry as ineligible, not as instructions to retry elsewhere. Verify the canonical skill root and reject redirects outside it or into trash; no skill reader may expose rejected paths. Keep storage IDs, candidate locators, and private path details out of advertised descriptions.

Track catalog-relevant observations for the active binding and invalidate the native catalog when the eligible source, names, descriptions, or invocation metadata change; observe existing local writes, Git checkouts refreshed by sharing, and direct folder/Drive Local edits. Provide a lookup-boundary freshness check or deliberately non-cacheable native discovery where notifications alone cannot guarantee the next-use contract; do not rely on a polling TTL, global cache resets on every turn, or an extra fetch. Revalidate the source and read current bytes on load, including after a candidate or binding change. Keep storage failures and cancellation isolated from ordinary native skills. Let DSH own the digest and appended catalog messages; no changes to system prompt assembly or stored history.

### Route resources through normal permissions

Advertise the skill-relative resource location using a native resource hint plus a Team Files relative path. Prefer the normal sandboxed file path when it is already accessible and otherwise allow authorized Team Files reads as defined by existing tools; ordinary chats can address the verified Hub explicitly. Keep authoring in the existing tools, with explicit user intent for writes. A text helper stays a regular file: the native execution tool and session policy decide whether it can run. Do not move a denied resource into an accessible location as a fallback, add an executable mount, set execution permission, or create a runner. Verify this against the real host composition with a harmless helper and a denied case, rather than treating availability of text as proof of execution permission.

## Risks / Trade-offs

- **Leaking a stale candidate after rebinding or in an inherited scope** → Recheck eligibility and binding on load; test same-workspace cards in different Hubs, ordinary ambiguity, and disconnection.
- **Extra filesystem work or unrelated cache churn** → Scope discovery to the active binding's skill entries, reuse unchanged parsed metadata where safe, observe the existing synchronization cadence, and assert that unchanged turns and body-only edits do not add catalog messages.
- **Native UI retains a stale autocomplete result** → The pinned browser selector keeps its own session-scoped cache and does not subscribe to the host skill registry change event. The next-interaction guarantee applies to the agent catalog and invocation; a fresh native selector request must use the same eligibility and winners. Leave the existing autocomplete cache policy unchanged. A stale selection must never load removed or ineligible instructions. Do not impersonate a plugin reload or add a Kanban selector.
- **Shared writers can change agent instructions** → Document that the reserved folder is a trusted authoring location. Keep existing authorization and runtime policy; never treat skill metadata as a permission grant.

## Migration Plan

No schema or storage migration. Installation discovers eligible existing folders without moving any files. Rolling the Kanban plugin back leaves the Skill and Team Files data intact; the older version does not advertise Hub skills. Messages already published in conversations remain in history.

## UI Verification

The owner explicitly approved proceeding directly to Propose without separate UX Designer sign-off. There is no approved design reference, layout, or breakpoint change. Verify fresh native selector requests in eligible and ineligible chats, same-name precedence, removal on refresh, and normal invocation from an open chat. Capture current evidence using the project's isolated replay procedure; do not commit it.
