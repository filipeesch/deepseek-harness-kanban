# Proposal

## Why

A Workflow Architect cannot diagnose a handoff without asking the owner for a transcript, and a Manager cannot read the executor's last messages without contacting it. Related workflow edits are saved one board at a time, and an executor already in an edited stage has no passive way to learn that its instruction changed.

## What Changes

- Make conversation IDs, open and closed state, agent identity, and current stage ownership discoverable in the detailed card tool without fetching message bodies.
- Let authorized agents read the latest visible messages of a card conversation and page backward without waking it. Preserve human input and submitted decision responses, visible assistant text, and received messages with actual agent attribution.
- Let an authorized standalone DSH chat address a task directly and send one ordinary message with its real sender identity. Preserve card-to-card and same-task messaging behavior.
- Extend the existing reviewed workflow batch to save multiple boards in one Hub together or save none. Preserve single-board authoring, exact-candidate approval, concurrency guards, and separate publication.
- Make a committed instruction edit passively notify the responsible conversation for each card still in the changed stage. Show the latest applicable version, including removal, on the next natural request without changing task or execution state.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `product-tools`: Discover conversation identities in card details, preserve metadata-only activity, and describe read and messaging availability in standalone chats.
- `task-conversations`: Authorize and project a passive, backward-paged visible transcript by session ID.
- `task-messages`: Address a task from an authorized standalone chat without inventing a sending card.
- `workflow-authoring`: Preview, review, and apply an exact coordinated batch across boards in one Hub.
- `stage-orientation`: Deliver committed in-stage instruction updates without initiating execution.
- `project-role-presets`: Expose the approved conversation read without expanding write authority or weakening confinement.

## Impact

- Host: card projection, session history, authorization, task-message source and delivery, workflow preview storage and Hub commit path, and stage-notice admission.
- Client: reuse the native conversation context row for the labeled notice and standalone sender attribution; no new screen, navigation, or responsive breakpoints. The owner explicitly chose Propose without separate UX Designer sign-off; there is no approved design artifact.
- Tool descriptions, preset allowlists and guidance, product guides, and isolated replay and host tests change with the contracts. Normal independent review and release checks remain required.
- Out of scope: cross-card search, combined timelines, card delivery status, optional deferred ordinary messaging, and atomic publication to a remote team.
