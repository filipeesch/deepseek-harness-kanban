# Spec Delta

## ADDED Requirements

### Requirement: Authorize a passive conversation read

An authorized agent SHALL be able to call `read_conversation` for one card conversation by session ID, including an open or closed conversation. Authorization SHALL use the actual calling session, applicable tool permissions, and a verified Hub scope. The session ID is not a grant. Reading SHALL NOT start a turn, deliver a message, resume the target agent, or require a transcript export.

#### Scenario: Read a task conversation from authorized roles

- **WHEN** a Manager in an authorized conversation or a Workflow Architect in an authorized standalone DSH chat discovers the executor session with `get_card` and reads it by ID
- **THEN** the tool returns the permitted page without changing execution or messaging the target
- **AND** a closed conversation can be read under the same authorization without reopening it

#### Scenario: Deny an unverified caller

- **WHEN** a caller supplies a known session ID but lacks the required scope or permission, or its scope cannot be verified
- **THEN** the call fails closed without fetching or returning the transcript or exposing private target metadata
- **AND** a continuation cursor does not bypass this check

### Requirement: Page backward over visible conversation messages

The tool SHALL accept a caller-selected positive count within its documented bounds and an optional exclusive backward cursor. It SHALL count visible messages after filtering and return the most recent eligible messages oldest first within each page. The cursor SHALL preserve the order and extent of the original read across newer appends; a cursor for a different session or an invalidated log SHALL be refused.

#### Scenario: Read two small pages while messages arrive

- **GIVEN** a conversation has visible messages interleaved with nonvisible events
- **WHEN** the caller requests a tail page of two visible messages and then an older page of two after more messages are appended
- **THEN** each page contains two visible messages in chronological order when enough exist
- **AND** the older page continues exactly before the first page with no gap or duplicate
- **AND** a new tail read can include the newer messages

#### Scenario: Preserve the boundary at the output limit

- **WHEN** a visible message cannot fit in a bounded tool response
- **THEN** the tool explicitly describes the continuation needed to recover its text without skipping that message or miscounting it as multiple messages

### Requirement: Preserve visible authored content and sender identity

The read SHALL include human questions and answers, displayed decision questions and submitted responses, visible assistant text, and messages received from agents. It SHALL attribute messages to the human, the conversation's assistant, or the actual sending agent, distinguishing card and standalone senders. It SHALL exclude nonvisible assistant parts, tool calls, arguments, or results, private reasoning, system instructions, and automatic context injections.

#### Scenario: Retain visible text from a mixed assistant message

- **WHEN** a durable assistant message contains visible text, private reasoning, and a tool call
- **THEN** the returned message contains the visible text alone
- **AND** a wholly nonvisible assistant event does not count toward the page

#### Scenario: Read a submitted decision and relayed agent messages

- **WHEN** a transcript contains human input, a structured question and its submitted response, a message from another card's specialist, and a message from a standalone agent
- **THEN** the question and submitted answer are readable without raw tool arguments or results
- **AND** each received message identifies its actual sending session and includes card or specialist identity when it belongs to a card
- **AND** the received messages are not attributed to the human, and automated notices and unsubmitted drafts do not appear
