# Spec Delta

## ADDED Requirements

### Requirement: Request revision from a question page

An open, completed question round SHALL offer **Request revision** on each question page, including free-text pages. The action SHALL be separate from **Other** and from final **Submit**. The request step SHALL offer **More context**, **Different options**, and **Something else**, reuse that page's Notes, and state what will be sent to chat. Confirming SHALL send one ordinary user message to the owning conversation with the question reference, selected reason, and current Notes if supplied, without sending any draft answer, Other text, other notes, or attachments. Canceling the request step SHALL send nothing and return to the originating page and state. A revision request SHALL NOT answer, retire, dismiss, or otherwise submit a round or release its pending-user-work hold.

#### Scenario: Request more context without submitting the round
- **WHEN** a person confirms **More context** on a question with Notes and a populated draft
- **THEN** the owning chat receives one ordinary user message identifying the question, the reason, and those Notes
- **AND** no draft answers or attachments are sent and the round is still unanswered

#### Scenario: Cancel the request step
- **WHEN** a person cancels before confirming a request
- **THEN** no message is sent and the originating page and draft remain available

### Requirement: Replace existing questions by stable ID

A create call to `decision_request` SHALL return a unique system-generated question ID. With an existing question ID, the same tool SHALL accept a validated replacement for the requested page or for a page affected by the requested change in the same unresolved round. Each accepted replacement SHALL retain its conversation, round ID, question ID, and page position. Replacement content SHALL support a revised question, context, and options as applicable. Revised context SHALL appear in the existing question context area. Revision SHALL NOT add or remove a page, create a new round, or mutate another conversation or round. A replacement SHALL be eligible only during the agent response to a pending request for that round; invalid, unrelated-round, stale, and replayed replacements SHALL NOT produce a new change. The agent SHALL be directed to revise only the requested page and actual dependencies, not every open page.

#### Scenario: Replace a page in the same position
- **WHEN** the agent responds to the pending request using that page's ID and valid revised content
- **THEN** the revised content appears on the same page in the same round, including its context

#### Scenario: Reject a replacement outside the request
- **WHEN** a call attempts to replace a question in another round or conversation, a question with no eligible pending request, or an unknown or retired question
- **THEN** no question is changed and no new page or round is created by that call

### Requirement: Keep the revision wait local to the originating round

While a request is pending, the originating round SHALL stay on the originating page and report that the agent is revising it, including when collapsed or compacted. The round SHALL stay readable while question editing, file actions, pagination, duplicate requests, dismissal, and submission are unavailable. The chat composer, round disclosure, and other rounds SHALL remain usable. Reloading or reopening SHALL restore the pending state and source page without sending the message again. A send failure or an agent turn that ends without a valid replacement of the requested page SHALL unlock the original round without applying partial changes or losing any draft; it SHALL show recovery and allow continuing with the original or explicitly retrying. Canceling the retry step SHALL return to the failure state.

#### Scenario: Reload while waiting for the agent
- **WHEN** a conversation with a pending revision is reopened
- **THEN** the round shows the pending state on its originating page without sending another message
- **AND** the chat composer and other rounds remain independent

#### Scenario: The agent does not return a valid requested-page replacement
- **WHEN** the revision turn ends with no valid replacement for the requested page, even if the agent sends prose or proposes only a dependent replacement
- **THEN** the original pages and their drafts remain available and unlocked
- **AND** the person can retry or continue answering as before

### Requirement: Review revised pages without losing unrelated drafts

For each changed page, a context-only revision SHALL keep its draft answer. A change to the question wording or the available answers SHALL clear only that page's active answer, including selected choices, free text, and Other text, and require a new valid answer. All page Notes and attachments, Additional Notes and its attachments, and unchanged page drafts SHALL be preserved. Revision completion SHALL NOT switch the current page. A durable round-level notice SHALL identify the updated pages, distinguish answers kept from pages needing a new answer, and provide an explicit jump to a page needing a new answer. The notice SHALL be available on question pages and Additional Notes. Providing a new valid answer SHALL clear that page's redo state without restoring any prior answer on navigation or reload.

