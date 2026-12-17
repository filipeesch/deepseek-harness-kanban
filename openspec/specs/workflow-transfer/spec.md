# Workflow Transfer Specification

## Purpose

Move a chosen set of a Hub's boards, with their tasks, conversations, files, and branches when chosen, to another Hub or installation as one streamed ZIP archive, and apply such an archive into a Hub while resolving name conflicts, mapping projects, preserving card placement, and never overwriting existing data.

## Requirements

### Requirement: Settle each name conflict with one policy and a per-board override

A conflict SHALL exist when an imported board's name matches an existing board of the active Hub after trimming and compared case-insensitively. The import surface SHALL offer one policy applied to every conflict: **Replace**, which overwrites the existing board's workflow, **Create a copy**, which adds a board under a free name, or **Skip**, which leaves the existing board untouched. The surface SHALL further let the person override that policy for any individual conflict.

Choosing **Create a copy** SHALL propose a free name derived from the imported name, appending a suffix and then a number until no board of the Hub holds it, and SHALL let the person edit the proposed name. A name that matches an existing board, a name emptied after trimming, and two copies proposed under the same name SHALL each prevent applying until resolved, and the surface SHALL name the offending entry.

Each board the person marks as **Skip** SHALL be reported as skipped, and no board of the Hub SHALL change because of it.

#### Scenario: Replace every conflict with one choice

- **WHEN** the person chooses Replace and applies a document with two conflicts
- **THEN** both existing boards receive the imported workflow
- **AND** no board is created

#### Scenario: Create a copy for one conflict

- **WHEN** the person chooses Replace for the conflicts and overrides one conflict as Create a copy
- **THEN** the overridden conflict adds a board under its proposed free name
- **AND** the other conflict replaces its existing board

#### Scenario: Propose a free name

- **WHEN** a conflict is settled as Create a copy and a board already holds the proposed name
- **THEN** the surface proposes the next free name and presents it as editable

#### Scenario: Refuse a duplicate copy name

- **WHEN** two copies are configured under the same name, or a copy name is set to an existing board's name
- **THEN** applying is unavailable and the surface names the offending entry

#### Scenario: Skip a conflict

- **WHEN** the person settles a conflict as Skip and applies
- **THEN** the existing board is unchanged
- **AND** the result reports that board as skipped

### Requirement: Applying an import preserves card placement

Applying an import SHALL create every board whose name is free and whose entry is not skipped, replace the workflow and name of every board settled as Replace, and create every board settled as Create a copy under its chosen name. Each created board SHALL carry the imported authored workflow YAML, its recorded default-preset choice, and its project scope, and each replaced board SHALL take the imported authored workflow YAML and its recorded default-preset choice. Applying SHALL record a revision for every board whose workflow it writes, through the same revision log an ordinary board workflow write records into.

Replacing a board's workflow SHALL keep every card in the stage it already occupies. A stage identifier the incoming workflow does not define SHALL be resolved through the card's stage identity: when an incoming stage carries the identity the card's stage held, the card SHALL be moved to that stage and its recorded stage facts SHALL follow, so a renamed stage does not lose its cards. When no incoming stage carries that identity, the board SHALL be blocked and SHALL NOT be written, and the result SHALL name the stage, the number of cards it holds, and the reason.

The import SHALL NOT move a card out of a stage the incoming workflow still defines, SHALL NOT delete a card, SHALL NOT delete a board, and SHALL NOT create, replace, or modify any board settled as Skip.

#### Scenario: Create a board whose name is free

- **WHEN** an entry whose name is free is applied
- **THEN** a board with that name and the imported workflow exists in the Hub
- **AND** it carries the imported default-preset choice and project scope

#### Scenario: Replace a workflow and keep every card

- **WHEN** an entry settled as Replace carries a workflow that defines every stage the existing board's cards occupy
- **THEN** the board takes the imported workflow
- **AND** every card stays in its stage
- **AND** a revision is recorded for the write

