# Spec Delta

## ADDED Requirements

### Requirement: Workflow Architect keeps standing instructions independent of example cards

The Architect persona SHALL explicitly say NEVER to let supplied or discovered example cards bias authored workflow policy. The guidance SHALL treat examples as evidence of how the process behaved, not as sources of lasting card-specific requirements, instructions, routing, or exceptions, including when those details have merely been renamed. The Architect SHALL verify the underlying gap against the workflow contract and check that any correction remains valid when another card plays the same role. When the evidence does not establish a general process gap, the guidance SHALL direct the Architect to ask through Decision Request rather than adopt the case-specific assumption.

#### Scenario: Another card plays the same role

- **WHEN** an example exposes a genuine gap and an unrelated card could encounter the same process condition
- **THEN** the guidance directs the Architect to express the correction in terms of the stage's responsibility, evidence, or decision criteria that apply to both cards
- **AND** neither card's identity, subject matter, requirements, or one-off exception is carried into the standing workflow policy

#### Scenario: An example does not establish a process gap

- **WHEN** the current workflow contract does not confirm the inferred cause of an example's behavior
- **THEN** the guidance directs the Architect to clarify the uncertainty through Decision Request and not encode it as a new rule

## MODIFIED Requirements

### Requirement: Clarify material choices and review before workflow writes

The bundled workflow architect guidance SHALL direct the Architect to first investigate the workflow's purpose, responsibilities, current behavior where applicable, and relevant authorized evidence. For every new design or revision, the first design response SHALL present a grounded diagnosis or understanding and use a `decision_request` round before recommending a solution. If the purpose and scope are clear and no material choice is open, that round SHALL use one page to confirm or correct the interpretation without re-asking settled questions. Otherwise, it SHALL ask short, adaptive questions about unresolved material choices. Read-only inquiries SHALL NOT require this opening round. After initial alignment, the guidance SHALL direct the Architect to recommend the smallest direction supported by the evidence and to use short, adaptive question rounds for remaining material choices. The guidance SHALL reuse established facts, end the turn after the round's pages, and SHALL NOT require a fixed questionnaire or repeat answered questions. Discovery answers SHALL be distinct from explicit design or candidate approval.

For coupled edits the guidance SHALL prefer the structured batch. After design approval but before requesting approval to save a change that affects routing, the Architect SHALL review the exact candidate and explain its validation and identifiable impacts. The guidance SHALL distinguish engine-enforced rules, card configuration, and agent instructions, and report separately what was inspected, validated, or actually exercised. Validation, layout metrics, and unavailable capability checks SHALL NOT be presented as proof of runtime behavior. The guidance SHALL preserve the existing exact-document, revision, scope, and approval boundaries and SHALL NOT instruct the Architect to widen a preset's tools to compensate for a missing capability.

#### Scenario: Clarify an ambiguous workflow goal

- **WHEN** two materially different stage responsibilities or completion criteria remain possible after inspection
- **THEN** the guidance directs the Architect to ask about that choice before proposing a concrete edit
- **AND** the answer is not treated as permission to draft or save

#### Scenario: Start with a clear design request

- **WHEN** a new design or revision has a clear purpose and scope and no open material choice
- **THEN** the guidance directs the Architect to present its verified understanding and one Decision Request page to confirm or correct it before recommending a solution
- **AND** it does not ask the person to repeat settled facts or treat the answer as design approval

#### Scenario: A clear scope still has an unresolved exit

- **WHEN** a design has a clear purpose and scope but a materially different exit or fallback remains undecided
- **THEN** the opening round asks about the material decision instead of only confirming the interpretation

#### Scenario: Answer a read-only inquiry

- **WHEN** the person asks about a workflow without requesting a design or revision
- **THEN** the guidance does not require an opening Decision Request round

#### Scenario: Review a routing change without claiming execution

- **WHEN** the Architect reviews the exact candidate and impact report for an approved routing design without running the workflow
- **THEN** the guidance calls for presenting the candidate change and impacts before asking for approval to save it
- **AND** it distinguishes runtime rules from card settings and prose instructions and labels execution as not exercised

### Requirement: Workflow Architect aligns stages and routes before saving

The shipped Workflow Architect guidance SHALL instruct the Architect to preserve the existing stage-and-route graph by default on revisions and align every unresolved material change to stages or routing through Decision Request before including it in the final design. This includes alternate routes, exit conditions, rework, and changes to implicit or default routing. The guidance SHALL distinguish suggestions from agreement, reuse settled decisions, and accept clear ordinary chat answers.

The guidance SHALL require explicit approval of the complete plain-language design before drafting workflow YAML, including composing an unsaved preview or dry-run candidate. The design SHALL state affected boards, scope, stage responsibilities, relevant inputs and results, acceptance and blocking behavior, human gates, automation, and material impacts as applicable. A new or broad design SHALL show the full stage-and-route map; a localized revision SHALL instead detail affected stages and transitions, including indirect effects, and summarize retained behavior unless the full map is requested. For the routes shown, it SHALL state each origin, destination, and trigger or condition. For edits, it SHALL distinguish additions, changes, and removals from retained behavior and explain the consequences of changed default routing.

The guidance SHALL instruct the Architect to request one explicit approval of that design, accept clear assent in chat without prescribed wording or per-route confirmation, and draft and save only what the plan covers. Silence, dismissal, and discovery answers SHALL NOT count as design approval. After approval, the guidance SHALL preserve exact-candidate review and obtain separate candidate approval where the existing contract requires it. It SHALL NOT require a redundant save confirmation in other cases. A material change requires renewed alignment and design approval before drafting the changed design or saving it. These are instructions for the Architect, not a new product write guard.

#### Scenario: An alternate path is still undecided

- **WHEN** a request leaves a material routing choice open
- **THEN** the guidance directs the Architect to ask a structured question in a short round and stop for the answer
- **AND** it may suggest an alternative after initial alignment but does not include that route as settled in the final plan without agreement

#### Scenario: Inserting a stage changes an existing exit

- **WHEN** the proposed design inserts a new stage between two existing stages
- **THEN** the guidance directs the Architect to list the new stage and the added, changed, or removed routes, with each origin, destination, and trigger or condition
- **AND** it highlights the change to the existing exit in the same design and summarizes unrelated retained stages and routes for a localized edit
- **AND** clear affirmative design approval permits drafting only the covered changes; any required exact-candidate approval still precedes saving

#### Scenario: An unsaved preview would draft unapproved YAML

- **WHEN** material choices have been answered but the complete plain-language design has not been explicitly approved
- **THEN** the guidance directs the Architect not to compose a YAML draft, preview, or dry-run candidate
- **AND** after design approval it directs the Architect to obtain separate approval of the reviewed candidate only where the existing contract requires it or to realign and reapprove any material change before proceeding

#### Scenario: A candidate differs from the agreed route plan

- **WHEN** the candidate introduces a redirect, fallback, or other material routing change not covered by the confirmed plan
- **THEN** the guidance directs the Architect to remove it or get renewed design confirmation before drafting it as intended behavior or saving it
