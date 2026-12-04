# Tasks

## 1. Stabilize Drawer Selection

- [x] 1.1 Remove automatic stage-following from the drawer tab selection path. Add client regressions for the first switch after reopening on the stage agent's tab, mouse and keyboard selection, same-stage refresh/activity, real stage changes, late agent-tab appearance, and the existing fallback. Assert selected tab, rendered session, focus, and draft continuity where applicable.
- [x] 1.2 Prevent stale asynchronous navigation, fallback writes, and conversation action completions from overriding a newer selection or a different drawer lifetime. Verify with controlled delayed catalog and reopen/fork outcomes; retain intentional native navigation, peek and breadcrumb behavior, successful current reopen/fork, close, and plus actions.

## 2. Show Conversation Execution

- [x] 2.1 Render the approved 9 px running ring from each open tab's own running fact and expose Agent running in its accessible status and hover text. Verify selected and inactive tabs, concurrent execution and independent settling, an owned running subagent, no false positives from non-agent activity, unchanged attention and read behavior, and no new tab stop or live announcement.
- [x] 2.2 Match approved prototype v1: preserve focus visibility and scroll keyboard selection into view with long titles and extra tabs; keep the plus action outside the scroller and the closed-conversation menu usable. Verify light and dark on the approved desktop and narrow canvases, at least 3:1 contrast at the least visible pulse phase, and fully visible static behavior with reduced motion or disabled animation.
- [x] 2.3 Update the user-facing conversation guide for the new ring and stable tab behavior. Apply the repository's release version rule for the installed artifact and verify with the documentation and build gate.

## 3. Verify the Integrated Drawer

- [x] 3.1 Extend the isolated native-drawer lane with deterministic model replay: reopen the drawer on a second, streaming stage conversation; switch once; verify the first tab and native conversation stay selected while the second continues and its ring clears independently when it settles. Verify a stage change and a later stage-agent tab do not displace a selected conversation or its draft.
- [x] 3.2 Run the affected client, browser, and isolated composition checks plus `pnpm run check`. Capture current desktop/narrow, light/dark and reduced-motion UI evidence for Code Review and Design Review against prototype v1; keep evidence under ignored `.verification/` and out of Git.
