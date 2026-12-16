# Worktree Management Specification

## Purpose

Support optional task worktrees with explicit creation and attachment controls, coordinated changes to native conversation directories, and safe removal without confusing a worktree with the base project.

## Requirements

### Requirement: Optional worktrees and compact creation notice

A worktree SHALL remain optional for a task whose project is Git-backed. When the project's worktree policy is Ask and such a task has no associated worktree and its missing-worktree notice has not been dismissed, its conversation area SHALL show a compact notice line above the chat with a base-project choice. When that policy is Always create, the notice of such a task SHALL offer creating the worktree without offering a base-project choice. When that policy is Never, the notice SHALL NOT be shown. The notice SHALL present the derived branch and destination in a compact line with its actions, wrapping the actions below the summary only when the drawer is too narrow to keep them inline, and SHALL NOT occupy a card-like block above the conversation. The notice SHALL offer Create and Review in Git; a Git-backed project SHALL always have a derivable destination, with or without a configured worktree base path. Dismissing the notice SHALL record and persist the task's choice to continue in the base project; it SHALL NOT create a branch or worktree or change any conversation's effective directory. For such a task under the Ask policy that also has no conversation, the conversation area SHALL withhold the explicit first-conversation start action, including the plus action, until the notice is dismissed or a created or attached worktree is ready. Under the Never policy the conversation area SHALL NOT withhold that action for the worktree choice. A worktree that is preparing or in error SHALL NOT satisfy that choice. A stage instruction that would create the task's first conversation SHALL NOT create it while the choice is pending; the execution preparation defined by Worktree choice before a card's first execution SHALL ask for that choice first. A task whose project is a folder project SHALL NOT show the notice and SHALL NOT offer any worktree action.

#### Scenario: Open a task without a worktree

- **WHEN** a user opens the conversation area of a Git-backed task that has no worktree and whose missing-worktree notice has not been dismissed
- **THEN** a compact notice line above the chat offers a base-project choice
- **AND** the notice line shows the derived branch and destination
- **AND** the notice also offers Create and Review in Git
- **AND** if the task has no conversation, the explicit first-conversation start action is withheld

#### Scenario: Dismiss the missing-worktree notice

- **WHEN** the user chooses to continue in the base project for a task that has no worktree
- **THEN** the notice is hidden and the choice is persisted
- **AND** no Git resources are created and no conversation's effective directory changes
- **AND** the explicit first-conversation start action becomes available when the task has no conversation

#### Scenario: No notice for a folder project

- **WHEN** a task belongs to a folder project
- **THEN** no missing-worktree notice is shown
- **AND** no worktree action is offered in its conversation area or drawer

#### Scenario: Create a worktree before the first conversation

- **WHEN** a Git-backed task has no conversation and the user creates or attaches a worktree
- **THEN** the explicit first-conversation start action becomes available when the worktree is ready
- **AND** the first conversation uses the worktree's effective directory

#### Scenario: Worktree still preparing or in error

- **WHEN** a worktree is preparing or is in error
- **THEN** the explicit first-conversation start action remains withheld
- **AND** the Git and operation surfaces expose the next step

#### Scenario: Stage instruction before the worktree choice

- **WHEN** a stage instruction would need a conversation while the worktree choice is pending
- **THEN** the execution preparation asks for the worktree choice first
- **AND** no first conversation is created before that choice is resolved
- **AND** the first conversation uses the resolved directory

#### Scenario: Existing conversation before the worktree

- **WHEN** a Git-backed task already has a conversation and the user creates a worktree later
- **THEN** the existing conversation is migrated as before
- **AND** the explicit first-conversation start gate does not apply

#### Scenario: No notice under the Never policy

- **WHEN** a user opens the conversation area of a Git-backed task whose project worktree policy is Never and which has no worktree
- **THEN** no missing-worktree notice is shown
- **AND** the explicit first-conversation start action is available when the task has no conversation

#### Scenario: Notice offers only creation under the Always create policy

- **WHEN** a user opens the conversation area of a Git-backed task whose project worktree policy is Always create and which has no worktree
- **THEN** the notice offers creating the worktree
- **AND** the notice does not offer continuing in the base project

### Requirement: Worktree choice before a card's first execution

