# Tasks

## 1. Architect guidance

- [x] 1.1 Revise the Architect persona and design skill to separate structured discovery from confirmation of the concrete stage-and-route plan. Verify the guidance covers open routing decisions, retained versus added/changed/removed routes, triggers, default routing, clear assent in chat, and rejection or realignment of candidate changes outside the plan. Preserve the existing role and tool permissions.
- [x] 1.2 Add proactive layout review to the skill and clarify the existing tool constraints in its operations reference. Verify the guidance covers whole-diagram review for creation, the boardless fallback, use of unsaved metrics when available, preservation of existing authored layout and no layout writes on instruction-only edits, and previews only on request.

## 2. Documentation and verification

- [x] 2.1 Update the Workflow Architect section of the user preset guide and bump the installed artifact version in package.json. Verify the documentation gate and preset/resource size and link checks pass.
- [x] 2.2 Extend deterministic verification using the existing preset and tool test lanes. Cover discovery/confirmation guidance, a new workflow with a rework branch, insertion that changes an existing exit without changing unrelated authored content, and an instruction-only edit. Exercise candidate validation, layout metrics and scoped writes as applicable; distinguish instruction coverage and fixture behavior from live model behavior. Keep verification artifacts out of Git and do not use the owner's profile or a real model.
- [x] 2.3 Run pnpm run check, the affected isolated preset composition check, and strict OpenSpec validation for this change; report any unavailable lane or unverified behavior explicitly.