#### Scenario: Realign a card whose stage was renamed

- **WHEN** an entry settled as Replace renames a stage while carrying the same stage identity
- **THEN** that board's cards move to the renamed stage
- **AND** the board is written

#### Scenario: Block a board whose stage would be lost

- **WHEN** an entry settled as Replace carries a workflow that no longer defines a stage holding cards and no incoming stage carries that stage's identity
- **THEN** that board is not written
- **AND** the result names the stage and the number of cards blocking it
- **AND** every other applicable board is still applied

#### Scenario: Leave a skipped entry alone

- **WHEN** an entry settled as Skip is applied
- **THEN** no board is created, replaced, or modified for that entry

### Requirement: Apply what can be applied and report the rest

Applying an import SHALL NOT be atomic across the document. Each board SHALL be applied independently, a board that fails SHALL NOT prevent another board from being applied, and the result SHALL report every entry as created, replaced, skipped, or failed, naming the reason for each failure. A Hub can therefore hold part of a document after an import, and the result SHALL be the statement of what landed.

Applying SHALL require a confirmation initiated by the person in the import surface; no automatic action, agent tool, or scheduled check SHALL apply an import.

#### Scenario: Apply the boards that pass

- **WHEN** a document carries three entries and one is blocked by a lost stage
- **THEN** the other two are applied
- **AND** the result reports one failure naming the blocked board and its reason

#### Scenario: Report every outcome

- **WHEN** an import finishes
- **THEN** the result lists each entry as created, replaced, skipped, or failed
- **AND** the Boards section list reflects the boards that were created or replaced

### Requirement: Receive an imported project scope by its published identities

An imported board's project scope SHALL be received by its published identities. An identity the destination Hub does not hold SHALL become a published placeholder in the project registry, exactly as a received team board does, and the read of the document SHALL name each identity that will await adoption once, even when the document repeats it. An identity the destination Hub already holds SHALL keep the project it already names. An identity the destination installation ignored SHALL stay out of the presented adoption list while keeping its entry in the imported scope. A board entry with no recorded scope SHALL continue to accept every project of the destination Hub. Import SHALL NOT drop an identity from an imported scope, and SHALL NOT open a restricted scope.

#### Scenario: Receive an unknown identity instead of dropping it
- **WHEN** an imported board's scope names one identity the destination Hub holds and one it does not
- **THEN** the board keeps both identities
- **AND** the destination Hub holds a placeholder for the unknown identity
- **AND** the read names that identity as awaiting adoption

#### Scenario: Keep the identity the Hub already holds
- **WHEN** an imported board's scope names an identity a project of the destination Hub carries
- **THEN** the board keeps that identity
- **AND** no placeholder is created for it

#### Scenario: Report the identities awaiting adoption
- **WHEN** the person reads an import document whose boards name identities the Hub does not hold
- **THEN** the surface names each identity awaiting adoption and the board that names it
- **AND** the import stays available

#### Scenario: Keep an ignored identity out of the adoption list
- **WHEN** an imported board's scope names an identity the destination installation ignored
- **THEN** the identity stays in the imported scope
- **AND** it is not presented for adoption
- **AND** no second placeholder is created for it

#### Scenario: Import a board with no recorded scope
- **WHEN** an imported board carries no project scope
- **THEN** the board accepts every project of the destination Hub

### Requirement: Agent declarations in a transferred document

The export document SHALL carry a board's authored workflow exactly, including any agents section and every stage agent reference, with no field dropped, normalized, or rewritten. Reading an import file SHALL validate each board's authored workflow with the same semantics the destination installation applies, so a document that declares agents is accepted only where the asking installation can read agents. An installation that cannot read the section SHALL report the affected board as blocked with its validation problem, SHALL NOT apply that board partially, SHALL NOT drop the section, and SHALL leave the outcome of every other board unchanged.