When a Git-backed task has no conversation, no worktree, no recorded base-project choice, and its project's worktree policy is Ask, the execution preparation SHALL ask whether to create a worktree before the task's first execution starts, SHALL ask it before the move or run action is applied, and SHALL close that question as soon as it is answered. The answer SHALL decide the directory of the first execution: creating a worktree SHALL admit the task's title-derived default worktree as a background context operation after the move, and continuing SHALL record and persist the base-project choice. When that policy is Always create, the preparation SHALL NOT ask, SHALL NOT record a base-project choice, and SHALL admit the task's default worktree as a background context operation after the move; a choice the task already recorded for itself SHALL stand. An explicit first conversation for such a task SHALL create that default worktree before the conversation exists, so the policy cannot be bypassed, and SHALL fail with the derivation problem when its destination cannot be derived. When that policy is Never, the preparation SHALL NOT be presented, SHALL NOT create a worktree, SHALL NOT record a per-task choice, and the first conversation SHALL be created in the base project directory before the countdown is armed. When a default worktree destination cannot be derived, the creation SHALL fail with the derivation problem and that failure SHALL be reported in the card status region, and in the drawer operation status and the Git section when the host recorded it, instead of presenting a question; the execution SHALL NOT start until the destination is resolved. That question, when it applies, SHALL offer creating a worktree from the task's title-derived defaults or continuing in the base project, and it SHALL use the same derived branch, destination, and source defaults as the missing-worktree notice and the Git section. A Git-backed project SHALL always have a valid default destination, with or without a configured worktree base path, as defined by Title-derived worktree defaults. Declining SHALL record and persist the base-project choice and SHALL NOT create a branch or worktree. A created worktree SHALL be ready before the first conversation is created for the execution, so that conversation uses the worktree directory. A failed background creation SHALL keep the task's stage and position, SHALL keep the unresolved entry, SHALL create no first conversation, and SHALL be reported in the card status region; a failure the host recorded SHALL also be reported in the drawer operation status and the Git section, with the recovery actions defined by Visible operation status and recovery in `task-conversations`. The automatic first execution on task creation SHALL NOT present this choice; for a Git-backed project it SHALL admit the default worktree unless that project's policy is Never, in which case it SHALL use the project directory, and for a folder project it SHALL use the project directory. A cross-card message delivery that needs the target task's first conversation SHALL NOT present this choice; for a Git-backed task it SHALL create the default worktree before creating the conversation unless that project's policy is Never, in which case it SHALL use the current effective directory, and for a folder project or a task with a recorded base-project choice it SHALL use the current effective directory. A worktree binding in the preparing or error state SHALL block that delivery with an actionable error and SHALL NOT create a worktree or a conversation. A worktree binding in the preparing or error state SHALL block the task's first execution: the preparation SHALL explain that the binding must be resolved in the Git section, SHALL NOT offer creating a worktree or continuing in the base project, and the move or run action SHALL NOT proceed. That block SHALL apply only to the task's first execution; a task that already has a conversation SHALL keep executing while its binding is in that state.

#### Scenario: Ask before the first drop

- **WHEN** the user drops a task with no conversation and no worktree on a permitted instructed stage
- **THEN** the execution preparation asks whether to create a worktree
- **AND** the task does not move while that question is open
- **AND** the task moves once the question is answered, and the creation follows in the background

#### Scenario: Create from derived defaults

- **WHEN** the user chooses to create a worktree and a valid destination can be derived
- **THEN** a worktree is created in the background with the derived branch, destination, and source
- **AND** the first conversation is created after the worktree is ready
- **AND** the first conversation uses the worktree directory

#### Scenario: Continue in the base project

- **WHEN** the user chooses to continue in the base project
- **THEN** no branch or worktree is created
- **AND** the base-project choice is recorded and persisted
- **AND** the first conversation is created in the base project directory

#### Scenario: No derivable destination

- **WHEN** no worktree base path is configured and the user chooses to create a worktree
- **THEN** the worktree is created at the repository-sibling destination defined by Title-derived worktree defaults
- **AND** the first conversation is created after the worktree is ready
- **AND** the first conversation uses the worktree directory

#### Scenario: Creation fails

- **WHEN** worktree creation fails after the task moved
- **THEN** the failure is reported in the card status region
- **AND** a failure the host recorded is also reported in the drawer operation status and the Git section
- **AND** no first conversation is created
- **AND** the task keeps the stage it moved to and its unresolved entry

#### Scenario: Blocked by an errored binding

- **WHEN** a task with no conversation has a worktree binding in the preparing or error state
- **THEN** the execution preparation explains that the binding must be resolved in the Git section
- **AND** it does not offer creating a worktree or continuing in the base project
- **AND** the card does not move and no instruction is sent

#### Scenario: Blocked binding does not affect later executions

- **WHEN** a task that already has a conversation has a worktree binding in the preparing or error state
- **THEN** its moves and stage instructions proceed as before
- **AND** no worktree block is presented

#### Scenario: No worktree question for a folder project

- **WHEN** the task belongs to a folder project
- **THEN** no execution preparation is presented
- **AND** the first conversation uses the project directory before the countdown is armed

#### Scenario: No worktree question after a recorded base choice

- **WHEN** the task has a recorded base-project choice
- **THEN** no execution preparation is presented
- **AND** the first conversation is created in the base project directory when the instruction is dispatched

#### Scenario: No question for the automatic creation start

- **WHEN** the automatic first execution on task creation runs for a Git-backed task
- **THEN** the execution preparation does not ask the worktree choice
- **AND** the default worktree is created
- **AND** the first conversation uses its directory

#### Scenario: No worktree question for a cross-card message

- **WHEN** a cross-card message delivery needs the first conversation of a Git-backed task with no worktree and no recorded base-project choice
- **THEN** the delivery does not ask the worktree choice
- **AND** the default worktree is created
- **AND** the first conversation uses its directory

#### Scenario: Block a cross-card message on an errored binding

- **WHEN** a cross-card message delivery needs the first conversation of a task whose worktree binding is preparing or in error
- **THEN** the delivery fails with an actionable error
- **AND** no worktree and no conversation are created
- **AND** nothing is delivered

#### Scenario: No question under the Always create policy

- **WHEN** the user drops a task with no conversation and no worktree whose project worktree policy is Always create
- **THEN** the execution preparation asks no worktree question
- **AND** it admits the default worktree in the background after the task moves
- **AND** no base-project choice is recorded

#### Scenario: No question and no worktree under the Never policy

- **WHEN** the user drops a task with no conversation and no worktree whose project worktree policy is Never
- **THEN** no execution preparation is presented
- **AND** no worktree and no branch are created
- **AND** the first conversation is created in the base project directory before the countdown is armed
- **AND** no per-task choice is recorded

#### Scenario: Fall back to the question without a derivable destination

- **WHEN** the project worktree policy is Always create and no valid worktree destination can be derived
- **THEN** the preparation does not fall back to the question
- **AND** the creation fails with the derivation problem
- **AND** the failure is reported in the card status region
- **AND** the execution does not start until the destination is resolved

#### Scenario: Automatic start respects the Never policy

