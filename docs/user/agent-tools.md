# Agent Tools

Board reads are available in ordinary chats and task conversations. Board writes are available only in an ordinary DSH chat, and a session owned by a task or by one of its subagent descendants is rejected.

Board and note writes require the user's explicit request; they are not an internal progress-tracking channel. There is no additional product approval modal for those requested writes, and native permissions still apply. Intent text is an agent-use rule, not a scripted consent detector.

## Tool surface

| Scope | Tools |
| --- | --- |
| Discover Hubs, boards, projects, and tasks | `list_hubs`, `list_boards`, `list_projects`, `get_workflow_summary`, `list_cards`, `get_cards`, `get_card` |
| Explicitly requested card creation, text changes, attachments, and deletion | `create_card`, `edit_card`, `delete_card` |
| Recorded relations between cards | `create_relation`, `delete_relation` |
| Declaring the transition the turn ends in | `list_allowed_transitions`, `set_next_transition` |
| Pausing and resuming automatic advance | `pause_task`, `resume_task` |
| Explicitly requested board administration | `create_board`, `update_board`, `edit_board_yaml`, `delete_board` |
| Workflow architect only: exact reads, review, and structured edits | `get_board_yaml`, `get_stage`, `set_stage_prompt`, `set_stage_routes`, `set_stage_script`, `set_layout`, `add_stage`, `remove_stage`, `validate_workflow` |
| Workflow architect only: usage, drawing, history, scripts, team comparison | `get_route_stats`, `render_workflow_diagram`, `layout_metrics`, `list_board_revisions`, `diff_board_revisions`, `revert_board`, `diff_published_board`, `get_script_execution`, `test_script` |
| Shared task notes | `create_note`, `list_notes`, `update_note` |
| Hub team files | `search_team_files`, `read_team_file`, `create_team_file`, `edit_team_file`, `delete_team_file` |
| Optional question page | `decision_request` |
| Passive read of one card conversation | `read_conversation` |
| Message from a task conversation or an authorized standalone chat | `send_task_message` |

The registry is defined by [the product tool names](<../../src/host/tools/names.ts>) and the implementations live under [the host tools](<../../src/host/tools/index.ts>).

## Discovering the board

The board is the discovery anchor: use `list_hubs`, then `list_boards`, then pass `board_id` to board-scoped tools. A task conversation can resolve its own board for reads; `create_card` requires the destination `board_id` explicitly in every conversation and never falls back to the calling task's board or the interface selection. An ordinary chat without a board receives an actionable error rather than using UI state or a default.

`create_card` requires an explicit `board_id`, an eligible `project_id` from that board's Hub, a nonblank `title`, and a nonblank Markdown `description`; a missing, empty, whitespace-only, unknown, or ineligible value is refused before any card, attachment, or execution is written. A published project must be adopted first, and the destination board's project scope decides eligibility. It accepts `auto_mode`. When the board's initial stage has an entry instruction, the host records the reviewed instruction against the created entry and queues the first execution on its own background path. The call returns the saved card with the queued start and does not wait for the worktree, the first conversation, or the dispatch, because the agent surface has no cancelable countdown.

The creation receipt only distinguishes a queued start from no applicable start; it never claims the instruction was dispatched. Read the same card with `get_card` to learn the start outcome: `pending`, `dispatched`, `failed` with an actionable problem, or `not-applicable`. `dispatched` means native prompt admission accepted the instruction, not that the agent finished. A failed preparation or dispatch keeps the card, leaves the still-current entry unresolved, and is never retried automatically.

`create_card` accepts `attachments`, a list of absolute paths on the machine serving the plugin. Every path is resolved before the task exists, so one unreadable path fails the call and creates no task. `get_card` reports each attachment with its name, its size, and a path the agent reads with its own file tools, which is how a file added after the conversation began becomes visible. [Task files](task-files.md) describes the surface the person uses.

`edit_card` changes exactly one card, named by a required `task_id` in every conversation, including the card that owns the calling conversation; the agent resolves that identifier from card context or discovery, and a missing, blank, or unknown one is refused instead of falling back to the calling card. The call needs at least one change: a nonblank `title`, a `description`, attachment paths to add, or attachment IDs to remove. An omitted title or description preserves the stored value, a supplied description replaces it, and an empty description clears it; a confirmation alone changes nothing. A removal deletes the stored bytes and therefore requires `confirmed: true`.

