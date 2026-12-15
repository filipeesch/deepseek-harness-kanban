# Conversation Reads and Standalone Messages

A detailed card read lists the card's conversations by session ID, each with its agent, whether it is
open or closed, and whether it currently runs the card's stage. That index is metadata only: the card
read never fetches a message body. Use it to locate the conversation you need instead of asking the
person for a transcript.

## Diagnose a handoff without waking the executor

`read_conversation` returns the latest visible messages of one card or standalone conversation by session ID,
open or closed, without starting a turn, delivering a message, resuming the agent, or exporting a log.
The caller chooses `limit` and pages backward with the `next` cursor; a new call without `before`
reads the newest page again. Visible messages are counted after filtering and returned oldest-first
inside each page. Read the newest page with a larger `limit` when you need recent context, use
`before` only to locate one specific record, and never loop over the full history; repeated reads by
one conversation are capped.

The page contains human input, displayed structured questions and their submitted answers, visible
assistant text, and messages other agents addressed to the conversation. Each message is attributed to
the human, the conversation's assistant, or the actual sending agent, and a card sender is
distinguished from a standalone one. Tool calls, arguments and results, private reasoning, system
instructions, notices, and automatic context injections never appear. A record too large for one
response is clipped and reported under `continuations`; read the rest with `record_seq` and
`record_offset`.

Access is authorized by the calling conversation's kind: a card conversation or its verified delegated
descendant reads only card conversations of its own Hub, while a standalone chat reads any card
conversation of any Hub and any other root standalone conversation. A delegated subagent of a card, a
subagent chat, an unreadable session, and an unknown ID are refused. The result carries `kind: "card"`
with the card identity, or `kind: "standalone"` with no path, workspace, Hub, or title. An unknown
target and an unauthorized one receive the same refusal before any history is read, and authorization is
checked again before the result is returned. Reading is passive; it is not a message and it approves
nothing.

## Prefer the digest to raw logs

When you need the shape of a conversation — its turns and outcomes, models, human messages,
tool counts, declared routes, compactions, or delegated-agent catalogs — call
`get_conversation_digest` instead of decompressing or parsing session files. It returns counts and
metadata only: never tool results, command text, or a message a visible read would not show, and it
counts literal substrings once per shell tool call (`bash`, `pwsh`, `shell`) from its raw command
field, never the `run_code` wrapper program text. It takes an optional time window
(`from` and `to`), up to eight `matches`, and `max_turns`, states each omission with its count, and
shares authorization and the read allowance with `read_conversation`; delegated subagent sessions
remain unreadable through it. When you need the recent visible messages themselves, read
`read_conversation` from its newest page.

## Contact a task from a standalone chat

When the person explicitly asks you to message a card from this standalone chat, `send_task_message`
reaches exactly the task you name in the Hub your workspace is verified in. Name the target explicitly;
a standalone chat has no sending task, cannot hold a message for a later stage, and never messages
merely to record its own progress. The recipient sees your real standalone identity and that there is
no task to reply to, so it neither invents a reply card nor treats the session ID as one.

## Instruction updates are notices, not messages

When a committed workflow edit changes or removes a stage instruction, every card still in that stage
entry becomes eligible for one labeled Kanban notice in its responsible conversation. It names the
stage, supersedes the earlier instruction, and carries the current instruction or says it was removed.
It is delivered only at a request the loop already admitted: it never starts or extends a turn, never
unpauses, moves, or re-enters a card, and a preview, a dry run, or a refused write releases nothing.
Repeated edits before delivery collapse to the latest version, and a version already recorded in the
conversation history is not repeated. Treat the notice as the current instruction, not as a message
from the person, and do not ask the person to repeat it.