- **WHEN** the automatic first execution on task creation runs for a Git-backed task whose project worktree policy is Never
- **THEN** the execution preparation creates no worktree
- **AND** the first conversation uses the project directory

### Requirement: Git tab supports new and existing branches
The task's Git section SHALL provide worktree creation using a new branch or an existing branch. The user SHALL be able to specify the destination worktree path and MAY choose a source branch when creating a new branch; when the source is omitted, the project's configured default branch or HEAD SHALL be used. Choosing an existing branch SHALL create a worktree for that branch, distinct from attaching an already existing worktree. Branch selection SHALL support searching the available local branches.

#### Scenario: Create a worktree with a new branch
- **WHEN** a user selects new-branch creation, specifies a branch name, source branch, and destination path, and the requested Git operation succeeds
- **THEN** the task becomes associated with the new worktree and branch

#### Scenario: Create a new branch without a source
- **WHEN** a user selects new-branch creation, leaves the source branch empty, and requests creation
- **THEN** the host uses the project's configured default branch or HEAD
- **AND** the task becomes associated with the new worktree and branch

#### Scenario: Create a worktree for an existing branch
- **WHEN** a user selects an existing branch and destination path and creation succeeds
- **THEN** the task becomes associated with the newly created worktree for that existing branch

#### Scenario: Search for a branch
- **WHEN** the user enters text in the source-branch or existing-branch selector
- **THEN** the selector offers only local branches that match the text

### Requirement: Compact Git worktree state

The Git section SHALL present the worktree as one of four states: no worktree, creating, ready, or error. In the ready state it SHALL show the branch, path, and a removal action with inline confirmation. In the creating state it SHALL show progress. In the no-worktree or error state it SHALL show the creation form or failure and a retry path. When a worktree binding records a persisted error, the error state SHALL present that recorded reason. Operation recovery and discard consent SHALL remain available. The primary view SHALL NOT require base project path, Git root, effective directory, or ownership; those SHALL remain available through a secondary detail surface.

#### Scenario: Inspect a ready worktree

- **WHEN** the task has a ready worktree
- **THEN** the Git section shows its branch, path, state, and removal action
- **AND** the worktree creation form is not shown

#### Scenario: Inspect a creating or failed worktree

- **WHEN** the worktree is being created or has failed
- **THEN** the Git section shows that state and the applicable retry path
- **AND** recovery information for a partial operation remains available

#### Scenario: Inspect a binding removed externally

- **WHEN** another task's forced deletion removed this task's checkout and persisted a binding error
- **THEN** the Git section presents the recorded error and explains that the checkout was removed externally
- **AND** creation, attachment, and removal remain available for the task to recover

#### Scenario: Use the secondary detail surface

- **WHEN** the user needs the base project path, Git root, or effective directory
- **THEN** those values are available from a secondary detail surface rather than the primary Git view

### Requirement: Unclaimed checkouts remain visible
When unclaimed checkouts exist for a task, the Git section SHALL show a compact warning that lists each path, branch, and recorded error. The plugin SHALL NOT attach or remove an unclaimed checkout automatically. Task deletion SHALL leave unclaimed checkouts on disk and SHALL report that they remain.

#### Scenario: Show unclaimed checkouts
- **WHEN** a task has unclaimed checkouts
- **THEN** the Git section lists their paths, branches, and errors in a compact warning

#### Scenario: Delete a task with unclaimed checkouts
- **WHEN** a task with unclaimed checkouts is deleted
- **THEN** those checkouts are not removed and remain on disk
- **AND** the deletion result reports that they remain

### Requirement: Attach an existing external worktree
The Git section SHALL support attaching an already existing worktree that belongs to the task's intended Git repository. Attachment SHALL use the existing directory and branch rather than recreate that worktree. The effective project directory SHALL preserve the project's relative path inside its Git root.

#### Scenario: Attach an existing monorepo worktree
- **WHEN** an existing worktree for the task's Git repository is selected at /external/feature-tree and the project is located at services/api relative to the Git root
- **THEN** successful attachment associates that worktree with the task and resolves its effective directory to /external/feature-tree/services/api without recreating the worktree

#### Scenario: Reject a worktree from a different repository
- **WHEN** a selected existing worktree belongs to a different Git repository from the task's project
- **THEN** the plugin reports the context mismatch instead of switching the task's conversations into that repository

### Requirement: Wait for every conversation before directory changes
A requested switch to or from a worktree SHALL wait until every conversation tab belonging to the task is idle. The plugin SHALL NOT force that switch while any of those conversations is executing. After a successful switch, every existing task conversation SHALL use the resolved target project directory and SHALL retain its native session identity and history.

#### Scenario: One conversation is still executing
- **WHEN** a worktree directory switch is requested while at least one of the task's conversation tabs is executing
- **THEN** the switch waits and the existing effective conversation directories remain unchanged until every task conversation is idle

#### Scenario: Switch all idle conversations to the worktree project
- **WHEN** every task conversation is idle and a switch to a worktree project directory successfully completes
- **THEN** all of the task's existing sessions use that directory with their identities and histories preserved

### Requirement: Remove only the worktree while retaining the task