#### Scenario: Revise a question and a dependency together
- **WHEN** the agent revises only the context of question 1, leaves question 2 untouched, and changes question 3's prompt or options because it depends on question 1
- **THEN** question 1 keeps its answer and displays the revised context
- **AND** question 2 and its draft remain unchanged
- **AND** question 3 needs a new answer but retains its Notes and usable attachments
- **AND** Additional Notes and its attachments remain intact and the round identifies which pages changed

#### Scenario: Review and submit the original round
- **WHEN** the person uses the notice to jump to a page needing a new answer and supplies one
- **THEN** the page no longer needs a new answer when revisited or reloaded
- **AND** final **Submit** remains on Additional Notes and sends the current answers under the existing validity and completion rules

## MODIFIED Requirements

### Requirement: Additional Notes slide and submit placement
The round SHALL present one slide per question page and SHALL always end with an Additional Notes slide, including rounds with a single question. Each question slide SHALL show the question, its choices and explanations, per-answer notes, and a Next action. The Additional Notes slide SHALL show a free-text field, a Back action, and Submit. Submit SHALL exist only on the Additional Notes slide and SHALL remain disabled until the round is complete, no revision is pending for that round, and every answer is valid for its current question. While the round is not complete, the form SHALL state that the agent is still finishing its turn instead of leaving the disabled Submit reason unexplained.

#### Scenario: Single-question round
- **WHEN** the round contains one question
- **THEN** the question slide offers Next and the Additional Notes slide offers Submit

#### Scenario: Return from Additional Notes
- **WHEN** the user goes Back from the Additional Notes slide
- **THEN** the last question slide is shown with its answers intact

#### Scenario: Submit unavailable before completion
- **WHEN** the round is still receiving pages or any answer is invalid
- **THEN** the Submit action remains disabled

#### Scenario: Explain the turn-completion gate
- **WHEN** every received answer is valid but the agent's turn has not ended
- **THEN** the form remains expandable and states that Submit is waiting for the agent to finish the turn

### Requirement: Model guidance directs the agent to end the turn after the last question page

The `decision_request` tool description SHALL state that the agent sends every page the round needs in the current turn and then ends its turn after the last page. It SHALL state that the user cannot submit the round until the turn ends and that continuing to write keeps Submit unavailable.

The description SHALL state that every page is a self-contained question the person can answer without the other pages: it SHALL NOT announce, preview, or summarize the pages that follow, and it SHALL NOT use a page to ask whether the agent may ask its questions. It SHALL state that the form already reports the round's progress.

The description SHALL state that the agent must not ask again a question the conversation already settled, unless the person asks to revisit it. The shipped workflow operator preset guidance SHALL carry the same self-contained-page rule, so the operator asks the same way outside the tool description.

A successful per-call tool result SHALL expose the stable ID of the created or revised question and the short rule that the agent always ends its turn after finishing all pages or revisions. The description SHALL explain that a call with an existing question ID replaces that question only in response to an eligible revision request, that dependent questions use their own IDs, and that revision context belongs in the question context field rather than in a chat answer.

The guidance SHALL NOT claim that the tool itself ends the turn: the tool still returns immediately, does not conclude the turn, and sends no conversational message.

#### Scenario: Description states the order and the Submit gate

- **WHEN** an agent receives the `decision_request` tool definition
- **THEN** its description directs the agent to send every page the round needs and then end the turn after the last page
- **AND** the description states that the user cannot submit until the turn ends and that continuing to write keeps Submit unavailable

#### Scenario: Description asks self-contained questions

- **WHEN** an agent receives the `decision_request` tool definition
- **THEN** its description states that each page stands on its own
- **AND** its description forbids announcing, previewing, or summarizing later pages
- **AND** its description forbids using a page to ask whether the agent may ask its questions

