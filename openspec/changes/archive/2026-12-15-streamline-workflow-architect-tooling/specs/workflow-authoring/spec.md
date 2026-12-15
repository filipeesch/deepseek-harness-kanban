## ADDED Requirements

### Requirement: Batch operations may come from a file

`preview_workflow_batch` SHALL accept, as an alternative to inline `operations` for a single-board request, `operations_file`: an absolute path to a UTF-8 JSON file holding the same ordered list of operations. The call SHALL refuse a request that names both, neither, or a relative path; a file larger than 1 MiB; a file that is not valid JSON or not a list; and a list longer than the batch limit. It SHALL read the file without blocking the Host main thread. Every refusal SHALL name the cause, SHALL issue no apply handle, and SHALL persist nothing. A refusal about an operation SHALL name its index exactly as for inline operations. A coordinated request naming several boards SHALL continue to take its operations inline only.

The candidate, its diff, its report, and its SHA-256 SHALL be identical to those of the inline request with the same operations. The preview SHALL NOT record the path or file content anywhere except in what the same inline request would produce.

#### Scenario: Same candidate from a file

- **WHEN** the same ordered operations are previewed once inline and once through a file
- **THEN** both previews return the same candidate YAML and the same SHA-256

#### Scenario: Refuse unusable sources

- **WHEN** the request names both `operations` and `operations_file`, a relative path, a missing file, a file over 1 MiB, invalid JSON, or more than the batch limit of operations
- **THEN** the preview is refused with a message naming the cause
- **AND** no apply handle is issued and nothing is saved

#### Scenario: Keep the coordinated form inline

- **WHEN** a coordinated request for several boards supplies a file
- **THEN** it is refused and names the inline form

### Requirement: Multiline text is written as a literal block when it round-trips exactly

When a structured write sets a multiline text field of a stage or of the workflow, the plugin SHALL author it as a literal block scalar whenever the block parses back to exactly the supplied value. A line that starts or ends with spaces SHALL NOT by itself force a quoted form; when the first nonblank line starts with a space the block SHALL carry an explicit indentation indicator. A value SHALL be quoted instead when any line contains a tab or another control character, when a line consists only of spaces, or when the value ends with two or more line breaks. A single-line value SHALL be written as before. The parsed value of every field written SHALL equal the supplied value in all cases, and every authored character outside the written field SHALL be unchanged.

#### Scenario: Keep an indented list as a block

- **WHEN** an agent sets an instruction containing a nested list whose lines start with spaces
- **THEN** the instruction is authored as a literal block
- **AND** reading the board returns the exact instruction supplied

#### Scenario: Start with an indented line

- **WHEN** the first nonblank line of the supplied value starts with spaces
- **THEN** the block carries an indentation indicator and the parsed value equals the supplied value

#### Scenario: Quote what a block cannot hold

- **WHEN** the value has a tab, a whitespace-only line, or two trailing line breaks
- **THEN** it is authored quoted and the parsed value equals the supplied value

#### Scenario: Leave unrelated text alone

- **WHEN** one stage's instruction is written
- **THEN** every other stage, comment, key order, and line ending is unchanged