The Git section SHALL support removing an associated worktree independently of permanently deleting its task. A confirmed worktree-only removal SHALL be durably recorded before slow cleanup begins and SHALL execute in the background through the destructive-operation lane for its repository; the confirmation SHALL close on acceptance and SHALL NOT remain busy while the directory returns, checkout removal, or workspace cleanup run. Admission SHALL be decided from persisted state only, requiring that the task exists, its recorded worktree binding still matches the confirmed target, no other context operation holds it, and no pending transition is mid-delivery; the authoritative preflight covering conversation idleness, canonical target stability, checkout sharing, and local-change detection SHALL run inside the lane, where a busy conversation defers the removal to waiting until every conversation is idle. A failed queued preflight SHALL be recorded as a failed operation naming its failing phase rather than remaining a command rejection. A successful worktree-only removal SHALL retain the task, its conversations and histories, its shared notes, and its Git branch, and SHALL return every task conversation's effective directory to the base project path rather than the Git root. Destructive removal SHALL remain subject to the required explicit discard confirmation for local changes, which is reached through the recorded failure and its recovery. When admission is rejected from persisted state, the confirmation SHALL remain open with the failure; when an accepted removal later fails, the failure SHALL be presented in the task card status, the board destructive-operation notice, and the drawer operation status.

#### Scenario: Remove a clean, unshared worktree from an idle task

- **WHEN** all task conversations are idle, the associated worktree is not in use by another task or session, the worktree is clean, and the user confirms worktree-only removal
- **THEN** the removal is accepted and the confirmation closes
- **AND** successful removal deletes that worktree while retaining the task, conversations, notes, and branch and returns every task conversation to its base project path

#### Scenario: Queue the removal without inspecting the checkout

- **WHEN** the user confirms worktree-only removal for a task whose recorded binding still matches the confirmed target, with no other operation and no transition mid-delivery
- **THEN** the host records the operation and returns the response without inspecting Git or native conversations
- **AND** the card presents a queued or in-progress removal status

#### Scenario: Return a monorepo task to its base subproject

- **WHEN** a worktree-only removal succeeds for an idle task whose base project path is /repos/platform/services/api and whose Git root is /repos/platform
- **THEN** all task conversations use /repos/platform/services/api rather than /repos/platform

#### Scenario: Queued preflight failure remains recoverable

- **WHEN** the queued removal finds a changed target, a shared checkout, or local changes requiring consent
- **THEN** the operation is recorded as failed with its failing phase and the task, worktree, and conversations are left unchanged
- **AND** the card status, the board notice, and the drawer operation status present the failure and its recovery actions
- **AND** retrying re-runs the preflight, requiring the separate discard consent when local changes caused the failure

#### Scenario: A busy conversation defers the queued removal

- **WHEN** the queued removal finds a conversation that is still running
- **THEN** the operation is recorded as waiting rather than failed and the checkout is untouched
- **AND** the removal resumes after the conversations settle, without stopping them

#### Scenario: Pre-admission rejection remains in the confirmation

- **WHEN** the host rejects the confirmed removal from persisted state before recording the operation
- **THEN** the confirmation remains open with the failure and the applicable recovery action

#### Scenario: Failure remains visible after acceptance

- **WHEN** an accepted worktree-only removal later fails
- **THEN** the card status, the board notice, and the drawer operation status present the failure
- **AND** the task and its conversations remain available for recovery

### Requirement: No worktree means no base-directory removal
Worktree removal SHALL target only the task's associated worktree. A task without an associated worktree SHALL NOT cause the plugin to remove its base project directory or Git root as a substitute.

#### Scenario: Request removal for a task without a worktree
- **WHEN** a worktree-removal action is evaluated for a task with no associated worktree
- **THEN** neither its base project path nor its Git root is treated as a worktree to delete

### Requirement: Preserve host policy and report compatibility failures
Conversation directory changes and every Git operation other than a worktree creation, removal, or repair SHALL respect the active host filesystem policy. The plugin SHALL surface actual sandbox denials or unsupported host integration rather than bypass them or claim the denied operation succeeded. Changing a working directory or attaching a worktree SHALL NOT be treated as granting filesystem permissions.

Git commands the plugin builds itself SHALL run through the host confinement backend under the participating conversations' policies and SHALL accept a backend that reports full or partial enforcement. A missing backend, a failing backend, or any other enforcement result SHALL fail closed before Git runs. Scripted stages SHALL keep requiring full enforcement.

Creating, removing, and repairing a worktree with Git SHALL run without process confinement, SHALL canonicalize every target path, SHALL refuse a target whose resolution changed after validation, and SHALL keep the repository ownership, target, sharing, and discard checks. They SHALL run with Git hooks and fsmonitor disabled, and every filter driver that the repository's local or worktree configuration mentions SHALL keep only its global and system settings. Moving a task's conversations into a checkout it created or attached SHALL complete that action: the destination SHALL be canonicalized and SHALL NOT be held to a conversation's writable roots, and the move SHALL NOT grant the conversation any access. Every other Git read and write SHALL stay confined, including for a task without conversations, and a write SHALL be refused when a participating policy does not permit every required path.

#### Scenario: Host policy denies worktree creation
- **WHEN** the host or the operating system refuses a filesystem effect required to create, remove, or repair a requested worktree
- **THEN** the plugin reports that failure and does not bypass it or report the operation as successful

#### Scenario: A confined conversation plants a hook or filter in the repository
- **WHEN** the repository's `.git` directory holds a hook, a `core.fsmonitor` command, or a filter driver defined in its local configuration, and a worktree is created or removed
- **THEN** Git runs none of them
- **AND** a filter driver defined only in global configuration still runs

#### Scenario: Host policy denies a confined Git write
- **WHEN** a Git write other than a worktree creation, removal, or repair needs a path outside a participating conversation's permitted roots
- **THEN** the plugin reports that denial and does not bypass the policy or report the denied write as successful

#### Scenario: A new directory does not confer access rights
- **WHEN** a conversation targets an attached worktree outside its original workspace grouping and a subsequent required operation is denied by the host policy
- **THEN** the plugin surfaces the actual denial rather than presenting the working-directory change as authorization to access that location

