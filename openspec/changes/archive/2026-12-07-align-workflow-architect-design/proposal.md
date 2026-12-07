# Proposal

## Why

The Workflow Architect guidance can skip initial alignment and draft a workflow candidate before the person approves the design. It also lacks an explicit prohibition against turning a card's example-specific details into standing workflow policy.

## What Changes

- Start every new workflow design or revision with investigation and a structured Decision Request before recommending a solution. Confirm the interpretation in a single page when the brief is clear; do not require a form for read-only inquiries.
- Recommend a grounded direction after initial alignment. Preserve the existing graph by default, and explicitly settle material stage or routing changes before presenting the final design.
- Treat supplied or discovered example cards as evidence of process behavior, never as templates for durable workflow instructions, routes, or exceptions.
- Obtain explicit approval of the complete design in plain language before drafting any workflow YAML, including an unsaved preview. Retain the existing exact-candidate review and approval requirements and renew alignment for material discoveries, without adding routine confirmations.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflow-authoring`: Updates the shipped Architect guidance for initial alignment, evidence and example neutrality, the stage-and-route plan, and approval before authorship.

## Impact

The change affects the shipped Architect persona, its workflow design skill and references, preset documentation and contract tests, and the package version. It adds no UI, tool, permission, schema, runtime enforcement, or change to any saved workflow. The owner explicitly chose Propose without UX Designer; there is no visual design or sign-off to carry forward.
