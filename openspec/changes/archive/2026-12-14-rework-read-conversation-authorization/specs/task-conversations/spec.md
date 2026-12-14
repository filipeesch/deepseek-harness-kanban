# Spec Delta

## MODIFIED Requirements

### Requirement: Authorize a passive conversation read

An authorized agent SHALL be able to call `read_conversation` for one conversation by session ID, including an open or closed conversation. Authorization SHALL use the actual calling session, its verified lineage, and applicable tool permissions. The session ID alone is not a grant for a card caller. Reading SHALL NOT start a turn, deliver a message, resume the target agent, or require a transcript export.

#### Scenario: Read a task conversation from authorized roles

- **WHEN** a Manager in an authorized card conversation or a Workflow Architect in a standalone DSH chat discovers the executor session with `get_card` and reads it by ID
- **THEN** the tool returns the permitted page without changing execution or messaging the target
- **AND** a closed conversation can be read under the same authorization without reopening it

#### Scenario: Deny an unverified caller

- **WHEN** a caller supplies a known session ID but lacks the required permission, or its lineage cannot be verified
- **THEN** the call fails closed without fetching or returning the transcript or exposing private target metadata
- **AND** a continuation cursor does not bypass this check

## ADDED Requirements

### Requirement: Bind a card caller to its Hub

A caller that is a card conversation, or a verified delegated descendant of one, SHALL read only card conversations of the Hub that owns its card. A standalone target, a card conversation of another Hub, and an unknown target SHALL be refused identically before any history is read.

#### Scenario: Read a card conversation of the same Hub

- **WHEN** a card conversation or its verified delegated descendant reads another card conversation of the same Hub
- **THEN** the tool returns the permitted page

#### Scenario: Refuse another Hub and a standalone target

- **GIVEN** a card conversation of Hub A, a card conversation of Hub B, and a standalone conversation
- **WHEN** the Hub A caller reads the Hub B conversation, then the standalone conversation
- **THEN** both calls are refused with the same refusal as an unknown session ID
- **AND** no target history is read for either call

### Requirement: Let a standalone caller read conversations across Hubs

A caller whose verified lineage ends in a conversation not owned by a card SHALL be able to read any card conversation of any Hub and any other root standalone conversation. The read SHALL NOT require the caller's workspace to be associated with a Hub. A caller whose lineage cannot be verified SHALL be refused.

#### Scenario: Read cards of several Hubs from one standalone chat

- **GIVEN** a standalone chat whose workspace is recorded by projects of two Hubs, and another standalone chat whose workspace is recorded by no Hub
- **WHEN** each chat reads a card conversation of the first Hub and a card conversation of the second Hub
- **THEN** every call returns the permitted page

#### Scenario: Read another standalone conversation

- **WHEN** a standalone chat reads the session ID of another root standalone conversation
- **THEN** the tool returns its visible messages with the same filtering, paging, and sender attribution as a card conversation

#### Scenario: Refuse targets that are not user-facing conversations

- **WHEN** a standalone chat reads a delegated subagent of a card, a delegated subagent of a standalone chat, or a session whose header cannot be read
- **THEN** the call is refused with the same refusal as an unknown session ID
- **AND** no target history is read

#### Scenario: Leave other standalone grants unchanged

- **GIVEN** a standalone chat whose workspace is recorded by projects of two Hubs
- **WHEN** it sends a task message or loads Hub skills
- **THEN** each of those continues to require exactly one verified Hub and is refused as before

### Requirement: Describe the read conversation without exposing locations

The read result SHALL identify its target by kind. A card target SHALL report its task, agent, open state, and stage with `kind: "card"`. A standalone target SHALL report `kind: "standalone"` and SHALL NOT include a workspace path, Hub, project, or title.

#### Scenario: Identify the kind of conversation

- **WHEN** a caller reads a card conversation and then a standalone conversation
- **THEN** the first result carries the card identity with `kind: "card"`
- **AND** the second result carries only `kind: "standalone"` beside its messages

### Requirement: Revalidate and refuse uniformly

Authorization SHALL be evaluated before the history read and again before the result is returned. An unknown target and an unauthorized target SHALL receive the same refusal, which SHALL NOT expose target metadata. A result whose authorization changed kind or Hub during the read SHALL be refused.

#### Scenario: Lose authorization while the history is read

- **GIVEN** a card caller authorized for a target before the history read starts
- **WHEN** that authorization is lost before the read completes
- **THEN** the call is refused and returns no messages

#### Scenario: Unknown and unauthorized targets look alike

- **WHEN** a card caller reads an unknown session ID and then a card conversation of another Hub
- **THEN** both calls fail with the same code and text