#### Scenario: Export carries the agents section

- **WHEN** a board whose workflow declares agents and stage references is exported
- **THEN** the exported document carries that authored workflow character for character
- **AND** the read of the document reports the board like any other board

#### Scenario: Import preserves the agents section

- **WHEN** a document that declares agents is applied on an installation that can read agents
- **THEN** the stored workflow declares the same agents and the same stage references

#### Scenario: Block a board on an installation that cannot read agents

- **WHEN** a document carries a board that declares agents and the asking installation cannot read that section
- **THEN** that board is reported as blocked with the validation problem
- **AND** nothing of that board is applied and no field is dropped

#### Scenario: Apply the readable boards around a blocked one

- **WHEN** a document carries a blocked board beside boards without an agents section
- **THEN** the other boards are applied as their entries state
- **AND** the result names the blocked board as blocked

### Requirement: Export boards as one ZIP archive

Export SHALL be reachable from the Boards section of the configuration dialog for the active Hub. It SHALL let the person choose any subset of the Hub's boards and, per board, a level: **Configuration only** or **Configuration and tasks**. It SHALL produce one ZIP archive offered as a download, and SHALL refuse an empty selection with an actionable problem.

#### Scenario: Export a subset of the Hub's boards

- **WHEN** the person chooses Export, selects two of the Hub's four boards, and confirms
- **THEN** one ZIP archive is downloaded containing exactly those two boards
- **AND** the other two boards are absent from the archive

#### Scenario: Choose a level per board

- **WHEN** the person selects one board as **Configuration only** and another as **Configuration and tasks**
- **THEN** the archive carries the first board's entry and nothing else of that board
- **AND** it carries the second board's entry together with its tasks and their data

#### Scenario: Refuse an empty selection

- **WHEN** the person confirms an export with no board selected
- **THEN** no archive is produced and the surface reports that at least one board is required

### Requirement: Export changes nothing

An export SHALL NOT modify any board, task, note, project, schedule, or Hub revision, SHALL NOT record a workflow revision, SHALL NOT publish a board, and SHALL NOT keep a copy of the archive on the host.

#### Scenario: Export leaves the Hub as it was

- **WHEN** an export completes
- **THEN** every board's authored YAML, every task, and the Hub revision are unchanged
- **AND** no revision is recorded, no board is published, and no copy of the archive remains on the host

### Requirement: Archive manifest and configuration-only content

The archive SHALL carry a manifest with a format version, the Hub's name, and one entry per exported board holding its name, its authored workflow YAML character for character, its default-preset choice, its project scope, its local stage identities, and its level. A **Configuration only** board SHALL contribute nothing beyond its entry.

#### Scenario: Carry only the entry for a configuration-only board

- **WHEN** a board is exported as **Configuration only**
- **THEN** the archive carries its entry
- **AND** it carries no task, note, conversation, attachment, project registration, schedule, Coordination Plan, or Hub setting for that board

#### Scenario: Reproduce a configuration-only archive

- **WHEN** the same boards are exported as **Configuration only** twice from an unchanged Hub
- **THEN** both archives carry identical bytes

### Requirement: Advise about external script sources

A board whose workflow authors a scripted stage with an external file reference SHALL be exported and reported as an advisory, because the archive carries the reference and not the file's bytes.

#### Scenario: Report an external script source

- **WHEN** an exported board authors a scripted stage whose program is an external file reference
- **THEN** the board is included in the archive
- **AND** the export result names that board as carrying a reference the archive cannot transport

### Requirement: The archive is a streamed ZIP with no fixed size ceiling

Export and import SHALL move the archive as a stream and SHALL NOT hold the whole archive in memory. The previous 4 MB limit SHALL NOT apply. The archive SHALL be carried by authenticated host routes available only to the owning client, and neither route SHALL disclose a host path.

#### Scenario: Move an archive larger than the previous limit

