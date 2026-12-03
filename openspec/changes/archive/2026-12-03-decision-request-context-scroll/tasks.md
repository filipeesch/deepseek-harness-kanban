# Tasks

## 1. Question panel

- [x] 1.1 Make the active scroll surface keyboard-focusable and named only when an expanded question overflows. Preserve the existing conversation-based budget, header and normal footer placement, and compact/overlay scroll behavior. Verify Tab order, visible focus, native keyboard scrolling, and the absence of an extra tab stop when a short page fits.
- [x] 1.2 On explicit Next and Back, start overflowing question pages at the top and focus the active scroll surface without moving the transcript. Verify both directions with a retained answer and notes; keep fit-page navigation and restored drafts working.
- [x] 1.3 Add the non-interactive **More below** cue in normal docked mode. Verify it appears only while the heading is entirely below the body with more to scroll, responds to scrolling and resizing, and disappears without changing body or footer bounds or covering focus.
- [x] 1.4 Make the composer seat find the strips behind a host dock wrapper that creates no layout box, so the existing conversation budget bounds the panel in real conversations. Verify a wrapped and an unwrapped stack bound the body the same way and that the isolated composition lane reaches the body, the keyboard surface, and the cue.

## 2. Context guidance and documentation

- [x] 2.1 Update the model-facing tool description to instruct the agent to explain each decision in that page's context. Add a contract test for the description and backward compatibility: context remains optional, a context-free request passes validation, and the per-call result keeps only the turn-ending guidance.
- [x] 2.2 Update the question-round guidance in `docs/user/conversations.md` with how to read an overflowing explanation and what **More below** means. Verify the docs gate as part of `pnpm run check`.

## 3. Regression and visual evidence

- [x] 3.1 Extend the Playwright browser lane with deterministic long Markdown, short, and context-free pages. Cover normal dock, resized/embedded chat, another dock entry or a growing composer, and existing compact/launcher mode; verify reachability, stable outer scroll, draft preservation, and submission. Run the affected browser suites with `pnpm run test:browser`.
- [x] 3.2 Use the isolated DSH composition lane with deterministic replay to confirm the interaction and capture current visual evidence for [v1.1](../../../design/decision-request-scroll.md): desktop at 1,000 px, including a 520 px-tall embedded chat in a taller browser, 360 px light and dark, and a compact/launcher fallback. Record short and overflowing states, cue visible/hidden, keyboard focus, and outcome of the submission check under ignored `.verification/`; do not commit evidence.
- [x] 3.3 Run `pnpm run check` and `openspec validate decision-request-context-scroll --strict`. Confirm source changes are limited to the agreed scope and that the approved design reference and current evidence are available for Code Review and Design Review.

## 4. Design corrections

- [x] 4.1 Paint the **More below** cue with the theme's secondary label tone, meeting at least 4.5:1 against the body surface in both appearances while keeping its position, typography, focus behavior, and no-reflow behavior.
- [x] 4.2 Reconcile the active deltas with the implemented compact fallback: the header stays outside the one native scrolling region below it, fallbacks are chosen by whether the in-seat window can keep content and an action reachable, and normal-only fixed-control, seat-bound, and body-overflow scenarios are scoped to the normal presentation while compact scenarios require a visible header and reachable, not continuously visible, actions.
