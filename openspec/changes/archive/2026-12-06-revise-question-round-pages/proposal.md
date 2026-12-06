# Proposal

## Why

When a structured question lacks context or useful choices, the person has to leave the form to ask for a better question. Let them ask for a revision without submitting the round or losing the work they have already entered.

## What Changes

- Add **Request revision** to a question page, separate from **Other** and **Submit**. Send the reason and that page's Notes as one regular chat message without submitting any answers or files.
- Return a stable, system-generated question ID from `decision_request`. Use the same tool with the existing ID to replace the requested question and, when needed, dependent questions in the same round. Show the explanation in the question's context area.
- Keep unrelated drafts intact. Retain the answer on context-only changes, but require a new answer when the prompt or available answers change. Preserve Notes and attachments on every page.
- Show a round-local waiting state, provide recovery without losing work if revision fails, and make it clear which questions changed and which still need a new answer.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `structured-questions`: Add in-place revision to task and ordinary conversations, including stable page identity, native message delivery, durable revision state, and revision-aware drafts and submission.

## Impact

Affects the question tool, host question projection and storage, scoped question feed and draft handling, and the composer question dock. Existing create calls, normal chat replies, and final round submission remain supported. The owner selected UX Designer and approved Question revision v1 (`6f47f5418dec`); see [the design reference](../../../design/README.md#question-revision--v1).
