# Design

## Context

The planning branch uses baseline `37fe11e`, which contains the existing stage-and-route design, candidate review, and layout guidance. Explore verified that the Architect persona and design skill at that revision match the installed copy. The finding is a gap in instruction wording and sequencing, not a measured model failure. The existing Decision Request accepts ordinary chat replies and does not create approval records. Batch preview composes exact bytes without storing a workflow; batch apply requires approval of the reviewed candidate and checks its digest and base revision.

## Goals / Non-Goals

**Goals:** Make the authoring order unambiguous in the shipped instructions, keep workflow policy independent of example cards, and preserve existing candidate, authorization, and publishing safeguards.

**Non-Goals:** No new workflow or board edits, UI changes, execution or permission changes, additional tools, persisted approval state, or guarantees about model compliance. The owner explicitly chose Propose without UX Designer, and the change has no visual scope.

## Decisions

1. **Keep standing rules in the persona and procedure in the skill.** Replace overlapping prose in the Architect block of `cordis.patch.yml` with concise standing rules, including the mandatory first alignment round, explicit **NEVER** for example bias, and design approval before drafting. Put the procedure, including the clear-request single-page case, the read-only exception, question ordering and the card substitution check, in the design skill. Let references own mechanical contracts. Replace contradictory interview or approval timing in the batch and operations references rather than adding a second checklist. Appending another policy block would increase duplication and push the instruction surfaces toward the pruning threshold.
2. **Use two distinct authoring phases.** In discovery, read authorized evidence and the exact existing workflow where relevant, state the purpose and findings, and open the initial Decision Request. Do not begin with a solution. After the person responds, recommend a grounded direction and settle unresolved material graph changes before the final plan. Show additions, removals and changed behavior, including effective defaults; for a narrow edit, review the complete relevant graph but summarize unaffected parts. For a new or broad design, show the full map. Ask for explicit approval of the resulting design in plain language. No draft, dry run that composes YAML, or unsaved candidate is part of that approval request.
3. **Reuse technical review after design approval.** Once approved, compose only the agreed design, compare its exact candidate and diff against the plan, inspect effective defaults, validation, card impacts and geometry when applicable, then obtain candidate approval before saving when the standing workflow-authoring contract requires it. If the candidate reveals a material design change, remove the divergence or return to alignment and secure approval of the revised design before proceeding with the changed candidate. A stale preview must follow the existing preview-renewal and approval rules. Do not request a second approval on other edits. Preview-before-design was rejected because it would allow the premature drafting the owner wants to prevent; skipping candidate review would discard a current safeguard.
4. **Separate a case's evidence from policy.** Diagnose the process contract rather than copying the case. At design review, mentally substitute a different card with the same workflow role; rewrite or remove rules that no longer make sense or that depend on the example's subject matter. If the underlying gap cannot be established, ask through Decision Request instead of adding a one-off exception. Do not ship examples derived from the triggering cards.

## Risks / Trade-offs

- An opening form can feel redundant for a clear request. Keep it to one interpretation check without re-asking known facts; read-only inquiries are exempt.
- Design approval and candidate approval can be conflated. Give each a distinct purpose and preserve the exact-candidate conditions instead of requiring a generic second approval.
- Text and composition tests can prove what ships and mounts, not whether a real model follows it. Validate the scenario contracts against the shipped text and use the isolated model-free composition lane; do not infer real-model performance or use the owner's profile for acceptance.

## Migration Plan

No data migration. Bump the installed artifact version and use the standard bundle update or reconcile flow. The updated guidance is composed for new agents; existing running compositions and profile overrides are not rewritten. If rollback is needed, restore the previous bundle revision through the normal install flow without changing boards.