#### Scenario: A partially enforcing backend runs plugin-built Git
- **WHEN** the host confinement backend reports partial enforcement, as the Windows ACL backend does
- **THEN** a plugin-built Git command runs through the backend's wrapped argv instead of failing with `SANDBOX_INCOMPLETE`

#### Scenario: Worktree creation outside every workspace
- **WHEN** a task whose conversations are confined creates a worktree under a base path outside their workspaces
- **THEN** `git worktree add` runs without process confinement after its target is canonicalized and validated
- **AND** the task's conversations move into the new checkout without its path being held to their writable roots

### Requirement: Title-derived worktree defaults
When the Git section offers new-branch creation for a task without a worktree, it SHALL derive the default branch name from the task title. The derivation SHALL use lowercase ASCII, transliterate diacritics, replace runs of other characters with a single hyphen, trim leading and trailing hyphens, and limit the result to 48 characters. An empty result SHALL fall back to `task`. The default branch name SHALL NOT include a task UUID or a `task/` prefix. When a worktree base path is configured, the default destination SHALL be the base path joined with the default branch name. When no base path is configured, the default destination SHALL be the parent directory of the project's Git root joined with the repository directory name and the default branch name, in the form `<parent>/<repository>-<branch>`.

#### Scenario: Derive a branch name from an accented title
- **WHEN** a task titled "Criação de tarefas" opens worktree creation with a new branch
- **THEN** the suggested branch name is `criacao-de-tarefas`
- **AND** with the base path `/worktrees` the suggested destination is `/worktrees/criacao-de-tarefas`

#### Scenario: Fall back for a title without ASCII letters or digits
- **WHEN** the task title produces an empty slug
- **THEN** the suggested branch name is `task`

#### Scenario: No configured base path
- **WHEN** no worktree base path is configured and the project's Git root is `<parent>/<repository>`
- **THEN** the suggested destination is `<parent>/<repository>-<default branch name>`
- **AND** the destination is derived without user input

### Requirement: Collision-free title-derived names
The default new-branch name and destination SHALL avoid collisions. A candidate SHALL be rejected when a local branch with that name exists in the task's repository, when the candidate destination is already used by another task's worktree or pending creation, or when the destination already exists on the filesystem. The Git section SHALL append `-2`, `-3`, and so on to the derived name until both the branch and the destination are free. The branch and destination SHALL advance together so the destination follows the same derivation rule for the renamed branch: the configured base path joined with the branch, or the repository-sibling `<repository>-<branch>` when no base path is configured. Existing-branch creation SHALL retain the existing branch name and SHALL NOT apply a counter.

#### Scenario: Duplicate task titles
- **WHEN** a task whose derived name is `fix-login` is created after `fix-login` already exists as a local branch or destination
- **THEN** the suggested branch and destination use `fix-login-2`

#### Scenario: Existing branch
- **WHEN** the user chooses an existing branch whose name or destination collides
- **THEN** the existing branch name is kept
- **AND** no counter is applied to the branch

### Requirement: Editable title-derived defaults
The Git section SHALL prefill the new-branch name and destination with the derived defaults. The user SHALL be able to edit both fields. While the user has not edited the destination, changing the branch name SHALL update the destination using the same derivation rule: the configured base path joined with the edited branch name, or the repository-sibling `<repository>-<edited branch name>` when no base path is configured. Editing the destination SHALL stop that synchronization, and a reset action SHALL restore the derived default. A manually entered branch or destination SHALL be authoritative and SHALL be validated when creation is requested; the plugin SHALL NOT silently rename a manually entered branch. Editing a task title after a worktree exists SHALL NOT rename its branch or move its worktree.

#### Scenario: Branch edit updates an untouched destination
- **WHEN** the user changes the suggested branch name and has not edited the destination
- **THEN** the destination updates under the same derivation rule used for the suggested default

#### Scenario: Manual destination override
- **WHEN** the user edits the destination and then changes the branch name
- **THEN** the destination retains the user's edited value

#### Scenario: Reset the destination
- **WHEN** the user activates the reset action after editing the destination
- **THEN** the destination returns to the derived default for the current branch name

#### Scenario: Manual name collision
- **WHEN** the user requests creation with a manually entered branch or destination that collides
- **THEN** the plugin reports the Git failure instead of silently renaming the branch

#### Scenario: Title edit after worktree creation
- **WHEN** the user edits the task title after its worktree exists
- **THEN** the branch name and worktree destination remain unchanged

### Requirement: One-click worktree creation from the missing-worktree notice

The missing-worktree notice SHALL offer a Create action that starts a new-branch worktree creation from derived defaults without requiring the user to visit the Git section. Before creation, the notice SHALL show the derived branch and destination, and SHALL expose the source branch (the project default or HEAD) in the notice's tooltip when available. Activating Create SHALL NOT start an agent.

#### Scenario: Show the derived preview in one line

- **WHEN** a task has no worktree
- **THEN** the notice line shows the derived branch and destination
- **AND** the notice's tooltip exposes the source branch

#### Scenario: Create from the notice with defaults

- **WHEN** a task has no worktree and the user activates Create in the notice
- **THEN** a worktree is requested with the displayed collision-free branch and destination
- **AND** the task conversations follow the normal worktree creation flow
- **AND** no agent message is sent

#### Scenario: No base path configured

- **WHEN** no worktree base path is configured and the user activates Create in the notice
- **THEN** a worktree is requested at the repository-sibling destination defined by Title-derived worktree defaults
- **AND** no Git section redirect is presented
- **AND** no agent message is sent

#### Scenario: Creation fails
- **WHEN** the worktree request fails, for example because the branch or destination became occupied
- **THEN** the notice shows an actionable error
- **AND** the user can review the current values in the Git section before retrying