- **WHEN** the person exports and imports an archive of several hundred megabytes
- **THEN** both operations complete
- **AND** the host's memory use does not grow with the archive size

### Requirement: Archive entries are validated before anything is written

An archive entry SHALL be refused when its name is absolute, contains a parent segment, a drive prefix, or a control character, when it duplicates another entry, or when its inflated size exceeds its declared size or a per-entry bound. A refused entry SHALL block the import before anything is written.

#### Scenario: Refuse a path-escaping entry

- **WHEN** the person picks an archive containing an entry named with a parent segment
- **THEN** the read is refused and names the offending entry
- **AND** nothing is created, replaced, or modified

#### Scenario: Refuse an expanding entry

- **WHEN** an entry inflates beyond its declared size or the per-entry bound
- **THEN** the read is refused and names the entry

### Requirement: Estimate the export and warn before it starts

Before producing the archive, the export surface SHALL show an estimated size for configuration, tasks, conversations, attachments, and code, SHALL let the person leave conversations, attachments, and code out, and SHALL warn that conversations travel unencrypted and may contain secrets. The person SHALL confirm after reading it.

#### Scenario: Show the estimate

- **WHEN** the person selects a board with tasks
- **THEN** the surface shows the estimated size of each category for the selection

#### Scenario: Leave a category out

- **WHEN** the person turns off attachments
- **THEN** the estimate drops the attachments category
- **AND** the archive carries no attachment bytes

#### Scenario: Warn about unencrypted conversations

- **WHEN** the selection includes conversations
- **THEN** the surface states that the archive carries them unencrypted before the person confirms

### Requirement: Export refuses while a selected task is active

Export of a board with tasks SHALL be refused while any of its tasks is active, meaning a running turn, subagent, or background job, a checkout operation, a pending transition, a scripted execution, or a pending first start. The refusal SHALL list each such task with its reason and change nothing.

#### Scenario: List the active tasks

- **WHEN** the person confirms an export of a board with tasks and two of them are running a turn
- **THEN** the export is refused
- **AND** the surface lists both tasks and that each is running a turn

#### Scenario: Export a board that is entirely idle

- **WHEN** no selected task is active
- **THEN** the export proceeds

### Requirement: Export revalidates while it reads

Export SHALL check each selected task again while it reads the task and its conversations. When a task changed since the first check, the export SHALL fail and SHALL NOT leave a complete archive.

#### Scenario: Stop when a task becomes active during the export

- **WHEN** a selected task starts a turn after the check and before its conversation has been read
- **THEN** the download fails
- **AND** no complete archive exists to import

### Requirement: Confirm before leaving uncommitted changes behind

When a selected task's checkout has uncommitted changes, export SHALL NOT refuse. The surface SHALL name each such task, state that those changes are not exported, and require the person to confirm. Only commits on the task's branch SHALL be exported.

#### Scenario: Ask about a dirty checkout

- **WHEN** a selected task's checkout has uncommitted changes
- **THEN** the surface names the task and states that the changes are not exported
- **AND** the export waits for the person's confirmation

#### Scenario: Export after the confirmation

- **WHEN** the person confirms
- **THEN** the archive carries the task's committed branch and not the uncommitted changes

### Requirement: A board exported with tasks carries each task's data

A board exported as **Configuration and tasks** SHALL carry every task with its fields, notes, and history, its attachments, each conversation including subagent conversations with their stored session records, the question state of those conversations, the board's workflow revision history, the projects the tasks need, the Hub's schedule definitions for those projects, and one Git bundle for each task branch that exists.

#### Scenario: Carry a task with everything it owns

- **WHEN** a board is exported with tasks and a task has two notes, an attachment, a conversation, and a subagent conversation
- **THEN** the archive carries the task, both notes, the attachment, both conversations, and their question state

#### Scenario: Carry the branch as a bundle

- **WHEN** a task's branch exists in its repository
- **THEN** the archive carries one bundle holding the branch's commits

