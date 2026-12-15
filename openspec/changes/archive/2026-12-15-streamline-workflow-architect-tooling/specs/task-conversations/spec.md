## ADDED Requirements

### Requirement: Summarize a conversation without reading its messages

`get_conversation_digest` SHALL report counts and metadata of one conversation by session ID, without starting a turn, delivering a message, resuming the target agent, or exporting a transcript. It SHALL be declared for every role that is declared `read_conversation`, and for no other role. It SHALL use the same authorization as `read_conversation`: the actual calling session, its verified lineage, the Hub binding of a card caller, the cross-Hub reach of a standalone caller, and the same uniform refusal, checked before any history is read and checked again after the awaited read. A delegated subagent of a card and a subagent chat SHALL be refused exactly as for `read_conversation`. A digest call SHALL count toward the same per-caller and per-target allowance as a page read.

The result SHALL carry only counts and metadata: the window it covers; the turns in it with start, end, duration, and outcome (completed, aborted, or error); the models selected; the human messages with their time and a bounded leading excerpt that a visible read would also show; the calls made by each tool name, including calls dispatched from inside another tool; the routes declared with their destination and reason; the counts of compactions, delegated-agent catalogs, and task messages sent; and, for up to eight literal substrings the caller names, how many commands contained each. An interrupted turn SHALL be reported as aborted, while blocked, max-tokens, and forked turns SHALL be reported as error. A human message that is queued in an inbox splice and later withdrawn SHALL NOT be counted. Each shell tool call (bash, pwsh, or shell) SHALL count once for a substring match, matched against its raw command or cmd field; the run_code wrapper program text SHALL NOT be counted. It SHALL NOT carry any tool result, any command text, or any message that a visible read would not show. The result SHALL also carry the counts of completed, aborted, error, and unknown-outcome turns and the total duration in milliseconds of every turn in the window; these aggregates SHALL NOT be subject to clipping. The rendered result SHALL stay within the transcript response budget, SHALL keep the newest human messages and routes when clipping by shortening excerpts and dropping old turns first, and SHALL state each omission with the count omitted.

#### Scenario: Summarize a long card conversation

- **WHEN** an authorized caller asks for the digest of a card conversation over a time window
- **THEN** the result lists the turns with outcomes, the models, the human messages, the calls by tool name, and the declared routes within that window
- **AND** the conversation is not woken, messaged, or changed

#### Scenario: Count nested calls

- **WHEN** a conversation ran a code-execution tool whose program called other tools
- **THEN** the digest counts each nested call under its own tool name
- **AND** it does not count the code-execution call a second time as those tools

#### Scenario: Count commands without returning them

- **WHEN** the caller names two literal substrings and some shell commands in the window contain them, including a command run through a code-execution tool and a substring with a quote or a newline
- **THEN** the result gives each substring's count once per shell call
- **AND** a shell call executed through a code-execution tool is counted once and a run_code wrapper program with no shell call contributes no match
- **AND** no command text and no tool result appears in the result

#### Scenario: Ignore a withdrawn queued message

- **WHEN** a human message appears only in an inbox splice and is later withdrawn
- **THEN** the human messages carry no entry for it and the total is zero

#### Scenario: Normalize turn outcomes

- **WHEN** turns end as interrupted, blocked, max-tokens, or forked
- **THEN** interrupted is reported as aborted and the others as error

#### Scenario: Keep the human messages and routes when clipping

- **WHEN** a long card makes the digest exceed the response budget
- **THEN** the newest human messages and routes remain listed with their omission counts
- **AND** excerpts are shortened and older turns are dropped first
- **AND** the rendered result stays within the budget and every dropped entry is counted

#### Scenario: Keep turn outcomes when the list is clipped

- **WHEN** the window holds many turns and clipping removes every listed turn
- **THEN** the outcome counts still add up to all turns in the window
- **AND** the total duration still equals the sum of all turn durations
- **AND** a window with only a few turns still lists each turn

#### Scenario: Never leak a tool result

- **WHEN** a tool result in the conversation contains a secret value
- **THEN** no part of the digest contains that value

#### Scenario: Refuse like a visible read

- **WHEN** a card caller asks for the digest of a conversation of another Hub, a standalone conversation, a delegated subagent, or an unknown session
- **THEN** the call is refused with the same refusal as `read_conversation` and no history is read

#### Scenario: Share the read allowance

- **WHEN** one conversation has used its page-read allowance and asks for a digest
- **THEN** the call is refused with guidance and no history is read

#### Scenario: Bounded output

- **WHEN** the window holds more turns than the requested maximum
- **THEN** the result shows the most recent turns up to the maximum
- **AND** it states how many turns it omitted

### Requirement: Agent guidance prefers the digest to scripts over raw logs

The preset guidance and the agent-tools documentation SHALL direct an agent that needs the shape of a conversation, such as its turns, models, routes, or tool use, to ask for the digest instead of decompressing or parsing session files, SHALL state that delegated subagent sessions remain unreadable through the tool, and SHALL keep the rule that `read_conversation` is read from its newest page.

#### Scenario: Guidance present

- **WHEN** the shipped presets and the agent-tools documentation are read
- **THEN** each states the digest rule and the subagent limit