#### Scenario: Task operation is active
- **WHEN** the task has an unresolved context operation or confirmed transition
- **THEN** the notice's Create action is unavailable until that operation is resolved

### Requirement: Shared worktree creation defaults
The notice and the Git section SHALL present the same derived branch, destination, and source defaults for the same task. A source branch MAY be omitted, in which case the host SHALL use the project's configured default branch or HEAD. A draft edited in the Git section SHALL remain authoritative when the notice creates from it, and SHALL NOT be silently renamed. A new-branch creation request MAY also omit the branch and the destination; the host SHALL then derive the collision-free title defaults at the moment creation runs, using the same derivation, collision avoidance, and destination rules as the Git section, and SHALL create the checkout with the values it derived. A branch or destination supplied by the request SHALL remain authoritative and SHALL NOT be replaced by a derived value.

#### Scenario: Consistent defaults across surfaces
- **WHEN** the notice has loaded its derived defaults and the user opens the Git section without editing them
- **THEN** the Git section shows the same branch, destination, and source

#### Scenario: Empty source branch
- **WHEN** the project has no configured default branch and creation is requested without a source branch
- **THEN** the host uses HEAD as the source

#### Scenario: Manual draft remains authoritative
- **WHEN** the user edits the branch or destination in the Git section and then creates from the notice
- **THEN** the edited values are used rather than silently restored to the title-derived defaults

#### Scenario: Creation derives the defaults it uses
- **WHEN** a new-branch creation request omits both the branch and the destination
- **THEN** the host derives the collision-free title defaults at creation time
- **AND** the created checkout uses exactly that branch and destination
- **AND** the task's conversations follow the normal worktree creation flow

#### Scenario: A name occupied before creation runs
- **WHEN** a new-branch creation request omits the branch and the derived name became occupied after the defaults were last displayed
- **THEN** the host advances the derived branch and destination together under the collision rule before creating
- **AND** the creation does not fail because of the newly occupied name

#### Scenario: Supplied values are never replaced
- **WHEN** a creation request supplies a branch and a destination that differ from the derived defaults
- **THEN** the host creates the checkout with the supplied values
- **AND** a collision on a supplied value is reported as a Git failure instead of being silently renamed

### Requirement: Protect worktrees shared outside the task conversation lineage

For worktree-only removal, the plugin SHALL refuse the operation when the checkout is associated with another task or is in use by a native DSH session outside the task's conversation lineage. The refusal SHALL collect every blocking task and every blocking native session in its details rather than reporting only the first blocker. The task's conversation lineage SHALL consist of its retained top-level conversation sessions plus their direct and nested native subagent descendants whose session header records `origin: subagent`. Retained top-level conversation sessions SHALL include conversations created for the task and forks the task adopted. A fork that no task adopted, and any unrelated session, SHALL remain foreign. A confirmed worktree-only removal MAY accept an explicit force option that bypasses this shared-checkout refusal; force SHALL NOT bypass host filesystem policy, discard consent, or the refusal to remove a checkout with an active operation from another task. When the associated worktree directory no longer exists, the plugin SHALL NOT fail the sharing preflight because of that absence; the Git removal path SHALL treat the already-absent checkout as completed.

#### Scenario: A task's own subagent child does not block removal

- **WHEN** a task's worktree is idle and its only other related native session is a direct or nested subagent descendant of one of the task's conversations
- **THEN** the plugin does not report the worktree as shared and proceeds with the confirmed removal

#### Scenario: An adopted fork does not block removal

- **WHEN** a task's worktree is idle and its only other related native session is a fork the task adopted
- **THEN** the plugin does not report the worktree as shared and proceeds with the confirmed removal

#### Scenario: A foreign native session blocks removal

- **WHEN** a native session outside the task's conversation lineage has its effective directory inside the worktree
- **THEN** the plugin refuses removal with an actionable shared-worktree error and leaves the checkout intact

#### Scenario: An unadopted fork blocks removal

- **WHEN** a fork that no task adopted has its effective directory inside the worktree
- **THEN** the plugin refuses removal with an actionable shared-worktree error and leaves the checkout intact

#### Scenario: A checkout associated with another task blocks removal

- **WHEN** another task is associated with the same checkout or a nested path inside it
- **THEN** the plugin refuses removal and identifies the other task in the error details

#### Scenario: Every blocker is reported together

- **WHEN** the checkout is associated with another task and used by one or more foreign native sessions
- **THEN** the refusal details identify every blocking task and every blocking native session

#### Scenario: Active operation on the same checkout blocks force

- **WHEN** another task has an active context operation on the same checkout
- **THEN** a forced removal is refused without removing the checkout
- **AND** the force action becomes available again after that operation settles

#### Scenario: Missing worktree directory does not block removal

- **WHEN** a confirmed removal targets an associated worktree directory that no longer exists
- **THEN** the sharing preflight does not fail because the directory is absent
- **AND** the Git removal path treats the already-absent checkout as completed

### Requirement: Plain checkout after Git association removal
When a project loses its Git association, existing checkout bindings SHALL be retained as plain checkouts. Each affected task SHALL keep its current effective directory, its conversations SHALL keep running in that checkout, and no Git operation SHALL be offered for it. Returning the task to its base project, removing the checkout, or attaching another checkout SHALL be unavailable while the project has no Git root.

The task drawer SHALL omit the Git section and the missing-worktree notice for such a task and SHALL present a compact indication that its checkout is no longer Git-managed. Deleting such a task SHALL archive its conversations and remove its card and notes, SHALL NOT delete the checkout directory, and SHALL report the retained checkout path in the confirmation and in the result. Unclaimed checkouts SHALL remain untouched.

