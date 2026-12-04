# Design

## Context

The shared question form already uses the conversation-relative height budget from `src/client/dock-seat.tsx`. In the normal dock, the body scrolls; tight, overlay, and launcher presentations use the panel's existing fallback scroll. Explicit slide navigation currently focuses the heading, which can move the start of a long explanation offscreen. The isolated UX baseline confirmed pointer scrolling and submission, and observed Tab skipping the scroll body; it did not reproduce the original owner-session failure.

The real-composition lane reproduced that failure and named its cause: a host renders the dock entries through a slot wrapper that creates no layout box (`display: contents`), so the seat's direct-child scan never found the strips and never published a height budget. The strip then grew past the conversation with no scrolling body. Letting the same allocator see the strips through those transparent wrappers is part of reusing the conversation bound, not a second allocator.

The owner approved [Decision request: readable context v1.1](../../../design/decision-request-scroll.md) after independent UX review, as reported in the UX Designer handoff. The source includes the [long](../../../design/screens/long-context.dsx) and [short](../../../design/screens/short-context.dsx) screens and their [conversation layout](../../../design/layouts/conversation.dsx). Design Review is required against v1.1.

## Goals / Non-Goals

- Make long context discoverable and readable before answering, without changing the existing dock allocation or fallback hierarchy.
- Keep the existing Markdown renderer, answer and draft semantics, and context payload. Do not introduce a context drawer, shorten the explanation, add key bindings, or change the host extension point.

## Decisions

1. Reuse the native active scroll element: the body in the normal dock and the panel in existing tight/overlay/launcher modes. Read the actual available height rather than introducing a viewport-relative cap or a parallel allocator. In the fallbacks the panel below the pinned header scrolls, so the surface sits after the header in forward tab order and the header can never cover a footer action; the strip itself no longer scrolls. Treat a `display: contents` wrapper as transparent when the seat collects the strips, reserves the composer, and counts gaps, so the same allocator applies to a host that wraps its dock entries.
2. Derive keyboard focusability from actual active overflow, not context length. Re-evaluate on layout/content and presentation changes, including while resizing or changing composer height. For explicit Next/Back navigation to an overflowing question, reset the active element to the top and focus it without scrolling ancestors; keep existing focus behavior when a question fits. Do not steal focus on resize, page arrival, or restoration of a draft.
3. For the normal dock, compare the rendered question heading with the visible body and check remaining scroll distance. Render the theme-aware cue at the lower edge without affecting layout measurements, hit testing, or visible focus. Recalculate as the active page, body geometry, or scroll position changes; do not show it in compact modes or on Additional Notes. The cue appears only while the body keeps a readable line beside it: a docked body too shallow to read, and a tight window too short for a footer action, are presented through the bounded fallbacks instead of showing unreadable chrome. This avoids an always-on prompt, never covers the whole reading window, and does not rely on OS scrollbar presentation.
4. Add guidance to the tool description, not to the result or question validator. Existing turn-ending and self-contained-page rules stay intact. An optional field makes the intended model behavior explicit without making incomplete or historical payloads invalid.

## Risks / Trade-offs

- Geometry can change without a new page → exercise container resizing, composer growth, and fallback changes, and keep scroll measurement local to the active question.
- Native focus and scrolling differ across browsers → test sequential keyboard focus, a visible focus ring, native page scrolling, and stable outer scroll, not only direct scroll assignments.
- A cue overlapping the body can hide content or destabilize its own visibility → keep it out of flow, clear it as soon as the heading enters view, and compare the body's and footer's bounds across the transition.

## Visual verification

Use the approved states at desktop (1,000 px wide, including a 520 px-tall embedded conversation in a taller browser), at 360 px in light and dark themes, and in an existing compact/launcher fallback. Compare a short page that fits, a page without context, and a multi-paragraph page at its opening and scrolled states. Capture the normal header and footer, the **More below** cue and its removal, the keyboard focus treatment, and compact control reachability. Verify that answers can still be submitted. Capture current evidence outside version control using deterministic fixtures.

## Migration Plan

No migration is needed. The change can be reverted without altering existing rounds or drafts.