## Reading and changing a workflow

Read the exact authored YAML with `get_board_yaml` — which also reports the Hub revision and `effectiveDefaultPreset` with the origin of that choice — one stage with `get_stage`, and the compact live workflow with `get_workflow_summary`.

The summary returns board and Hub identity, the optional workflow description, the initial stage, each stage's identifier, name, optional description, and type, with the calling task's own stage marked `current`, the routing policy with its documentary conditions or named script exits, the project scope, and the sharing status. It omits task counts, Hub revision, model, preset, MCP configuration, layout, full YAML, script code, and full entry prompts. Each page fits in 6 KiB, an omitted or oversized record is reported with a cursor and an explicit fragment, and the calling task's stage, its marker, and its auto-mode state appear only when the requested board is that task's own.

`list_allowed_transitions` reports the task's routing policy (`unrestricted`, `empty`, `configured`, `scripted`, or `decision`) and the kind and the responsibility (the authored description, absent when none) of the task's stage and of every target, including a destination asked for explicitly, never an entry instruction or script code. `set_next_transition` acts only on the task that owns the calling conversation, accepts a nonblank reason of at most 200 characters, and its description states the limit. Omitting `column_id` clears the declaration; `parameters` need a destination, and supplying the exception flag — in either value — needs a destination the stage does not configure, so any of them without a destination is refused and the recorded transition stays as it was.

`get_board_summary` no longer exists and cannot be dispatched.

The workflow-design tools are registered globally but declared only for the `kanban-workflow-architect` preset, so other agents share the registry without seeing them.

`preview_workflow_batch` and `apply_workflow_batch` also accept a coordinated set of distinct boards in one Hub: the preview composes and reviews every board from one Hub snapshot and returns a `manifestSha256` binding the revision, the board identities, and every exact candidate, and the apply commits the whole set in one Hub transaction or saves none of it. Review each board's candidate and impacts before approving the set; a single-board batch keeps working as before.

Prefer the structured edits (`set_stage_prompt`, `set_stage_routes`, `set_stage_script`, `set_layout`, `add_stage`, `remove_stage`) for one stage or one layout: each rewrites only the named part and preserves every other authored character, comments included, and `set_stage_script` writes one stage's scripted configuration in parts.

Use `edit_board_yaml` for spans those tools do not cover: each `old` text must occur exactly once inside the stage and field the edit names when it names one, every edit in the call is applied together, and a failure reports the failing edit index, the occurrence lines and stages, and the closest authored line. Use `update_board` with the complete YAML only when restructuring.

Every workflow write reports the sha256 digest of the exact document it stored and the same report on success and on refusal: the changed stages with their changed field names, graph warnings, the stage-contract observations, the board-level reviewed authorization of each scripted stage once, and the affected cards. The observations are a description over 300 characters, a stage with two or more destinations where one has no condition, and a scripted or instructed stage without a description; they never block a write. The digest covers workflow YAML only; board-default preset metadata changes are reported separately. `detail: full` returns the per-field values, `expect_sha256` refuses a document that does not match, and `dry_run` returns the report without saving anything. `validate_workflow` reviews a supplied document with no board. A refused write saves nothing.

A stale Hub revision no longer forces a re-read: a composed write is reapplied to the current document when every anchor still matches, and only a real conflict refuses, naming the current revision and what changed; a whole-document replacement or a board-default preset change still requires the current revision.

`list_board_revisions` and `diff_board_revisions` show what changed and who changed it, state where the retained history starts, and `revert_board` restores a retained revision as a new revision. The log is local and never published. `diff_published_board` compares a board with the version this installation last applied from the team.

`delete_board` requires explicit confirmation and an empty board. A board bound to the team configuration is refused with `BOARD_REMOVAL_REQUIRES_INTERFACE`: removing it is a publishing decision made in the interface, where the local or team scope is chosen. Projects, worktrees, conversations, and native workspaces are kept.

