# Workflows

Each board owns a YAML workflow: its stages, their order, the transitions between them, and the entry instruction of each stage. The workflow lives on the board, not in the Hub or in the team document; a board shares it by publishing, described in [Team sharing](team-sharing.md).

## Editing the workflow

**Configuration → Boards → Edit → Workflow** edits that board's YAML in a code editor with line numbers, YAML highlighting, folding, search, live diagnostics, vertical resize, and a maximize toggle. Save is disabled while the YAML is invalid or still checking; the host remains authoritative for orphaned columns and revision conflicts.

The draft survives sub-tab switches inside that board's configuration, and closing the board configuration or reloading with unsaved changes asks first. Reopening the board starts from the saved workflow.

Each new board starts with exactly five stages and no entry instructions:

```yaml
name: Delivery Flow
initial_column: backlog
columns:
  - id: backlog
    label: Backlog
  - id: plan
    label: Plan
  - id: in_progress
    label: In Progress
  - id: in_review
    label: In Review
  - id: done
    label: Done
```

## Stages, groups, and transitions

An optional customization keeps those stage IDs and adds a group, transition restrictions, and a Plan instruction:

```yaml
name: Delivery Flow
initial_column: backlog
columns:
  - id: backlog
    label: Backlog
    allowed_transitions: [plan]
  - id: plan
    label: Plan
    allowed_transitions: [backlog, in_progress]
    on_enter_prompt: |
      Review the task description and propose an implementation approach.
      Ask any necessary questions before changing files.
  - id: in_progress
    label: In Progress
    allowed_transitions: [plan, in_review]
  - id: in_review
    label: In Review
    allowed_transitions: [in_progress, done]
  - id: done
    label: Done
    allowed_transitions: [in_progress]
groups:
  - id: delivery
    label: Delivery
    columns: [in_progress, in_review]
```

A transition may also carry the condition under which the model should follow it, authored as `{ to, when }` next to the bare identifier form. Both forms are accepted, neither is deprecated, and one list may mix them. A condition never changes which transitions the workflow permits; it documents when the model should choose one.

```yaml
columns:
  - id: in_review
    label: In Review
    allowed_transitions:
      - to: done
        when: The review approved the work with no requested changes.
      - to: in_progress
        when: The review found changes that must be implemented.
```

Groups present real columns, not extra destinations. A column's omitted `allowed_transitions` permits any other existing column; `[]` permits none and makes it a terminal stage. Entry instructions use `on_enter_prompt`.

The root accepts `name`, `description`, `initial_column`, `default_view`, `columns`, `groups`, `model`, `agent_preset`, `mcp`, and `connections`; a stage accepts `id`, `label`, `description`, transitions, an instruction, a script, placement, and size. Unsupported fields, invalid YAML, unknown stage references, and updates that orphan an existing card's stage are rejected without replacing the last valid workflow.

Workflow and stage descriptions are optional authored context, distinct from `on_enter_prompt`. A root `description` and a column `description` are preserved character for character, a missing or blank description stays absent, and no length limit is imposed on other authors. The workflow architect's guidance asks it to write and maintain a description of at most 300 characters for the workflow and for every stage, and to make each stage description the stage's responsibility, the work it owns, written for the agent that reads it. The condition under which a stage exits is the `when` of its transition, not part of the description. Descriptions participate in semantic comparison, revision, diff, replay, restore, and sharing conflict detection, and a peer that cannot preserve them reports incompatibility instead of dropping them.

```yaml
description: Delivery flow for one product slice
columns:
  - id: plan
    label: Plan
    description: Agree the approach before code changes.
``` The parser lives in [the workflow domain](<../../src/domain/workflow.ts>) and the durable store in [the store](<../../src/domain/store.ts>).

A stage can run code instead of an agent instruction; see [Scripted steps](scripted-steps.md) for the fields that replace a stage's instruction and transitions.

## Coordinated changes through the workflow architect

The workflow architect can change a board from chat with the same exact-document and focused tools the editor uses. For a change that couples an agent, the stage that binds it, its instruction, and its routes, it reviews one candidate first: the exact YAML, a textual diff, the candidate's SHA-256, the validation findings, the reviewed authorization of each scripted stage, and the cards and routes the change would affect — cards in changed stages, cards whose agent definition or binding changes, a declaration the change makes stale, an admitted advance whose destination was already captured, and an advance whose placement the change would block. It shows that review before asking for approval, and states what it inspected, validated, or exercised; a validation pass or a layout measurement is not a claim that a stage will run.