#### Scenario: Keep working in a plain checkout
- **WHEN** a task has an associated checkout and its project's Git association is removed
- **THEN** the task keeps its effective directory
- **AND** its conversations continue running in that checkout
- **AND** no Git operation is offered for the checkout

#### Scenario: Omit Git affordances for a plain checkout
- **WHEN** the user opens a task whose project is a folder project and whose checkout binding remains
- **THEN** the drawer does not present the Git section or the missing-worktree notice
- **AND** the drawer states that the checkout is no longer Git-managed

#### Scenario: Withhold return and removal for a plain checkout
- **WHEN** a task has a plain checkout
- **THEN** returning to the base project, removing the checkout, and attaching another checkout are unavailable

#### Scenario: Delete a task with a plain checkout
- **WHEN** the user confirms deleting a task that has a plain checkout
- **THEN** its conversations are archived and its card and notes are removed
- **AND** the checkout directory remains on disk
- **AND** the confirmation and the result state that the checkout path was retained

#### Scenario: Leave unclaimed checkouts untouched
- **WHEN** a task with a plain checkout also records unclaimed checkouts
- **THEN** those paths are not modified or removed when the task is deleted

### Requirement: Consented force removal of a shared checkout

When a worktree-only removal fails the sharing preflight with `SHARED_WORKTREE`, the plugin SHALL offer a force removal action. The force confirmation SHALL list every blocking task and every blocking native conversation, SHALL state that the shared checkout directory will be removed, and SHALL require explicit opt-in before the destructive action is enabled. Force SHALL bypass only the sharing guard. A successful forced worktree-only removal SHALL return the task's conversations to the base project, remove the shared checkout, retain the task, conversations, notes, and Git branch, and persist an error on every other task bound to the removed checkout without rewriting that task's effective directory.

#### Scenario: Force removal consent

- **WHEN** a worktree-only removal fails because the checkout is shared
- **THEN** the failure surface offers a force removal action
- **AND** the force confirmation lists the affected tasks and conversations and requires explicit opt-in

#### Scenario: Forced worktree-only removal completes

- **WHEN** the user explicitly opts in and the preflight otherwise permits removal
- **THEN** the shared checkout is removed
- **AND** the task, its conversations, notes, and branch are retained
- **AND** every task conversation returns to the base project path

#### Scenario: Forced removal records affected bindings

- **WHEN** the forced removal removes a checkout bound to another task
- **THEN** that other task's binding records an error identifying the forced removal
- **AND** that other task's effective directory is not silently changed

#### Scenario: Forced removal respects host policy and local changes

- **WHEN** host policy denies the removal or the checkout has local changes without discard consent
- **THEN** the checkout is not removed
- **AND** the applicable denial or discard consent is presented without claiming success

### Requirement: Recoverable creation attempt state

A worktree creation SHALL record, before invoking Git, the canonical destination and the branch mode it will use, and SHALL record the source commit it resolved. When a creation fails after Git may have written, the host SHALL record the observed destination state as one of: directory absent, directory present and empty, or directory present with content, together with the registration state: registered, orphan, or none. The recorded state SHALL be revalidated before any recovery action is decided, and the record SHALL be updated from that revalidation. An attempt recorded before the source commit was persisted SHALL resolve the source once from its recorded source branch, otherwise the project's configured default branch, otherwise HEAD, in that order.

#### Scenario: Record the attempt before Git runs

- **WHEN** a new-branch creation is about to invoke Git
- **THEN** the attempt records its canonical destination, branch mode, branch name, and resolved source commit before the command runs

#### Scenario: Classify a partial checkout

- **WHEN** a creation fails while the destination directory exists and no registered worktree claims it
- **THEN** the recorded state is directory present with content and registration none

#### Scenario: Classify a vanished destination

- **WHEN** a creation fails while the destination directory no longer exists but a registration for it remains
- **THEN** the recorded state is directory absent and registration orphan

#### Scenario: Resolve a record written before the source commit existed

- **WHEN** a failed creation was recorded without a source commit
- **THEN** recovery resolves it once from the recorded source branch, otherwise the configured default branch, otherwise HEAD
- **AND** the attempt is updated with the resolved commit

### Requirement: Recovery when a failed creation left no effect

A failed creation whose destination directory does not exist and whose registration is absent or orphaned SHALL NOT keep an unverifiable attempt. The host SHALL clear the attempt and SHALL make Retry, Return, and task deletion available as if no attempt had been retained, including for a journal recorded before this rule existed. Clearing an attempt SHALL NOT create, adopt, move, or delete a branch, and SHALL NOT be reported as a successful creation.

#### Scenario: An absent destination frees recovery

- **WHEN** a failed creation has no destination directory and no registration
- **THEN** retrying the creation clears the retained attempt and starts a new attempt
- **AND** returning the conversations to the base project is available

#### Scenario: A vanished destination frees deletion

- **WHEN** the user confirms deleting a task whose failed creation left no directory and no registration
- **THEN** the deletion proceeds under its own confirmations instead of being refused by the retained attempt

#### Scenario: An already stuck journal heals without manual work

- **WHEN** a task carries a failed creation recorded before this behavior existed and its destination no longer exists
- **THEN** the next recovery action clears the attempt instead of failing again
- **AND** no manual directory, branch, or registration change is required

#### Scenario: Clearing an attempt has no Git effect

- **WHEN** an attempt is cleared because it left no effect
- **THEN** no branch is created, adopted, moved, or deleted
- **AND** the outcome is not presented as a successful creation

### Requirement: Discard an incomplete checkout and retry

