# Spec Delta

## REMOVED Requirements

### Requirement: Export a chosen set of boards as one document

**Reason**: The gzip JSON document carried workflow configuration only, was capped at 4 MB, and could not carry tasks or their data. A streamed ZIP archive replaces it.

**Migration**: Use "Export boards as one ZIP archive". A previous gzip export is no longer read; export the boards again from the installation that holds them.

### Requirement: Read an import file and state what each board would do

**Reason**: Reading was limited to a 4 MB gzip document and to boards. It now covers a ZIP archive with tasks, projects, and branches.

**Migration**: Use "Read an import archive and state what each board would do".

## ADDED Requirements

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