A committed instruction change also reaches the cards already in that stage: each responsible conversation receives a labeled Kanban notice at its next request, naming the stage, superseding the earlier instruction, and carrying the current instruction or stating its removal. [Execution](execution.md#stage-orientation-and-the-stage-notice) states the timing and the guarantees.

Applying saves exactly the reviewed document in one local change. When the Hub moved after the review, or the candidate does not match the reviewed digest, nothing is saved and the review is repeated; a change is never rebased onto a board the architect did not review. A review is kept for a bounded time and belongs to the conversation that made it. Publishing stays manual, as for every other workflow write.

## Agents and stage conversations

A board declares the agents its stages run with: an `agents` list at the document root, and an optional `agent` on each stage. The `main` agent is always available and cannot be removed; a document that declares none keeps the board default preset and model described in [Presets](presets.md).

```yaml
agents:
  - id: main
    name: Main
    preset: kanban-workflow-operator
  - id: designer
    name: UX Design
    preset: ux-design
    model: { provider: anthropic, model: claude-sonnet-5 }
columns:
  - id: design
    label: Design
    agent: designer
    on_enter_prompt: |
      Design the feature and record the result in a shared note.
      Then read list_allowed_transitions and declare the next stage with set_next_transition.
```

Each agent carries an `id`, a display `name` used as the conversation tab title, an optional `preset`, and an optional `model`. A stage that names an agent runs its entry instruction in that agent's own conversation; a stage that names none runs in the main conversation. Several stages may name the same agent, and they share one conversation and its history. A scripted or decision stage cannot name an agent. An agent change is a change to the workflow's meaning, not to its layout.

A stage belongs to one conversation: the agent's conversation for an agent stage, the main conversation otherwise. The stage notice tells every other conversation of the task which conversation owns the stage; that conversation still reads the task and its messages, keeps answering normally, and declares a transition only when you or the owning conversation explicitly ask, and only the owning conversation's completed turn carries the task forward. The specialist routes like any agent stage: its instruction asks it to declare the transition, otherwise auto mode or your own move carries the task forward. The host never advances on its own. Its preset must not hide the Kanban product tools it needs to declare that transition and to send a message.

When the agent's preset is not installed on this host, the stage does not start: no conversation is created, the card names the missing preset, and its run action retries once the preset is available. When the preset exists but its model does not, the conversation runs on the main agent's model and then on the deployment default, and the fallback is reported on the card and in the conversation. A conversation keeps the preset it started with.

**Configuration → Boards → Edit → Defaults** lists the board's agents: the main agent first and pinned, with the preset and model controls below it, then every other agent with its identifier, name, preset, and model, plus the actions that add and remove one. The main agent and an agent a stage still names cannot be removed. Saving that surface writes the `agents` section, materializes the effective main-agent choice, and retires the legacy root `agent_preset` and `model` fields; a board migrates the first time you edit its agents or defaults, and no other edit rewrites the document's shape. A stored preset or model the host does not offer is presented as unavailable and is never rewritten. [Conversations](conversations.md) describes the surface the specialist works in and [Agent tools](agent-tools.md) the tools it uses.

A workflow document that declares agents requires a build that understands the section. An older installation blocks that board with its validation problem rather than dropping the fields, so every installation on a team must be updated before such a board is published.

## Decision gates

A stage can stop the flow for a person's explicit choice instead of running an agent instruction or a program. In the stage editor choose **Decision** on the Stage tab; the Decision tab carries the question, optional Markdown context, and one to twelve options. Each option has an **Id** (the identity a recorded choice keeps), a **Title**, an optional **Description**, and a **Destination** stage; several options may share a destination. One option is a valid explicit confirmation. A decision stage cannot also author an instruction, an allowed-transition list, or a scripted program: switching to **Decision** clears the other mode.

```yaml
columns:
  - id: review_gate
    label: Review gate
    decision:
      question: How should this review proceed?
      context: Address any findings before shipping.
      options:
        - id: fix
          title: Fix in place
          to: in_progress
        - id: ship
          title: Ship it
          to: released
```

A task in the gate stays in its stage until the person answers. The card presents the awaiting-input tint, a **Decision needed** mark, and a status line. The gate is presented above the composer of every conversation of the task, in the task drawer and in the main chat, the same place a structured question waits; a conversation that belongs to no task, and a task with no conversation open, present no gate. When a question round is waiting in the same conversation, the gate sits above it.

The gate is titled **Decision needed**, or **Confirmation needed** when the stage authors a single option. Select one option, optionally add an **Observation** (up to 776 characters), and activate **Confirm choice**; selecting alone does nothing. Collapsing the gate keeps its header above the composer and preserves what you entered.

The gate keeps its header, its confirm action, and the composer reachable and scrolls its content when the conversation is short; a refusal is presented beside **Confirm choice**, so a scrolled body cannot hide why the task did not move. The answer belongs to the task, so every open conversation presents the same choice while it counts, and a new decision stage starts unanswered.

Confirming opens a cancelable five-second window on the card and in the panel. The task moves only when the window closes; **Cancel**, a reload, or closing the app applies nothing and leaves the gate waiting. The choice moves the task to the option's destination and records it in **History** with the option and the observation. When the destination authors an instruction, that instruction is sent with the choice as its reason, reading `Decision: <title>` and the observation; a scripted destination starts its own execution instead.

The gate owns its routing. A completed turn does not advance out of a decision stage, whether or not auto mode is on, and no agent can declare its route, including with the exceptional flag. Every manual move out of the stage asks for the restricted-transition confirmation. A workflow edit that removes or retargets an option before the card is first placed refuses the pending choice; after the move is recorded, a later edit does not invalidate it.


## Edit one stage

The stage editor's **Edit stage** action, and the pencil on every stage header, opens one dialog for a single stage. Its identity section edits the stage name, the optional **Stage description**, and the stable ID. The board always presents it; the workflow diagram presents it disabled while its layout is locked.

Allowed destinations have three modes: allow any other stage, choose specific destinations with an optional condition for each, or no destinations for a terminal stage. A condition is a multiline field you can resize, and clearing it stores no condition. Saving changes only the fields you edited, and every other authored character of the workflow stays as its author wrote it.

## The workflow diagram

Every board can also be presented as a workflow diagram. The board header's **Board** and **Workflow** switch selects the presentation, and the choice is remembered per board in the browser; the YAML's `default_view` decides which one a board opens with until you choose for that board.

```yaml
default_view: workflow
columns:
  - id: plan
    label: Plan
    position: {x: 400, y: 20}
    size: {width: 400, height: 300}
```

An omitted `default_view` opens the column board, and switching never edits the workflow YAML or reaches the host. The diagram fills the board body edge to edge and draws one rounded region per stage with the board's own cards. It connects stages from their configured transitions: `allowed_transitions` entries are solid lines, a stage without them gets one dashed line to the next stage, and `[]` has no outgoing line.

Stages are placed in layers automatically; an authored `position` overrides that placement, and **Organize** recomputes and stores every position. A missing position is placed automatically and stays put for the session. An optional `size` is the minimum width and height a stage renders at; the stage still grows with its cards, never shrinks below that minimum, and can be resized by its trailing corner while editing is unlocked. A missing size uses the diagram's default.

Dragging a stage by its header or resizing it stores one workflow save, with the same validation, draft, publishing, and sharing-merge rules as any other workflow edit.

An arrow's layout is authored too. `connections` holds one entry per adjusted arrow, identified by its source and target stage; an entry may name the touch point of either end and displace any adjustable segment of the route:

```yaml
connections:
  - from: plan
    to: in_progress
    source: {side: bottom, at: 4}
    target: {side: top, at: 1}
    segments: [{axis: x, offset: 64}, {axis: y, offset: -20}]
```

A touch point names one of the four stage sides and one of five points along it, at 10, 30, 50, 70, and 90 percent, so a stage boundary offers twenty anchor points; the arrow leaves and enters perpendicular to the side it names. A displacement is stored with the axis it moves and applies to the automatic segment of that axis at the same position along the route, so the shape follows a stage that moves or resizes, and does not move when a stage the connection does not cross is moved. A route that must clear stage regions is routed below the stages its own corridor crosses and no others. A displacement the current route has no segment for stays in the document and applies again if that shape returns. An entry whose arrow the diagram no longer draws is ignored rather than rejected, and an entry repeated for the same pair is rejected as an invalid workflow.

A build older than this feature rejects a workflow that contains `connections`, so every installation on a team has to be updated before such a board is published.

## Authoring connections on the diagram

Pointing at a stage reveals a connection port on each of its four sides, each with a twenty-four pixel pointer target. Pressing one and dragging presents the line being drawn, and while a candidate stage is under the pointer it presents the route the release would author, including its arrowhead.

Drag any port onto another stage to author that transition. The connection leaves from the side you drew from when that is not the side the automatic route would use. Drawing from a stage that allowed any other stage, or from a stage that permitted none, authors exactly the drawn destination, so the stage becomes restricted to it and the dashed default path it no longer allows stops being drawn; a stage that already authored destinations keeps them and gains the new one. Dropping on the source stage, or on a destination it already permits, changes nothing.

Dragging a connection's end handle onto another stage changes the connection's destination instead of re-anchoring it, and the stage under the pointer is marked as the candidate before the release: the target end points the transition at the new stage, and the source end moves the transition to that stage as its owner, leaving the previous source permitting nothing when it had only that destination. The layout entry of the pair a connection leaves is removed with the transition.

Double-press a connection to edit the `when` of exactly that transition in a field you can resize, anchored to the arrow; the default dashed path becomes an authored transition when its condition is saved. A connection that authors no condition shows a small dashed hollow ring, and both ends name whether a condition is authored; the ring waits for the unlock, because authoring that condition changes structure.

Press a connection to select it and Delete or Backspace, or use the editor's **Delete**, to remove the transition. Removing a stage's last destination leaves it permitting none, which is a valid terminal stage: it draws no outgoing line, a card there offers no next-stage action and is never advanced automatically, and every way out asks for the same restricted-move confirmation.

Authoring a connection, changing its destination, deleting it, and editing its condition are one undo step each, join the same layout lock, and are presented before the host acknowledges them. Both authoring a condition and editing one a connection already authors wait for the unlock: a locked diagram opens no editor, and locking the layout closes an open editor and discards its draft. The stage edit action waits for the unlock too.

## Layout, lock, and navigation

Layout edits settle on a grid by default: dragging a stage, resizing it, and moving an arrow segment all round to the nearest multiple of eight diagram units, so stages edited at different times share the same lines. The grid is absolute, so a stage whose stored position is off the grid moves onto it on its first edit; automatic placement and **Organize** keep their own geometry and are not snapped. Hold Alt (Option on macOS) while dragging to ignore the grid for that gesture, and turn snapping off with the magnet control in the bottom-left stack; the choice is remembered in this browser and never reaches the workflow YAML. An edit that settles where it started stores nothing.

The diagram keeps a layout lock every time it is opened. While locked, stages cannot be moved or resized, arrows cannot be adjusted, their edit marks are not presented, and **Organize**, **Undo**, and **Redo** are unavailable; cards, pan, zoom, and pressing an arrow to read its route keep working. A locked diagram presents the selected arrow's route above the stage regions without any edit mark, and focusing an end selects it.

The bottom-left control stack holds zoom in, zoom out, fit, undo, redo, organize, the snapping toggle, and the lock, each with a tooltip and an accessible name. The bottom-right minimap always shows the stages and the current viewport and can be dragged to pan. **Undo** and **Redo** cover stage placement, size, and arrow layout, including one Organize step, per board, and are cleared on reload. The wheel zooms at the pointer without a modifier, dragging the background pans, and a pinch zooms; navigation never changes board data. The pan position and zoom are remembered per board in the browser and restored when that board opens. The stored view is never sent to the host, never edits the workflow, and never appears in the published document.

Cards stay clickable and keyboard reachable: activating one opens the task drawer, and dragging one to another stage runs exactly the same move pipeline as the board, including restricted confirmation, first-execution preparation, and the timed stage instruction. The card's next-stage button uses the same pipeline and is hidden while the task is running. With the diagram open, a card that changes stage is announced by a short transit along the arrow the diagram draws: a bright core with a halo and a short trail, moving at a constant speed from the source stage to the destination. The card is presented in the destination immediately and pulses once when the transit arrives. A stage change between two stages the diagram draws no arrow for presents no transit, and the card still pulses as it arrives. More than eight cards moving in one change, and the reduced-motion preference, settle every movement immediately.

## Exporting and importing a Hub

**Configuration → Boards** carries **Export hub** and **Import hub** beside **New board**. Both act on the Hub rather than on one board, so neither is offered from a board row. A transfer moves boards, and with them the tasks, conversations, files, and branches that belong to them, from one installation to another as one ZIP archive. [Task files](task-files.md) describes the files a task carries and [Git and worktrees](git-worktrees.md) describes the checkout an imported task gets back.

### Export

**Export hub** lists the Hub's boards with a checkbox each. Every selected board has a level:

- **Configuration only** exports the board's name, exact authored workflow YAML, recorded default preset, project scope, and local stage identities. Nothing else of the board travels, and two exports of an unchanged Hub at this level produce the same bytes.
- **Configuration and tasks** adds every task of the board: its fields, notes, and history, its files, each conversation including the conversations its subagents ran, the question rounds and draft answer files of those conversations, the board's revision history, the projects the tasks need, the Hub's schedule definitions for those projects, and one Git bundle per task branch.

When any selected board carries tasks, **Include with the tasks** lets you leave **Conversations**, **Attachments**, or **Code (git branches)** out. Press **Prepare export** to see the estimated size of each category, which is approximate because the archive is compressed. Conversations are exported unencrypted and can hold secrets such as tokens and private file contents, so the dialog asks you to confirm that before **Download archive** is available. The archive has no fixed size limit: it is streamed to your browser, and a progress line follows it while the host writes.

Export changes nothing: no board, task, or revision is written, nothing is published, and the host keeps no copy.

**An export needs idle tasks.** While a selected task is running a turn, a subagent, or a background job, holds a checkout operation, a pending transition, a scripted stage, or a first start that has not happened yet, **Download archive** stays unavailable and the dialog lists each such task with the reason. **Check again** reads the state again. The export also checks each task again while it reads it: if a task changed in between, the download fails and no archive that looks complete is left behind. This is a best-effort guarantee, not a lock, so keep the tasks quiet until the download finishes.

**Uncommitted changes stay behind.** A task whose checkout has uncommitted changes does not block the export. The dialog names it and asks you to confirm that those changes are not exported, because only the commits of the task's branch travel.

A Coordination Plan travels only when its own board and every member's board are exported with tasks. Otherwise the dialog names the plan and the board that keeps it out. A board whose scripted stage reads its program from an external file is exported and reported, because the archive carries the path and not the file. Team sharing bindings, credentials, scripted-step execution state, and schedule run state are never exported.

### Import

**Import hub** reads an archive and states, for every board, what it would do here: create a board, replace an existing one, add a copy, be skipped, or be blocked with the reason, and for a board with tasks how many tasks, conversations, and branches it brings. A file that is not a ZIP archive, has no manifest, was written by a newer plugin, or is the previous `.json.gz` workflow export, which is no longer read, is refused as soon as it is read. An archive whose export did not finish is refused as incomplete. Reading writes nothing, and nothing is applied until you press **Import**.

A name the Hub already holds is a conflict. Settle every conflict with one shared choice — **Replace**, **Create a copy**, or **Skip** — and override any single one. A copy is proposed a free name like `Delivery (imported)`, and the name stays editable; an emptied name, a name another board holds, and two copies sharing a name each keep **Import** unavailable. Replacing a board's workflow keeps every card in the stage it occupies, and a stage the incoming document renamed keeps its cards when it carries the same stage identity. A stage that truly disappeared blocks that board and the report names it.

**Projects.** Tasks belong to projects, and a project is a folder on this computer. A project whose identity the Hub already holds is linked automatically. For every other project, choose **Use a folder** and enter or browse to its local folder, or **Ignore** it, which skips all of its tasks and schedules. **Import** stays unavailable until each project that has tasks is decided.

**What an imported task is.** Identifiers are kept. A task that already exists in this installation, in this Hub or in another, is skipped and listed, and nothing existing is overwritten, deleted, or modified. An imported task keeps its title, description, stage, order, notes, files, and history. It arrives without any running or waiting work: no pending transition, no stage instruction waiting, no held entry, no scripted state, and automatic advance is off. Its conversations are restored closed with their full history, and none of them is resumed or sent a message. A conversation that already exists here is left exactly as it is, which is what happens when you restore a task you deleted, because deleting a task only archives its conversations; the task is still imported and its result names the conversations that were left alone. Schedules arrive disabled, so an import never makes a prompt run on its own.

**Branches and worktrees.** For each task with a branch, the import creates the branch from the bundle and then the task's worktree under the base path in **Configuration → General**, and points the task's conversations at it. A branch that already exists at the exported commit is reused. A branch that exists at another commit, a bundle whose base commit this repository lacks, or a checkout that cannot be created never overwrites anything: the task is imported without a worktree and the result names the reason.

An import is not atomic. The result lists every board as created, replaced, skipped, or failed, and every task as imported, skipped, or failed with its branch outcome, and the list behind the dialog already reflects what landed. Importing needs the tasks to land in a project of this Hub, so register the project first or use **Use a folder**.