### Requirement: Machine-specific state stays out of the archive

The archive SHALL NOT carry team sharing bindings, credentials, scripted execution state, schedule run state, or a checkout's working tree.

#### Scenario: Leave machine-specific state out

- **WHEN** a board is exported with tasks
- **THEN** no sharing binding, credential, scripted execution state, or schedule run state is in the archive

### Requirement: Coordination Plans travel only with all their boards

A Coordination Plan with its entries and releases SHALL be carried only when its own board and every member's board are exported as **Configuration and tasks**. Otherwise the plan SHALL be omitted and the export result SHALL name the plan and the board that prevents it.

#### Scenario: Omit a plan whose member board is missing

- **WHEN** a plan has a member on a board exported as **Configuration only**
- **THEN** the plan is not carried
- **AND** the result names the plan and that board

#### Scenario: Carry a plan whose boards are all exported with tasks

- **WHEN** every board holding a plan's members is exported with tasks
- **THEN** the archive carries the plan with its entries and releases

### Requirement: Read an import archive and state what each board would do

Import SHALL be reachable from the Boards section of the configuration dialog. Reading a ZIP archive SHALL report, for each board, the destination it would take in the active Hub: new, a replacement of a named board, a copy under a free name, skipped, or blocked with a reason, and for a board with tasks, how many tasks, conversations, and branches it brings. Reading SHALL NOT modify any record.

#### Scenario: Report the plan for a readable archive

- **WHEN** the person picks an archive carrying three boards, one whose name is free and two whose names already exist
- **THEN** the surface states one new board and two conflicts, with the existing board each would replace
- **AND** nothing is created, replaced, or modified

#### Scenario: Report what a board's tasks would bring

- **WHEN** the archive carries a board exported with tasks
- **THEN** the surface states how many tasks, conversations, and branches that board brings

#### Scenario: Block one board without failing the read

- **WHEN** an archive carries one board entry whose workflow cannot be parsed and other readable entries
- **THEN** the unreadable entry is reported as blocked with its reason
- **AND** the readable entries still report their destinations

### Requirement: Refuse an unreadable or previous-format file

Reading SHALL refuse a file with an actionable problem that distinguishes a file that is not a ZIP archive, an archive without a manifest, a manifest that is not valid JSON, an unsupported format version, a manifest that fails its schema, an archive with no board entry, and a previous gzip workflow export, which SHALL be reported as no longer supported.

#### Scenario: Refuse an unreadable file

- **WHEN** the person picks a file that is not a ZIP archive, lacks a manifest, carries an unsupported version, or fails its schema
- **THEN** the surface reports which of those conditions applies
- **AND** nothing is created, replaced, or modified

#### Scenario: Refuse a previous gzip export

- **WHEN** the person picks a gzip-compressed workflow export written before this format
- **THEN** the surface reports that the previous format is no longer supported
- **AND** nothing is created, replaced, or modified

### Requirement: Map projects before importing tasks

Reading an archive with tasks SHALL present a project mapping step. A project whose identity the destination Hub holds SHALL be linked to it automatically. For every other project the person SHALL choose a local folder to register for it or ignore it, and ignoring a project SHALL skip all of its tasks. Nothing SHALL be applied before the person confirms the mapping.

#### Scenario: Link a known project automatically

- **WHEN** the archive names a project whose identity a project of the destination Hub carries
- **THEN** the mapping links them without asking

#### Scenario: Adopt a project from a chosen folder

- **WHEN** the person picks a local folder for an unknown project
- **THEN** that project is registered from the folder and its tasks are imported into it

#### Scenario: Ignore a project

- **WHEN** the person ignores a project
- **THEN** none of its tasks is imported
- **AND** the result reports each as skipped because the project was ignored

### Requirement: Import preserves identifiers and never overwrites