For a failed creation whose destination is present and is not a registered worktree, the host SHALL offer one recovery action that discards the incomplete checkout and retries the same creation. It SHALL require explicit confirmation before anything is removed, and the confirmation SHALL name the canonical destination, every empty parent directory the discard may remove, and the branch the retry will reuse. The discard SHALL remove the canonical destination only when it is not a registered worktree and is not the base project path, the Git root, or an ancestor of either. It SHALL clear an orphan registration for that exact destination. It SHALL then remove each empty directory above the destination, from the deepest upward, stopping before the configured worktree base path. When no worktree base path is configured, it SHALL remove no parent directory. The retry SHALL run as part of the same accepted action and SHALL be recorded as a new attempt.

#### Scenario: The confirmation describes the consequence

- **WHEN** the user opens the discard action for an incomplete checkout
- **THEN** the confirmation names the destination, the empty parent directories it may remove, and the branch the retry will reuse
- **AND** nothing is removed until the user confirms

#### Scenario: Discard removes the destination and the empty parents

- **WHEN** the user confirms the discard for a destination whose parents became empty
- **THEN** the destination and every empty directory above it are removed, from the deepest upward, stopping before the configured base path

#### Scenario: The configured base is never removed

- **WHEN** removing an empty directory above the destination would target the configured worktree base path
- **THEN** that directory is kept

#### Scenario: No parent cleanup without a configured base

- **WHEN** no worktree base path is configured and the discard removes the destination
- **THEN** no parent directory is removed

#### Scenario: A registered checkout is not discarded

- **WHEN** the destination is a registered worktree
- **THEN** the discard action is not offered for it

#### Scenario: The retry follows the discard

- **WHEN** the discard completes
- **THEN** the same creation is retried without another action from the user
- **AND** its outcome is recorded as a new attempt

### Requirement: Clear an orphan worktree registration

When a worktree creation fails and a registration for its destination remains while the destination directory does not exist, the host SHALL clear that registration by targeting the exact recorded destination. It SHALL NOT remove any other registration and SHALL NOT require user confirmation, because only repository metadata is removed. The host SHALL NOT use a repository-wide prune for this cleanup.

#### Scenario: Only the attempt's registration is cleared

- **WHEN** an orphan registration exists for the attempt's destination
- **THEN** that registration is cleared
- **AND** every other registration in the repository is unchanged

#### Scenario: No repository-wide prune

- **WHEN** the host clears an orphan registration
- **THEN** it does not run a repository-wide prune

#### Scenario: No files are removed

- **WHEN** only an orphan registration remains
- **THEN** clearing it removes no working directory and deletes no branch

### Requirement: Reuse the branch a failed creation left

A retry of a failed creation SHALL reuse the branch the attempt created instead of failing because the branch already exists, when the branch tip equals the source commit the attempt recorded. When the attempt was released because it left no effect, the retry SHALL compare against the source commit it resolves from its recorded source branch, otherwise the configured default branch, otherwise HEAD. The retry SHALL then create the checkout for that branch and the operation status SHALL state that it reuses the branch. When the branch tip differs from the recorded commit, the host SHALL refuse the reuse with a distinct failure naming the branch and the expected commit, and SHALL NOT move, reset, or delete the branch. Reuse SHALL NOT apply to a creation request that supplied an existing branch.

#### Scenario: Reuse requires the recorded tip

- **WHEN** a retry finds the attempt's branch at the recorded source commit
- **THEN** it creates the checkout for that branch and succeeds

#### Scenario: A released attempt still reuses its branch

- **WHEN** a failed creation was released because its destination disappeared, and the branch it created still points at the source the retry resolves
- **THEN** the retry reuses that branch instead of failing because it exists
- **AND** the checkout is created for that branch

#### Scenario: Reuse is visible

- **WHEN** a retry reuses a branch left by the failed attempt
- **THEN** the operation status states that the branch is reused

#### Scenario: A moved branch is refused

- **WHEN** the branch tip no longer equals the recorded source commit
- **THEN** the retry fails with a distinct error naming the branch and the expected commit
- **AND** the branch is not moved, reset, or deleted

#### Scenario: Existing-branch creation is unaffected

- **WHEN** the failed creation supplied an existing branch
- **THEN** retry resolves that branch by its recorded name and the reuse rule does not apply

### Requirement: Creation deadline and explicit cancellation

A Git command that creates or removes a checkout, or that reads the working tree of a checkout, SHALL run under a deadline class separate from the short read deadline. Such a command SHALL NOT be terminated by the short read deadline. While such a command runs, the user SHALL be able to cancel the operation. Cancelling SHALL abort only that command, SHALL record the operation as failed with OPERATION_CANCELLED, and SHALL make the same recovery actions available as any other failure of that operation. Cancelling SHALL NOT delete a branch, reset a registration, or report the operation as completed.

#### Scenario: A long checkout is not killed by the read deadline

- **WHEN** creating a checkout takes longer than the short read deadline
- **THEN** the command continues until it completes or reaches its own deadline

#### Scenario: Cancel aborts only the running command

- **WHEN** the user cancels a running checkout
- **THEN** that command is aborted and no other operation is interrupted

#### Scenario: Cancel records a recovery state

- **WHEN** a cancelled command settles
- **THEN** the operation is recorded as failed with OPERATION_CANCELLED
- **AND** the recovery actions of that operation remain available

#### Scenario: Cancel does not undo Git's work

- **WHEN** a cancel leaves a partial checkout behind
- **THEN** no branch is deleted and no registration is reset
- **AND** the operation is not reported as completed

#### Scenario: Short reads keep the short deadline

- **WHEN** the host runs a Git read that does not touch a checkout's working tree
- **THEN** the short read deadline still applies
