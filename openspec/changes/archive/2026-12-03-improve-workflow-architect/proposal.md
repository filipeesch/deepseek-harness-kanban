# Proposal

## Why

People creating or editing workflows with the Workflow Architect have to catch transitions they did not agree to and ask for a second pass to make the diagram readable. The Architect should surface decisions before saving and take responsibility for the layout within the agreed scope.

## What Changes

- Use structured discovery for unresolved material workflow choices, especially alternate paths, rework, and routing conditions. Discuss worthwhile alternatives without treating them as agreed.
- Before saving, list the stages and their transitions with each origin, destination, and trigger or condition. Mark additions, changes, and removals, including changes to an existing stage needed to connect a new one. Ask for one natural confirmation of the concrete plan, accept clear assent in chat, and save only what it covers.
- Review diagrams proactively before saving. Organize the entire diagram for a new workflow; for an edit, proactively arrange only new stages and their connections without altering unapproved existing content or layout. Show a diagram preview only on request.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflow-authoring`: Define the shipped Architect guidance for workflow discovery, route alignment and confirmation, and proactive in-scope diagram review.

## Impact

The shipped Architect persona, workflow design skill and references, owner-facing preset documentation, and their deterministic verification are affected. No change to tool contracts, permissions, workflow execution, the interface, or existing saved boards. No approved UX design reference is required.
