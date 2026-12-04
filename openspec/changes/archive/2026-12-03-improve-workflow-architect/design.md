# Design

## Context

The Architect persona already calls for interviews and scoped approval, but the skill does not tie the approved stage-and-route inventory to the candidate being saved. Layout review is conditional in the guidance. See proposal.md for the intended outcome.

## Goals / Non-Goals

**Goals:** Make the approved plan a usable boundary for candidate review; define an in-scope review path for both new and existing boards.

**Non-Goals:** No new tools, schema changes, write enforcement, UI, migrations of board data, or edits to other role presets. No UX design reference, states, or breakpoints apply.

## Decisions

1. Keep the stable rules in the Architect persona and the working procedure in the shipped design skill. Put details about existing tool behavior in its technical reference. Replace weaker wording rather than add competing versions of the same rule. Do not prescribe a minimum interview depth when the material decisions are already settled.
2. Compare the candidate to a compact stage-and-route inventory agreed in conversation. Include the documented routing mode, named exits, decision options, and any changed default destination where they matter; an omitted route list must not accidentally stand in for no outgoing route. Use the existing validation, dry-run, diff, and revision/digest controls where available. Check the actual candidate, not just the prose plan, before any write. If a reconciliation changes the impact, remove the extra change or renew confirmation. A product-level approval token would be stronger but is not in scope.
3. Review layout separately from route semantics. For new workflows, establish a clear main path, keep rework and branches visually distinct, and review spacing and labels on the unsaved candidate. For edits, compare the proposed drawing with the current one and limit authored layout changes to new stages and their connections unless the plan expressly covers more. Check visible effects of automatic placement or rerouting even when authored coordinates are unchanged. Avoid incidental movement where the allowed scope permits; if it would take changes to existing stages or connections to resolve material displacement or clutter, disclose that and align before broadening the edit. Do not change route semantics to improve geometry.
4. Use `layout_metrics` for existing boards to inspect the unsaved candidate without attaching a preview. Both geometry tools require a real board ID, while `validate_workflow` accepts a boardless candidate and checks structure, not geometry. If no appropriate board context is available, review the candidate's stage coordinates, spacing, and branch paths without claiming measured results. Never create a temporary or incomplete board to obtain a review. Generate a user-facing preview only on request, and state what is unavailable when it cannot be produced safely.

## Risks / Trade-offs

- Instruction-only changes do not enforce user intent in the write layer. Verify that the shipped instructions, tool composition, and scoped-write scenarios support the agreed behavior; do not present deterministic fixtures as evidence of live-model adherence.
- Optimizing for a geometry score alone can hide a confusing main path. Prioritize readable structure and avoidable overlaps or covered labels over minimizing crossings at all costs.
- Automatic layout can respond to a changed graph. Keep existing authored values and call out material rendered differences rather than silently pinning or moving existing stages.

## Migration Plan

Ship the revised preset with the installed artifact's version bump. Normal bundle update or reconciliation makes the guidance available to new Architect agents; running compositions and profile overrides are unaffected by the repository edit. No board data migration is needed. Roll back by reverting the shipped guidance and reinstalling a known-good committish.
