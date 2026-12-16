# hub-team-skills Specification

## Purpose
Let teams maintain one shared copy of reusable skills outside their project repositories and use them through the ordinary DSH skill experience in the correct Hub.

## Requirements

### Requirement: Discover skills from the Hub's Team Files

Kanban SHALL automatically offer a valid DSH-compatible UTF-8 skill definition stored at `team-files/skills/<name>/SKILL.md` in the Hub's existing Git, local folder, or Google Drive Local binding. The declared skill name SHALL match the directory name. Discovery SHALL NOT require a separate publish action or copy files to projects or global skill directories. Ordinary Team Files outside the reserved layout, invalid definitions, and entries that escape the eligible skill directory or resolve into the trash SHALL NOT become skills. A Hub without a supported, readable binding SHALL contribute no skills and SHALL NOT prevent use of other DSH skills.

#### Scenario: Make one skill available across projects

- **WHEN** a team adds a valid skill at the reserved path in any supported binding and the file is available locally
- **THEN** eligible conversations in different projects of the Hub can discover and load the same skill through DSH without another publication step

#### Scenario: Ignore invalid and unrelated files

- **WHEN** the binding contains a loose document, a malformed definition, an escaping link, and a valid skill
- **THEN** only the valid skill is offered and ordinary Team Files remain available through their existing tools

#### Scenario: Leave an unsupported or unbound Hub unchanged

- **WHEN** the Hub is unbound or bound to Google Drive Cloud
- **THEN** its conversations keep their normal DSH skills with no Team Files skill and no fallback to another Hub

### Requirement: Limit native discovery and invocation to the conversation's Hub

A card conversation and its agents SHALL use the card's Hub regardless of their working directory. An ordinary chat SHALL receive Team Files skills only when its DSH workspace is linked to registered projects of exactly one Hub. No Hub skill SHALL be offered or newly loaded if the binding is unlinked, ambiguous, or cannot be verified. Listing, native user invocation, and model invocation SHALL apply the same scope and the existing DSH invocation policies. A Team Files skill SHALL NOT replace a same-named skill that DSH would otherwise resolve in that conversation.

#### Scenario: Disambiguate by card ownership

- **WHEN** two Hubs use the same project workspace and each has a different Team Files skill with the same name
- **THEN** the card and its agents can list and invoke only their Hub's version
- **AND** an ordinary chat in that shared workspace receives neither version

#### Scenario: Use the linked workspace in an ordinary chat

- **WHEN** an ordinary chat's workspace is linked to one Hub and a second chat has no project workspace link
- **THEN** only the linked chat can discover or newly invoke the Hub's skill

#### Scenario: Preserve the existing DSH winner

- **WHEN** a native DSH skill and a Team Files skill share a name in a conversation
- **THEN** the catalog and both invocation paths resolve the same native skill that would win without Team Files

### Requirement: Maintain skills and text resources with existing permissions

Agents with the existing Team Files permissions SHALL be able to create and edit the skill definition and its UTF-8 support files through existing Team Files tools when explicitly requested by the user. Skill-relative text resources SHALL remain inside the eligible skill directory and SHALL be available to agents through existing authorized tools. A text helper script SHALL be usable through a normal execution tool when needed and permitted by the session's tool policy and sandbox. Discovery, synchronization, and skill loading SHALL NOT execute scripts, widen tool availability, grant sandbox access, or supply an execution fallback on denial.

#### Scenario: Author a skill and its helper on request

- **WHEN** the user asks an authorized agent to create or edit a Hub skill and its text helper using existing Team Files tools
- **THEN** the files are stored under that Hub's reserved layout according to the existing Team Files rules and become usable without an extra publish step

#### Scenario: Run a helper only through ordinary tools

- **WHEN** the agent loads a Hub skill that references a text script
- **THEN** loading causes no execution
- **AND** an explicit tool invocation can run a harmless helper under a permitted session policy, while a policy denial is respected and has no privileged fallback

### Requirement: Refresh open conversations without rewriting history

After a skill creation, edit, or removal reaches the local binding, the next interaction in an already-open eligible conversation SHALL use the current skill catalog and load current instructions and resources on a new invocation. If the file is removed or the conversation loses eligibility, no later invocation SHALL load the old skill from a stale catalog. Changes in the visible model catalog SHALL be represented by native append-only updates; when the visible catalog is unchanged the integration SHALL NOT add another catalog message or rewrite prior conversation history or system instructions. This does not retract instructions that were already loaded into the history or change the synchronization schedule of any binding.

#### Scenario: Update an open conversation without restarting

- **WHEN** an eligible conversation remains open across a creation, a description edit, a body-only edit, and a removal that are each available locally before the next interaction
- **THEN** the current catalog and lookup reflect each change, including the new body when invoked after the body-only edit
- **AND** a later attempt to invoke the removed skill does not load it
- **AND** the body-only edit does not produce a redundant catalog message when visible entries are unchanged

#### Scenario: Stop offering skills from a lost binding

- **WHEN** a Hub disconnects or an ordinary chat's workspace becomes ambiguous after a skill was listed
- **THEN** the next interaction and new invocation no longer use that Hub's skill
- **AND** earlier messages remain unchanged and ordinary DSH skills remain available

### Requirement: Releasing a conversation leaves no Hub-skill state behind
When a conversation's agent is disposed, the Hub-skill service SHALL drop every record it keeps for that agent, regardless of whether the mount was already torn down by its own scope before the release arrived, and SHALL NOT keep the agent reachable. A mount that is released twice, or released before it finished mounting, SHALL leave the service empty and SHALL NOT report an error.

#### Scenario: Release before mount cleanup
- **WHEN** an agent is released and then its scope is disposed
- **THEN** the service holds no record for that agent

#### Scenario: Mount cleanup before release
- **WHEN** an agent's scope is disposed and then the agent is released
- **THEN** the service holds no record for that agent and the agent is not retained by the service

#### Scenario: Repeated release
- **WHEN** the same agent is released twice
- **THEN** the second release is a no-op without an error
