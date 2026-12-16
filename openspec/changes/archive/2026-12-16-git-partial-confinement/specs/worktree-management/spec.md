# Spec Delta

## MODIFIED Requirements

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
