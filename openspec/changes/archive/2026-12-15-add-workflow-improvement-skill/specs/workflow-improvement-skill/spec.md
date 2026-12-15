# Workflow Improvement Skill Specification

## Purpose

Lets the Workflow Architect improve any workflow from evidence of how its cards ran, through a bundled, domain-neutral skill and a helper that reads raw session files in bounded pieces.

## ADDED Requirements

### Requirement: A bundled skill drives the improvement cycle

The bundle SHALL ship a skill named `kanban-workflow-improvement` in the skill directory every preset mounts. Its description SHALL name the Workflow Architect and the situation of improving a workflow from how its cards ran. The skill SHALL sequence six phases: scope, aggregate evidence, card deep dive, diagnosis, design, and apply and close. It SHALL be written in English and SHALL stay within the bundle's skill size ceiling, as SHALL each of its references.

#### Scenario: The skill is available to the architect

- **WHEN** an architect conversation starts from the bundle
- **THEN** the skill is in its catalog with a description naming the situation it serves
- **AND** its metadata name equals its directory name

#### Scenario: The skill stays within the ceiling

- **WHEN** the bundle is validated
- **THEN** the skill and each of its references are within the character ceiling for a skill or reference
- **AND** none contains an absolute checkout path

### Requirement: Diagnosis is aligned with the person before any design

The skill SHALL direct the architect to state its diagnosis, per stage, with counts and a confidence level, and to name gaps that lie outside the workflow, then to open a `decision_request` round and end the turn before recommending a design. It SHALL direct the architect to apply a change only after the design is approved, and SHALL NOT treat an answer as approval to write.

#### Scenario: Evidence is gathered

- **WHEN** the architect finishes the evidence phases
- **THEN** the skill directs it to present the diagnosis and open a `decision_request` round
- **AND** to recommend nothing before the person answers

#### Scenario: Evidence does not establish a general gap

- **WHEN** the evidence does not show that a difficulty would recur for another card in the same role
- **THEN** the skill directs the architect to ask the person instead of encoding an assumption

### Requirement: Design and application defer to the design skill

Phases five and six SHALL link to the design skill's references and SHALL NOT restate its rules on approval before drafting, preview, candidate review, digest, diagram, or comparison of current and proposed effective routes. The skill SHALL add only what is specific to an improvement cycle: what to extract from a stage instruction into a skill, and the warning about skills.

#### Scenario: Reading the design and apply phases

- **WHEN** the architect reaches design or apply
- **THEN** the skill points to the design skill's references for approval, preview, candidate review, and application
- **AND** it does not repeat those rules

#### Scenario: Extracting method into a skill

- **WHEN** an instruction is too large to read at once, repeats a procedure that several stages share, or embeds code
- **THEN** the skill directs the architect to keep the contract in the stage instruction (role, exit conditions, handoffs, round counting, definition of a blocker) and move the method (checklists, command recipes, report formats, scripts) into a skill
- **AND** to say that a skill has no version with the board and takes effect immediately for whoever loads it

### Requirement: Cards are evidence and the skill stays domain-neutral

The skill SHALL treat a card as evidence of how a process behaved and never as a model for a stage rule. It SHALL NOT assume that a workflow produces software, a repository, or tests, and SHALL direct the architect to ask what the workflow produces and which artifacts its cards leave. The skill and its references SHALL contain no vocabulary of a particular domain or workflow, and no example drawn from a card, a board, or the session that motivated it.

#### Scenario: A workflow outside software

- **WHEN** the architect improves a workflow whose cards produce documents or decisions
- **THEN** the skill's method applies without a repository, a test runner, or a code review
- **AND** the artifacts examined are those the card's stages say they leave

#### Scenario: Content scan

- **WHEN** the bundle is validated
- **THEN** no file of the skill contains the domain vocabulary the operator guidance already excludes
- **AND** none contains terms of the originating board, its retrospectives, or its team skills

### Requirement: Evidence sources are bounded and private