#### Scenario: Description forbids re-asking a settled question

- **WHEN** an agent receives the `decision_request` tool definition
- **THEN** its description states that the agent must not ask again a question the conversation already settled unless the person asks to revisit it

#### Scenario: Preset carries the same question rule

- **WHEN** the shipped workflow operator preset is read
- **THEN** its guidance asks self-contained question pages and forbids announcing later ones

#### Scenario: Result repeats the short rule

- **WHEN** an agent calls `decision_request`
- **THEN** the tool result exposes the stable question ID and states that the agent must always end its turn after finishing all pages or revisions

#### Scenario: The tool does not end the turn itself

- **WHEN** an agent calls `decision_request`
- **THEN** the call returns immediately without concluding the turn or sending a conversational message

### Requirement: The agent is told which question rounds are open

Before an agent step in a conversation with unresolved question rounds, the host SHALL present the agent a notice naming the rounds and their questions so the agent can avoid repeating them. The notice SHALL name at most five rounds and SHALL be bounded in characters, except that a step handling a revision request SHALL include every exact question identity of the requested round.

The notice SHALL exclude every round answered by a form submission delivered in that step, even if its retirement has not yet been recorded. This rule SHALL apply in task conversations and ordinary chats, regardless of whether the reply carries attachments. The host SHALL omit the notice entirely when no unresolved round remains eligible, rather than showing or recording an empty notice. An ordinary composer message SHALL NOT by itself exclude a round, even if its text resembles a submitted answer.

For a step handling a revision request, guidance SHALL explicitly allow revising the requested page and affected pages of that same round, identify the requested page, and make every current question identity of that round available to the agent exactly and unclipped, so a dependent legacy page outside any display window still has a callable identity. The normal duplicate-question guidance SHALL still apply to unrelated pages and rounds. Draft answers, Other text, other pages' notes, Additional Notes, and any draft attachments SHALL NOT be included.

The notice SHALL be informational: it SHALL NOT block a tool call, retire a round, change a round's answered or dismissed state, or count as the person's reply. When delivered, the notice SHALL be recorded as a host context message with its own source, never as a message from the person, and SHALL NOT create a question page.

#### Scenario: Name the open rounds

- **WHEN** the agent starts a step while two question rounds are unresolved and the step contains no form answer for either
- **THEN** the notice names both rounds and their questions

#### Scenario: No notice without open rounds

- **WHEN** the agent starts a step in a conversation whose rounds are all answered or dismissed
- **THEN** no open-round notice is presented

#### Scenario: Answer the only open round

- **WHEN** the agent receives a form submission for the conversation's only open round and retirement has not yet been recorded
- **THEN** the agent receives the reply without an open-round notice
- **AND** the transcript records no open-round notice for that step

#### Scenario: Answer one of several open rounds

- **WHEN** the agent receives a form submission, with or without attachments, while other rounds in the same conversation are still open
- **THEN** the notice describes only the other open rounds, subject to the existing limits
- **AND** the answer and its attachments are delivered as one ordinary reply
- **AND** the other rounds remain open with their drafts unchanged

#### Scenario: A failed submission does not suppress a reminder

- **WHEN** a form submission fails admission and the person later sends an ordinary composer message while the round remains open
- **THEN** the round remains eligible for the notice and its draft is available for retry

#### Scenario: The notice is not an answer

- **WHEN** the notice is delivered to the agent
- **THEN** the conversation records it as a host context message with the notice source
- **AND** the question projection does not count it as the person's reply
- **AND** no round is retired or dismissed because of it
- **AND** it creates no question page

#### Scenario: An agent can identify a dependent page

- **WHEN** the agent handles a revision request and needs to revise another question in the same round as a consequence
- **THEN** the agent can identify both pages by their existing question IDs without receiving the person's draft answers
