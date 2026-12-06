# Design

## Context

The drawer stores a selected native conversation per task in client page state and resolves it against open tabs. The stage-follow effect in [drawer conversations](../../../../src/client/drawer-conversations.tsx) returns before recording the stage conversation when it already matches the active tab. After the drawer remounts on that conversation, the first click elsewhere changes the active ID and reruns the effect, which can select the stage conversation again. This path does not require streaming; streaming is part of the reported journey, not a proven trigger. A late native catalog lookup and a late reopen response can also overwrite a more recent choice in controlled reproductions.

The tab strip already receives a conversation-specific attention projection, including the owned-agent running fact. The current [Hub and Board ring](../../../../src/client/running-tasks-badge.tsx) conveys a task count; its pulse is defined in [activity styles](../../../../src/client/styles/activity.ts).

## Goals / Non-Goals

**Goals:** Preserve the selected native session, draft and focus through passive updates. Show agent execution per open tab without affecting read tracking or workflow activity.

**Non-Goals:** Change stage execution or agent targeting, add host APIs or persisted preferences, change the Hub or Board badges, redesign native conversation chrome, or expand the approved compact control sizes.

## Decisions

1. **Keep a valid selection authoritative.** Remove automatic stage-following from the drawer tab selection path. Use the existing selection resolver for invalid or missing selections and respect its explicit-selection-required case. Stage changes and late stage-agent tabs supply data, not selection intent. Marking a stage agent as already followed would fix the first-click case but still allow later stage changes to steal the conversation. Preserve the existing lease and native composer path; do not key it on stage, attention, or the whole task snapshot.
2. **Apply delayed selection only while its intent is current.** Use current per-drawer selection/intent and drawer lifetime when applying delayed navigation, fallback writes, and explicit reopen or fork completions that could select another tab. A newer distinct explicit selection supersedes an older completion; the original operation can still finish, for example by making the reopened tab available. Preserve intentional native navigation, including owned peeks, breadcrumb returns, and successful fork selection when still current. Avoid a timer or suppression window that would discard a new deliberate action.
3. **Project execution from the conversation, not the task.** Render a decorative 9 px open ring immediately after the title and before the existing dots only for that tab's projected running fact, including owned running descendants. Reuse the Hub and Board theme and motion language, not their aggregate component, numeral, or 35% pulse opacity. Keep at least 3:1 contrast throughout the pulse and leave a fully visible static ring without animation and with reduced motion. Include **Agent running** in the tab's accessible status and hover text alongside applicable attention facts without adding a tab stop or live announcement. Preserve the active underline, close and plus behavior, and existing attention/read rules.

## Approved UX Reference

The owner approved drawer conversation tabs prototype **v1**, design source revision `9aa42257a14f4266057d3e48eeb8d21b77e397bf30a339d25cb8aa0ff15b873d`, as handed off by UX Designer. [Tab-detail DSX](../../../../design/screens/tab-detail.dsx) is the appearance reference; [drawer DSX](../../../../design/screens/drawer.dsx) is the interaction reference, and its status glyphs are prototype-only. [Acceptance](../../../../design/README.md) records the approved boundaries. Use this revision for Design Review.

Review on the approved desktop canvas (1280 px viewport, 704 px drawer) and narrow canvas (390 px viewport and drawer), in light and dark. These are verification widths, not new product breakpoints. Cover selected and inactive tabs, idle and concurrently running tabs, applicable unread/attention indicators, reduced motion, and overflow with long titles and extra tabs. Keep the title and indicators together in the scroller, keep keyboard focus visible and scrolled into view, and leave the plus action outside the scroller with the closed-conversation menu present.

## Risks / Trade-offs

- **Suppressing valid DSH navigation:** Guard only stale outcomes. Regress the intentional navigation paths, plus close, reopen and no-selection fallback.
- **A prototype can pass without proving timing or contrast:** Test the first switch after drawer reopen with the second agent streaming under deterministic replay, then deliver stage, status and delayed navigation updates in a controlled order. Check actual rendered colors against both tab backgrounds at the worst animation phase and capture current implementation evidence in the ignored verification directory.

## Migration Plan

No data migration. The change is client-side and can be reverted without altering tasks, sessions, or native drafts.
