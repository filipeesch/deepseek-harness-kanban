# Task Lifecycle Spec Delta

## MODIFIED Requirements

### Requirement: Successful task deletion archives conversations and keeps its branch
A successfully completed task deletion SHALL remove the task card, its shared notes, and its stored attachment bytes and archive every retained top-level native DSH conversation associated with the task, including a fork the task adopted, without erasing their histories. A connected DSH sidebar SHALL reflect the native archive state without requiring a manual reload: those conversations leave the active list and are available through the existing archive with their retained histories. Unrelated conversations SHALL keep their existing archive state. Native subagent descendants of those conversations SHALL belong to the task's conversation lineage for ownership decisions but SHALL NOT be moved or archived individually; archiving a parent conversation SHALL gate descendant execution according to native behavior.

Before removing an associated worktree, the plugin SHALL return every retained task conversation to the base project path through the all-idle directory coordinator when that base project directory is resolvable. Deletion of a task without an associated worktree SHALL NOT require resolving the base project directory. When the base project directory or the Git root cannot be resolved, deletion SHALL NOT fail for that reason: it SHALL archive the task's conversations without a directory return and SHALL treat an associated checkout it cannot inspect as retained. A retained checkout SHALL keep its directory on disk, SHALL NOT be reported as removed, and SHALL be reported with its recorded path. If the directory return fails for any other reason, the plugin SHALL retain the worktree and recovery information rather than report deletion success.

Deleting the task's attachment bytes SHALL NOT remove a stored copy that a conversation message already carries, and SHALL NOT delete bytes belonging to another task. A stored object that cannot be deleted SHALL be reported rather than silently left behind, and SHALL NOT prevent the remaining deletion from completing.

Successful deletion SHALL remove an eligible associated worktree, including an externally attached checkout, preserve the task's associated Git branch, and SHALL NOT delete native conversation log files directly.

#### Scenario: Permanently delete an idle task with a clean unshared worktree
- **WHEN** the task's conversations are idle, its worktree is not in use by another task or a foreign native session, its worktree is clean, and the user confirms permanent deletion
- **THEN** successful deletion removes the card, notes, attachment bytes, and worktree, archives the associated native conversations while retaining their histories, and leaves its Git branch intact

#### Scenario: Permanently delete an idle task without a worktree
- **WHEN** an idle task has no associated worktree and the user confirms its permanent deletion
- **THEN** successful deletion removes the card, notes, and attachment bytes and archives the associated conversations with their histories retained, without removing the base project directory

#### Scenario: Delete a task with an adopted fork
- **WHEN** an idle task has a fork it adopted and the user confirms permanent deletion
- **THEN** the deletion confirmation counts that fork with the task's conversations
- **AND** successful deletion archives the fork with the task's other conversations while retaining its history

#### Scenario: Delete a task whose subagent child uses the worktree
- **WHEN** an idle task's conversation has a direct or nested native subagent descendant whose effective directory is inside the task's worktree
- **THEN** the subagent descendant does not block deletion
- **AND** the parent conversation is archived while the descendant is not moved or archived individually
- **AND** native behavior remains responsible for gating or recovering the descendant after the worktree is removed

#### Scenario: Delete a task with an externally attached worktree
- **WHEN** an idle task has a clean, unshared externally attached worktree and the user confirms permanent deletion
- **THEN** deletion removes that checkout, keeps the associated branch, and retains the native conversation histories

#### Scenario: Delete a task whose worktree directory is already absent
- **WHEN** the recorded worktree directory no longer exists and the user confirms permanent deletion
- **THEN** the sharing preflight does not fail because the directory is absent
- **AND** deletion completes the remaining task cleanup without substituting the base project or Git root

#### Scenario: Delete a task without a worktree when the project directory is unavailable
- **WHEN** an idle task has no associated worktree and its configured project directory no longer resolves
- **THEN** deletion removes the card, notes, and attachment bytes and archives the associated conversations
- **AND** deletion does not fail because the project directory cannot be resolved
- **AND** the base project directory is not created, substituted, or removed

#### Scenario: Delete a task when the Git context cannot be resolved
- **WHEN** an idle task has an associated worktree and the project path or Git root no longer resolves
- **THEN** deletion archives the task's conversations, removes the card, notes, and attachment bytes, and completes
- **AND** the checkout directory is left on disk and is not reported as removed
- **AND** the retained checkout path is reported

#### Scenario: Resume an archived conversation after task deletion
- **WHEN** task deletion has removed its worktree and a user later unarchives one of its retained native conversations whose base project path is /repos/platform/services/api
- **THEN** the conversation retains its history and uses /repos/platform/services/api rather than the deleted worktree or /repos/platform

#### Scenario: Retain the worktree when returning a conversation fails
- **WHEN** a retained task conversation cannot be returned to its resolvable base project path during task deletion
- **THEN** the worktree is not removed, recovery information remains available, and the plugin does not report successful deletion

#### Scenario: Delete a task with attachments
- **WHEN** a task carrying attachments is deleted
- **THEN** its stored attachment bytes are deleted from disk
- **AND** the deletion does not remove a stored copy already delivered in a conversation message

#### Scenario: Another task keeps its files
- **WHEN** one task carrying attachments is deleted
- **THEN** the attachment bytes of every other task remain readable

#### Scenario: Report a failed attachment byte deletion
- **WHEN** a task's stored attachment object cannot be deleted
- **THEN** the deletion reports that failure
- **AND** the remaining deletion still completes

#### Scenario: Native lists reflect a successful deletion
- **WHEN** a task with retained top-level conversations completes deletion while its conversations and an unrelated conversation are listed in a connected DSH sidebar
- **THEN** the task's conversations leave the active list and can be found through the existing archive without a manual reload
- **AND** their prior history remains readable through DSH
- **AND** the unrelated conversation remains active