Import SHALL keep the identifiers of tasks, notes, attachments, conversations, and plans. A task whose identifier already exists in the Hub SHALL be skipped and reported with its notes, attachments, and conversations. Import SHALL NOT overwrite, delete, or modify any existing task, note, attachment, conversation, or branch. A board imported as a copy SHALL receive its tasks.

#### Scenario: Skip a task that already exists

- **WHEN** an archived task has the identifier of a task already in the Hub
- **THEN** it is skipped and reported
- **AND** the existing task, its notes, and its conversations are unchanged

#### Scenario: Import tasks into a copy

- **WHEN** a conflicting board is settled as **Create a copy**
- **THEN** its tasks belong to the copy and the existing board's tasks are unchanged

### Requirement: Imported tasks arrive without execution state

An imported task SHALL keep its title, description, stage, order, notes, attachments, and history, and SHALL arrive with no pending transition, instruction, first start, held entry, scripted state, or checkout operation, and with auto mode off.

#### Scenario: Import a task that was mid-workflow

- **WHEN** an archived task sat in a stage with a recorded transition and auto mode on
- **THEN** it is imported in the same stage with auto mode off and no pending transition

### Requirement: Imported conversations are restored closed

Import SHALL restore each conversation, including subagent conversations, at its recorded final state as a closed conversation. It SHALL NOT resume a conversation, send it a message, or start a turn.

#### Scenario: Restore a conversation without waking it

- **WHEN** a task with a conversation and a subagent conversation is imported
- **THEN** both exist as closed conversations with their recorded history
- **AND** no turn starts and no message is delivered

#### Scenario: Leave a conversation that already exists as it is

- **WHEN** a conversation of the imported task already exists in the installation, as it does when the task was deleted and is now restored, because deleting a task archives its conversations
- **THEN** that conversation is neither replaced nor attached to the imported task
- **AND** the task is still imported with the conversations that did not exist
- **AND** the result names the conversations that were left alone

### Requirement: Restore each task's branch and checkout without overwriting

For each imported task whose archive carries a branch, import SHALL create the branch from its bundle, create the task's worktree under the destination's worktree base path, and point the task's conversations at that checkout. An existing branch at the exported commit SHALL be reused. A branch at another commit, a missing base commit, or a checkout that cannot be created SHALL leave the task imported without a worktree and report the reason.

#### Scenario: Recreate a branch and checkout

- **WHEN** a task with a bundled branch is imported into a repository that lacks the branch
- **THEN** the branch exists at the exported commit
- **AND** the task has a worktree under the worktree base path on that branch

#### Scenario: Reuse a matching branch

- **WHEN** the branch already exists at the exported commit
- **THEN** it is reused and no commit is added

#### Scenario: Keep a divergent branch

- **WHEN** the branch exists at a different commit
- **THEN** it is left untouched
- **AND** the task is imported without a worktree and the result names the divergence

#### Scenario: Report a missing base commit

- **WHEN** the bundle's base commit is absent from the destination repository
- **THEN** no branch is created
- **AND** the task is imported without a worktree and the result names the missing commit

### Requirement: Imported schedules start disabled

Import SHALL create each carried schedule definition disabled and without run state, so that an import never causes a prompt to run unattended. A schedule whose project was ignored SHALL be skipped and reported.

#### Scenario: Import a schedule

- **WHEN** an archive carries an enabled schedule
- **THEN** the imported schedule exists disabled

#### Scenario: Skip a schedule of an ignored project

- **WHEN** a schedule's project was ignored in the mapping
- **THEN** the schedule is skipped and reported

### Requirement: Report each task outcome

Besides the board outcomes, the import result SHALL list every task as imported, skipped, or failed, naming the reason for each skipped or failed task. Applying SHALL stay non-atomic: one task failing SHALL NOT prevent another from being applied.

#### Scenario: Apply the tasks that pass

- **WHEN** an archive carries ten tasks and two of them cannot be restored
- **THEN** the other eight are imported
- **AND** the result names each of the two with its reason