A board tool write never publishes: it saves locally and leaves a bound board a draft, so publishing stays the operator's action in the interface, and no tool result reports a published state, a blocker, or a failure. Hub creation, rename, and deletion remain UI-only.

## Card reads and activity

`list_cards` covers one board or every board of a Hub and, with `get_cards`, returns the compact card: identity, stage, position, worktree, auto mode and transition records, the per-task activity, and each relation as its identifier, type, direction, and the other card's identifier — without the description.

`get_card` returns the detail payload at the top level: the compact fields plus the description, the project, the board and Hub, the relations carrying the other card's title and stage, the creation-triggered start outcome as `firstExecution`, and the epic roll-up. A listing's title-and-description search still matches a description the listing does not return. `get_cards` reports the identifiers that name no task and, above its batch limit, the identifiers it dropped.

`get_card` also lists the card's conversations by session ID, each with its agent, whether it is open or closed, and whether it currently runs the card's stage. The existing session ID and closed-session fields stay available beside that index. The index is bindings and state only: a detailed card read never fetches a message body.

Activity is the native fact the host owns — whether an agent is running, the pending user work, the queued prompt count, the background count, and each settled conversation's last outcome — aggregated over the task's open conversations only, computed on every read, and never persisted. A listing and a detailed card read use only the facts the host already resolved, so neither waits on a cold native read and an unresolved card reports its activity as unavailable instead of presenting an idle task. The cross-card delivery result still performs the durable read for the target it contacted.

The epic roll-up lists direct children with their title, stage, and activity, bounded at 50 with an explicit total and truncation flag; each child is read from the resolved facts for the same reason.

## Reading a conversation without waking it

`read_conversation` returns the latest visible messages of one card conversation by session ID, open or closed, without starting a turn, delivering a message, resuming the agent, or exporting a transcript. The caller chooses `limit` and can page backward with the `next` cursor the previous page returned; a new call without `before` reads the newest messages again. Visible messages are counted after filtering and returned oldest-first within each page.

The page contains human input, displayed structured questions and their submitted answers, visible assistant text, and messages other agents addressed to the conversation, attributed to the human, the conversation's assistant, or the actual sending agent, with a card sender distinguished from a standalone one. Tool calls, arguments, and results, private reasoning, system instructions, notices, and automatic context injections never appear, and a wholly nonvisible assistant event does not count toward a page. A record too large for one response is clipped and reported under `continuations`; read it with `record_seq` and `record_offset`.

A manager or a connected architect in an ordinary chat reaches the conversation only when the caller's Hub scope is verified: a task conversation belongs to its card's Hub, and an ordinary chat belongs to the one Hub whose projects recorded its native workspace. A session ID is not a grant. An unknown target and an unauthorized one receive the same refusal before any history is read, a cursor never bypasses that check, and authorization is checked again before the result is returned.

## Card deletion

`delete_card` permanently deletes one card. It requires the `task_id` of the card, an optional Hub identifier, and the required `confirmed: true` flag, and it accepts no worktree path, no discard flag, and no force flag. A call without `confirmed: true` is refused with the same confirmation requirement the interface command uses.

Pass `confirmed: true` only after the user asked for that deletion in the calling conversation. Neither a stage instruction nor a message from another card authorizes it, so a board cannot erode itself while an instruction runs unattended.

The tool resolves its target only from the task identifier, including when the card to delete is the one the calling conversation belongs to; a missing, blank, or unknown identifier is refused before any consequence is read. Inside a task conversation the Hub of that conversation is the boundary: a card of another Hub is refused as a scope mismatch, and naming that Hub explicitly does not widen the scope. Outside a task conversation the Hub identifier is required, so a card is never deleted by a globally resolved identifier alone.

The result reports the card, its Hub, the recorded operation phase, and the consequences read before admission: how many conversations are archived and how many are closed, how many shared notes and relations go with the card, the checkout path and branch with whether Kanban created it or it was attached externally, whether a plain-folder or externally attached checkout stays on disk, any unclaimed checkouts, and whether local changes will need a separate consent. A checkout Kanban created is removed when the host allows it; an attached checkout and its local files stay on disk. A consequence the host cannot read is reported as unavailable rather than guessed.