The skill SHALL list the permitted sources: the board's workflow document, revisions and diff, route statistics, cards and notes; visible conversations; raw DSH sessions read only through the helper and only around a deviation; and artifacts the cards left. It SHALL state that the session format is internal and that the helper is adapted, never guessed around.

#### Scenario: Reading a raw session

- **WHEN** the architect needs a raw session
- **THEN** the skill directs it to use the helper over a bounded window around the deviation
- **AND** not to read the file whole

### Requirement: Findings leave a session only as counts and paraphrases

The skill SHALL direct the architect to report only counts and paraphrases, to keep personal data, production data, and credentials from sessions out of any report and chat, and to delete temporary files at the end.

#### Scenario: Reporting findings

- **WHEN** the architect reports what a session showed
- **THEN** it reports counts and paraphrases
- **AND** quotes no personal data, production data, or credential

### Requirement: Routes and enforcement are kept honest

The skill SHALL direct the architect not to change routes without prior alignment and to keep the stage-and-route graph by default. It SHALL direct it to keep what the engine enforces apart from what is only an instruction to an agent in the diagnosis, the design, and the report.

#### Scenario: A proposal touches routing

- **WHEN** a proposed change alters an exit, a default, or a loop
- **THEN** the skill requires the choice to be aligned with the person before the design is final

#### Scenario: A rule is only an instruction

- **WHEN** the diagnosis relies on a rule that no engine guard enforces
- **THEN** the architect labels it an agent instruction and does not present it as a guarantee

### Requirement: A report is asked for on every run

At the end of a cycle the skill SHALL direct the architect to ask the person through `decision_request` whether a report is wanted and where to keep it. It SHALL write no report and name no default location unless the person asks. An optional reference SHALL describe the report format: boards, window, base and applied revision, evidence, diagnosis, decisions, changes, skills created or changed, gaps outside the workflow, what to watch in the next cycle, and limits.

#### Scenario: The person declines a report

- **WHEN** the person answers that no report is wanted
- **THEN** the architect writes none and ends the cycle

#### Scenario: The person chooses a location

- **WHEN** the person asks for a report and names where it goes
- **THEN** the architect writes it there in the optional format and states only counts and paraphrases

### Requirement: A helper digests raw sessions in bounded pieces

The bundle SHALL ship a helper that reads a raw DSH session file, a compressed or plain JSON lines file, one line at a time. For each conversation it SHALL print the models used, a timeline, the turns, the person's messages, each declared route with its reason, the subagents with provider and model, the task messages sent, the compactions, the turns that ended in error, abort, or interruption, command counts per type the caller defines, and the last long message of each subagent.

#### Scenario: Caller-defined command types

- **WHEN** the caller defines named patterns for commands
- **THEN** the helper reports the count of shell calls matching each name
- **AND** it applies no built-in set of types

#### Scenario: A timeline per conversation

- **WHEN** the helper digests a conversation
- **THEN** it prints the first and last event instant in the window in ISO-8601 UTC
- **AND** it lists each turn with its start instant, end instant, and outcome kind
- **AND** it prints the instant of each declared route and each cleared declaration
- **AND** in counts-only mode it still prints the instants and hides route reasons and message text

### Requirement: The helper is bounded, private, and strict

The helper SHALL cut at an exact start or end instant, SHALL find conversations active at a given time, and SHALL offer a mode that prints counts only. It SHALL truncate text, write nothing to disk, and stop with the line number when a line or field does not have the expected shape.

#### Scenario: A digest cut at an instant

- **WHEN** the helper runs over a session with an end instant
- **THEN** it counts only events at or before that instant
- **AND** an event after it changes no count

#### Scenario: Counts only

- **WHEN** the helper runs in counts-only mode
- **THEN** its output contains no message text

#### Scenario: Unexpected shape

- **WHEN** a line is not valid JSON or lacks a field the helper needs
- **THEN** the helper stops with the line number and an explanation
- **AND** it does not guess a value

#### Scenario: Compressed and plain files

- **WHEN** the file is compressed and a decoder is available, or is plain JSON lines
- **THEN** the helper reads it the same way
- **AND** when no decoder is available it says which to install