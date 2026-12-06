# Proposal

## Why

When several conversations share a task drawer, the first switch away from the second tab can be undone without another click, including when that conversation is streaming. The tab strip also gives no per-conversation indication of which agents are still working.

## What Changes

- Keep an open conversation selected after the first mouse or keyboard selection, through status updates, stage changes, and late arrival of a stage-agent tab. Do not let a stale asynchronous selection overwrite a newer choice. Keep intentional navigation and the existing fallback for an invalid or absent selection.
- Show a compact running ring on each open conversation tab whose agent or owned subagent is executing. Reuse the Hub and Board running-ring language without a count. Keep unread and other attention indicators independent and leave the aggregate Conversations indicator unchanged.
- Use owner-approved drawer-tabs prototype v1, revision `9aa42257a14f4266057d3e48eeb8d21b77e397bf30a339d25cb8aa0ff15b873d`, as documented in [Design](design.md).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `task-conversations`: Define stable selection and per-conversation agent execution in the drawer tab strip.

## Impact

Drawer selection, tab presentation, and their test coverage change. Native chat, stage dispatch and ownership, Hub and Board indicators, and host and persistence contracts remain unchanged.