The deletion then runs in the background through the same operation the drawer admits: it waits for the conversations to be idle, archives them with their histories kept, removes the card with its notes and relations, preserves the Git branch, and resumes after a restart. The result returns without waiting for that work, which may already have started, so read the card again instead of reporting the deletion as complete; a failure is published on the card, the board notice, and the drawer.

The tool never discards local changes and never forces a shared checkout, and it does not re-admit a deletion that already failed: retry, force, and discard are decided with the person in the interface. Worktree-only removal stays in the drawer.

## Relations

Cards record relations to each other, stored locally in the Hub beside the tasks. An `epic` relation is directed from the epic to a card that belongs to it, and a `related` relation has no direction and is stored once for the pair.

Cardinality is many-to-many, a card may belong to more than one epic, an epic may itself belong to another epic, both endpoints must live in the same Hub, and epic relations may not form a cycle. Deleting a card removes every relation it takes part in, in the same transaction that removes it, so a stored relation never points at a missing task.

Relations stay local to the installation and never enter the published layout; teams share workflows, not each other's cards. `create_relation` and `delete_relation` apply one or more relations, at most 100 per call, all or nothing: one unknown card, relation, or endpoint in another Hub stores and removes nothing, and every endpoint must belong to a single Hub. They require the user's explicit request, a direction in the stage instruction delivered to the conversation, or an explicit request in a cross-card message. Both are declared read-write, so they never join a parallel call group.

## Notes and team files

`list_notes` filters by any of the given tags, and `update_note` accepts nonblank content, tags, or both; a call that supplies neither is refused. Omitting tags preserves them and an empty list clears them, and omitting content preserves it. Note content is nonblank Markdown. Missing task context in an ordinary chat needs an explicit task ID, not a fallback to another task, and an explicitly empty or whitespace-only task ID is refused in every conversation instead of selecting the calling card. Note deletion is UI-only.

Team file tools are available in task conversations and ordinary chats and resolve the Hub the same way board reads do: from the task in a task conversation, and from an explicit `hub_id` otherwise. Search and read are read-only. Create, edit, and delete require the user's explicit request, describe that rule in their own guidance, and add no product approval dialog. `edit_team_file` applies literal replacements where each existing text must occur exactly once, and `delete_team_file` requires `confirmed: true`. Reading and searching are concurrency-safe; the three writes are not.

## Questions and cross-card messages

`decision_request` adds one structured question page to the current round; the agent sends every page the round needs and ends its turn after the last one. Each page is a self-contained question: the agent never announces or previews the pages that follow, never uses a page to ask whether it may ask, and never asks again what the conversation already settled unless you ask to revisit it. The form already shows the round's progress, and the host tells the agent which rounds are still open before each step. Each page's context carries the explanation the person reads before the question: what is being decided, why the answer matters, and the constraints or trade-offs that shape it, so the page is answered without the rest of the conversation. The field stays optional, so a page that omits it is still valid and the question itself stays direct. The per-call result repeats the short turn-ending rule and the created question's stable ID. [Conversations](conversations.md) describes the surface the person sees.

A call that passes an existing page's `question_id` replaces that page in place instead of adding one: same round, same position, and the same draft. A replacement is accepted only while that round waits for the agent to revise it, so the agent uses it in its response to a request and never for an unrelated page or round; a call naming a page with no open request, or arriving before or outside the turn that consumes the request, is refused and changes nothing. A page revised twice in one response publishes only its final replacement, compared with the page the person saw. An interrupted or failed turn publishes no staged replacement. A dependent question of the same round is replaced with its own ID, and only when it genuinely depends on the requested change. The revised explanation belongs in that page's `context`, not in a chat answer. For a revision request the pre-step notice names the requested page and that round's current question IDs, lets the requested page and its real dependencies be replaced, and keeps the ordinary do-not-repeat guidance for every other page and round.

`send_task_message` is available inside a task conversation or in an authorized standalone DSH chat, and requires the user's explicit request there or an explicit direction in that conversation's stage instruction; it is not an internal progress-tracking channel.

