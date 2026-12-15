## ADDED Requirements

### Requirement: Batched team file moves

`move_team_file` SHALL move up to 100 files, each from an existing path to a destination path, in one call serialized with every other write to the same team files. It SHALL apply the same path and content rules as a creation to every destination and SHALL refuse any path inside the trash. It SHALL validate the whole batch before changing anything: every source exists as a file, every destination is free, no source or destination repeats within the batch, and no destination is a source of another move that has not yet happened in a way that would overwrite it. A destination that already exists SHALL be refused, never replaced. It SHALL apply the moves in the supplied order and, when one fails, SHALL undo the moves already applied in reverse order and report which were undone and which could not be. The result SHALL name each destination. The tool SHALL be declared only where the team file write tools are declared, and its description SHALL say it acts only when the user explicitly requests the change and that the undo is best effort.

#### Scenario: Move a set of files

- **WHEN** an agent moves nine files into a new directory in one call
- **THEN** every file exists at its destination and none at its source
- **AND** the result names each destination

#### Scenario: Refuse before changing anything

- **WHEN** one of the sources does not exist or one destination already exists
- **THEN** the tool reports a typed error naming it
- **AND** no file was moved

#### Scenario: Undo after a failure

- **WHEN** the fourth of six moves fails after the first three were applied
- **THEN** the first three are moved back
- **AND** the result states which moves were undone

#### Scenario: Refuse the trash

- **WHEN** a source or destination is inside the trash
- **THEN** the batch is refused before any change

## MODIFIED Requirements

### Requirement: Team file deletion

`delete_team_file` SHALL require an explicit confirmation and SHALL move each named file into `team-files/.trash/` under its original relative path followed by a timestamp suffix, instead of removing it. It SHALL accept one `path` or up to 100 `paths`, never both. For several paths it SHALL validate every path before changing anything, refuse a repeated path, and move the files in the supplied order under one serialization with the other writes; when one move fails it SHALL report the files already moved and SHALL NOT claim they were restored. The suffix SHALL make the destination unique, so a repeated deletion of the same path never overwrites an earlier entry, and the plugin SHALL refuse the deletion rather than replace an entry when no free destination exists. The result SHALL name the destination each file actually reached. The plugin SHALL create the trash path as needed, SHALL never list, read, create, edit, or delete anything inside the trash through a tool, whatever an alias inside the directory resolves to, and SHALL never purge the trash. It SHALL resolve the trash's true identity, so a `.trash` entry that is a symbolic link is refused as a deletion destination rather than followed, and it SHALL NOT load a file's content to delete it. Deleting a path that does not exist SHALL fail with a typed error. Deleting the last file SHALL leave the `team-files` directory in place.

#### Scenario: Move a deleted file into the trash

- **WHEN** an agent deletes `docs/notes.md` with confirmation
- **THEN** the file is moved to `team-files/.trash/docs/notes.md` with a timestamp suffix
- **AND** the path is no longer reachable by search or read

#### Scenario: Delete the same path twice

- **WHEN** an agent deletes a path that was already deleted and created again, and deletes it again
- **THEN** the second move does not overwrite the first trash entry

#### Scenario: Keep the trash out of reach

- **WHEN** an agent searches, reads, creates, edits, or deletes a path inside `.trash`
- **THEN** the tool rejects the path as reserved

#### Scenario: Require confirmation

- **WHEN** an agent deletes a file without the explicit confirmation argument
- **THEN** the tool reports a typed error and the file remains in place

#### Scenario: Report a missing file

- **WHEN** an agent deletes a path that does not exist
- **THEN** the tool reports a typed not-found error and the trash is unchanged

#### Scenario: Delete many files in one call

- **WHEN** an agent deletes thirty-four paths with confirmation in one call
- **THEN** each file is moved into the trash and the result names every destination

#### Scenario: Refuse a batch with a missing file

- **WHEN** one of several paths does not exist
- **THEN** the tool reports a typed not-found error naming it
- **AND** no file was moved

#### Scenario: Refuse both forms

- **WHEN** the call names both `path` and `paths`
- **THEN** it is refused and nothing is moved
