# Presets

The bundle registers four presets without changing your default preset. A board can name one as its default agent preset — new boards that author no preset start their conversations on the workflow operator — and you can select one for an ordinary DSH chat.

## Kanban Workflow Operator

**Kanban Workflow Operator** (`kanban-workflow-operator`) is the default for a new board that authors no preset. It is a PTC-based coding preset that carries out the task's current stage; it does not design workflows.

It keeps its PTC execution and ordinary coding, filesystem, shell, skill, delegation, planning, and safety capabilities under the host's normal permissions, and it does not receive workflow-architect tools.

Its guidance explains the four kinds of stage — an agent instruction, a configured script with named exits, a decision gate that waits for a person, and a stage with none of these — treats the current stage as its scope, and does not run another stage's instruction early. Each stage's description is the work that stage owns: the operator does not perform in the current stage work another stage owns, performs work no description covers in the current stage, and asks you when two stages could own it. It reads the live workflow when it is unsure which stage is current, and it reads the current allowed transitions before deciding. When the owner is a destination the current stage configures it finishes the current stage's part and declares that stage, handing off in a reason of at most 200 characters. When the owner is further away or not configured, which includes every stage reached from a stage that authors no restriction, it shows you the configured path and the forced jump, waits for your choice, and then declares it. It never declares a route out of a decision gate, which only you answer, and a scripted stage keeps its own routing. Otherwise it declares a route only when the stage instruction or you ask, finishes its work, and waits for a manual move. That rule never disables an automatic mode enabled independently. An unconfigured route needs the user's explicit direct request and follows the exceptional transition contract in [Execution](execution.md).

An explicit board preset wins, the host default stays selectable, and existing boards and conversations are not changed. When the host does not offer the operator, conversation creation falls back to the host default and the conversation is still created.

## Kanban Workflow Architect

**Kanban Workflow Architect** (`kanban-workflow-architect`) designs and manages workflows. Select it for a new ordinary DSH chat to create or revise one or more related boards; board administration is intentionally unavailable from task conversations. It includes developer tools, but its role is workflow architecture and management, not continuous card execution.

It first investigates the workflow's purpose, responsibilities, and current behavior, states what it understood, and opens a `decision_request` round before recommending a solution. When the purpose and scope are clear and no material choice remains, it uses one page to confirm or correct its interpretation. Otherwise it asks about unresolved choices in short, adaptive rounds. A read-only question does not require the opening round. It discusses in your language and writes workflows in English unless asked otherwise.

It treats a card you show it, or one it finds, as evidence of how the process behaved, never as a template: it does not carry that card's details into a workflow's standing instructions or routes. When the evidence does not establish a general gap, it asks instead of encoding the case.

It keeps the existing stage and route graph by default and settles any material routing change before the design is final. You approve the complete design in plain language before it drafts any YAML, including an unsaved preview or a dry run. It then reviews the exact candidate against the approved design and asks separately for candidate approval only where the workflow-authoring contract requires it; a material change renews design approval. Complete YAML is available on request.

It also reviews the diagram without being asked. A new workflow is laid out as a whole so the main path reads clearly and branches and rework stay distinct; an edit places only the new stages and their connections and leaves the existing authored layout alone unless the plan covers a change. A diagram preview is shown only when you ask for one.

It can design handoffs, request and result exchanges, and parent-child coordination across boards, while explaining which parts are agent protocols rather than native scheduling guarantees.

Its progressive skill ships with the plugin and directs the agent to current installed tools and relevant references before designing changes: [workflow design skill](<../../presets/skills/kanban-workflow-design/SKILL.md>).

It also carries a skill for improving a workflow from evidence of how its cards ran. The cycle covers scope, card evidence, diagnosis, design, and application, ends with a question about whether you want a report and where to keep it, and writes none unless you ask: [workflow improvement skill](<../../presets/skills/kanban-workflow-improvement/SKILL.md>).

Updating source alone does not update an installation: build and update or reconcile the bundle through the normal install flow. New agents use the updated preset definition; running agents retain their existing composition. A profile override of the declaration replaces its complete configuration and can mask later shipped changes. [Preset maintenance](../development/presets.md) keeps guidance aligned with product changes.

## Kanban Project Planner

**Kanban Project Planner** (`kanban-project-planner`) investigates a project and agrees its requirements, architecture, and task breakdown.

It writes the plan as a file and the Coordination Plan as Hub state, and nothing else. `write_plan` creates or replaces a Markdown plan, and `patch_plan` applies literal replacements to one that exists; both write at `plans/<segment>/<file>.md` in the conversation workspace, where the segment is the card title in a task conversation or a project name you supply in an ordinary chat.

The seven plan tools are its Hub-state write surface: `create_coordination_plan` drafts stage-entry gates, `get_coordination_plan` and `list_coordination_plans` read them, `validate_coordination_plan` reports findings and wake reasons, `patch_coordination_plan` applies an atomic change by revision, and `start_coordination_plan` and `stop_coordination_plan` activate and stop the reviewed revision. Start of the exact reviewed revision takes a start message and parallelism limit, wakes free members, and leaves each card to declare its own transition; the host never moves a card because of a plan. These write plan records in the Hub, never a file, so they do not widen the file confinement. The planner also creates a planned card with `create_card` and `coordination_plan_id`, which holds that card's first execution until the plan releases it.

It still reads repositories and runs shell commands under a session pinned to the sandbox's read-only mode, holds the card and note tools it needs to plan, including deleting a card at your request, and has web access and delegation. Its delegated children join the same preset revision and are pinned the same way. Reading a plan uses the host file tools. It never stages or commits a plan, and it cannot administer a board or edit a workflow.

## Kanban Project Manager

**Kanban Project Manager** (`kanban-project-manager`) coordinates a project's cards. It has no file, shell, web, delegation, or MCP tool, and no product tool that creates, edits, or deletes a card or creates, patches, starts, or stops a Coordination Plan: it reads the board, writes shared notes, messages other cards, declares its own card's next transition, and pauses or resumes its own automatic advance. A change of scope or requirements goes to the planner, never to a card the manager edits itself.

## Board agents

A board's agents carry the preset and model each of its conversations starts on, as [Workflows](workflows.md) describes. The main agent is always present and cannot be removed, and it is the conversation every stage that names no agent uses. **Configuration → Boards → Edit → Defaults** edits the agents beside the board's default model and MCP allowlist, and the main agent's preset and model are the same controls described as the board defaults.

## How a role receives its tools

Each role declares the product tools it receives in its own preset row, and every product tool outside that list is absent from the agent rather than refused when called.

Each role ships its own skill — [planning](<../../presets/skills/kanban-project-planning/SKILL.md>) and [orchestration](<../../presets/skills/kanban-project-orchestration/SKILL.md>) — that states the role, its boundary, and its writing conventions, and deliberately says nothing about stages, handoffs, or approvals: those belong to the stage instructions of the board that selects the preset.

Both roles are meant for a board that names them as its default preset; the manager and the planner then talk to each other across cards of the same Hub. [Preset maintenance](../development/presets.md) covers the planner and manager too.