In a task conversation it targets another task in the same Hub, or a conversation of the sending task itself, and rejects a subagent session, a blank body, and a target in another Hub. A standalone DSH chat has no sending card: it must name `task_id` explicitly, cannot use `deliver_at`, and reaches only a task in the Hub its native workspace is verified in. A task or session identifier is not a permission grant, and an unauthorized target is refused before the target is prepared or messaged. The message and the transcript identify the actual sender: a card conversation, or a standalone DSH agent conversation, which has no task to reply to; a recipient never invents a reply card or uses the session ID as a task ID. Omitted `task_id` means the sending task: the message reaches its main conversation by default, an agent's conversation with `agent`, and a later stage with `deliver_at`. An explicitly empty or whitespace-only `task_id` is refused instead of being read as that omission. `agent` resolves against the target task's workflow, so it also addresses a specialist conversation on another card, while `deliver_at` stays limited to the sending task and is refused with another target. The plugin delivers one durable, plugin-sourced context message with the host's steer semantics — a running target reads it at its next step and an idle target starts a new turn — and presents it as a collapsed row that expands to the message.

A message without `agent` reaches the target task's main conversation; when the task has none, the plugin creates its default worktree for a Git-backed task without a worktree and without a recorded base-project choice, then that conversation, using the board's default model and agent preset when the board names them and the host defaults otherwise. A message with `agent` reaches that agent's conversation of the target task, and the address may be the sending task or another task of the same Hub: the conversation is created with the agent's preset and model when it does not exist, and the call is refused with an actionable error when the host does not offer that preset. The message names the sending task's Hub, board, title, and identifier, and the sending conversation's agent when it belongs to one.

A message that names a stage with `deliver_at` is held instead of delivered, and the host releases it when the task first enters that stage. When the destination conversation is the one that stage's instruction reaches, the message enters the same first model step as that instruction, immediately after it and in send order, as its own context row; the host removes it from the hold queue and records its released identity only once that step durably records it. Any other destination receives the message as its own message after the instruction lands, and a stage without an instruction releases it right after the placement. When the handoffs cannot be prepared, the stage instruction is not sent and the stage action stays available, so a retry never loses the user's own input and never runs the stage without them. A held message never counts as pending user work and never arms or blocks an automatic advance. A message held for a stage the workflow stops defining, or one the task never reaches before a terminal stage, is discarded and the discard is recorded in the task's history. A stage identifier the workflow does not define is refused when the tool is called.

A message may also explicitly request that the target declare a transition: the sender reads the target's targets with `list_allowed_transitions`, names the destination stage identifier and the reason in the body, and the target's own stage rules decide whether it declares. The send call validates nothing about the target's workflow and moves no card, and a request cannot authorize a task, board, note, or team-file write.

A reply uses the same tool with the sending task as `task_id` and, for a message sent from an agent conversation, that agent, so the reply reaches the conversation that asked. It is allowed only when the received message explicitly asks for one or when the user in the target conversation explicitly asks for a reply. There is no reply flag, thread, inbox, unread state, or message history; the transcript row is the record. No product size or delivery-rate limit is added, and the message writes nothing to Hub state, team files, or sharing. A turn started by a message remains an ordinary turn for automatic advance.

The workflow architect also authors the board's agents: `set_agent` creates or replaces one agent with its identifier, name, preset, and optional model, `remove_agent` removes one that no stage names and refuses the main agent, and `set_stage_agent` binds a stage to a declared agent or returns it to the main conversation. Each keeps every authored character outside the fields it writes. A preset or model the running host does not report is observed in the write report and never refuses the write, because a board travels between installations with different rosters. A specialist preset installed for a stage must not hide the product tools it needs: it declares its transition with `set_next_transition` and may send its result with `send_task_message`.

## Boundaries of the tool surface

Recording a transition is routing information for the next advance, not a move: it never changes the task's stage or position. There is no model tool to move a card, no tool that deletes several cards or removes a worktree alone, and no tool that administers Hubs; there is also no plugin checklist or decision ledger and no plugin terminal or full Git and code-review integration, and the workflow surface has a YAML editor. Existing native DSH features are not removed.
