# Evidence sources

Every finding must trace to a permitted source and a window. Use counts and paraphrases only in chat, reports, and summaries.

## Permitted sources

- The board's workflow document, current revision, and revision history: `get_board_yaml`, `list_board_revisions`, `diff_board_revisions`.
- Route statistics for the board and window: `get_route_stats`.
- Cards and shared notes: `list_cards`, `get_card`, `list_notes`.
- Visible conversations: `read_conversation`.
- Artifacts each card's stages say the card leaves, wherever the workflow puts them.
- Raw DSH sessions, only through `scripts/session-digest.py` and only around one deviation.

Do not treat a missing source as evidence. State what you could not read.

## Board and cards

Read the exact workflow before using any old text or memory. List revisions newest first; compare the base revision with the current head. The base is the revision a report the person points to names, or the base chosen in the previous cycle; if neither exists, say which base you chose.

Route statistics give stage entries, time spent, loops, and unused routes. Cards and notes give the person-side record. Prefer a bounded window and name it.

## Visible conversations

`read_conversation` returns visible messages only, newest first; page backwards only to locate one record. It never wakes the conversation and never changes execution state. Use it for what a person said and what an agent reported, not for raw tool traffic.

## Raw sessions

Where they live:

- The folder comes from the conversation's effective working directory: each / becomes - and the result is wrapped in --. For working directory `/work/demo`, the folder is `~/.dsh/sessions/--work-demo--/`.
- A stage conversation is `session-<uuid>/session.v4.jsonl.zstd`.
- A subagent is `<uuid>/session.v4.jsonl.zstd`; its header has `origin: subagent` and `parentSession`.

Run the helper:

    python3 scripts/session-digest.py [options] PATH

PATH is a session file, a conversation folder, or a sessions folder. A conversation folder also includes the subagent sessions found beside it. Options:

- `--since` and `--until`: exact cut; an event at the instant is included. ISO-8601 or epoch milliseconds.
- `--find-at`: list conversations with a turn open at the instant.
- `--no-text`: counts only, with no message text, route reason, or excerpt.
- `--max-chars`: truncate excerpts.
- `--count NAME=REGEX`: count shell calls whose command matches; repeat for each type. There are no built-in types.

The helper streams the file line by line, writes nothing to disk, and stops with the file and line number on an unexpected shape. It decodes `.zstd` with the `zstd` command, then Python's `compression.zstd`, then the `zstandard` module; when none is available, it says what to install. Plain `.jsonl` files are read directly.

Each conversation prints a timeline: the first and last event instant in the window, each turn's start instant, end instant, and outcome, and the instant of each route declaration or cleared declaration. Instants stay under `--no-text`; message text and route reasons do not. `--since` filters events, not turns: a turn that starts before the window and ends inside it counts an end without a start. `--until` stops reading at the first event later than the instant and assumes the session lines are in time order. Shell calls with no string command are counted separately as `shell calls without a command` and do not stop the run; invalid JSON, an unknown event type, or a missing required field still stops with the file and line number.

Useful line shapes: each line is `{type, seq, time, data}` with `time` in milliseconds. The `session` header carries `id`, `createdAt`, `cwd`, and optionally `origin` and `parentSession`. Models come from `model/selection`, `request/context` (`data.provider`, `data.model`), and `subagent/descriptor` (`data.agentProvider`, `data.agentModel`), deduplicated in first-seen order; a subagent is labeled under its parent by its descriptor model. Useful types also include `turn/start`, `turn/end` (`data.reason.kind`), `agent/inbox/spliced` (`data.inserted[].source.kind`), `assistant/message`, `tool/call`, `tool/ptc-dispatch` and `tool/ptc-dispatch-start` (`data.name`, `data.arguments`), and `compaction/start` and `compaction/end`.

The format is internal and may change: adapt the script after inspecting a new shape, and never guess around it.

## Find the architect's earlier sessions

A board revision names its actor; an agent actor carries `sessionId`. Use it to open the exact conversation. When the session id is `unknown`, search conversations active at the revision's `at` instant:

    python3 scripts/session-digest.py --find-at <instant> ~/.dsh/sessions/--<working directory>--/

Narrow a workspace with `--since` and `--until` before reading, and start with `--no-text`. Share only counts and paraphrases.
