# Tasks

## 1. Revise shipped Architect instructions

- [x] 1.1 Revise the Architect persona and design skill to require investigation and an initial Decision Request before recommending a direction, an interpretation-only page for clear briefs, and no mandatory opening form for read-only inquiries. Verify the opening order and that later rounds ask only about unresolved material choices.
- [x] 1.2 Add the explicit NEVER rule to the Architect persona and the workflow-contract and card-substitution checks to the skill. Verify with two unrelated example cards in the same process role: the workflow correction remains generic and imports neither card's details; an unverified process gap goes back to Decision Request.
- [x] 1.3 Update the skill, batch-authoring reference, and any conflicting operations guidance to preserve the graph by default, align material route changes in advance, show a scoped or full design as appropriate, and require explicit design approval before authoring any candidate. Verify an unaligned fallback or effective-default change is not included in the final design, and an unapproved design cannot proceed to drafting under the instructions, even for an unsaved preview.
- [x] 1.4 Keep exact-candidate review after design approval and preserve validation, impact, geometry, digest, stale-candidate, scope, and publishing rules. Verify the shipped guidance requires additional approval only under existing candidate contracts or renewed approval for a material design change; an in-scope simple edit does not require a routine second confirmation.

## 2. Align distribution and regression checks

- [x] 2.1 Update the user-facing Architect preset documentation and bump the package version for the changed installed artifact. Verify the documentation gate and confirm the diff does not change board data, runtime behavior, declared tools, or another preset.
- [x] 2.2 Update the focused preset guidance assertions and any conflicting composition assertions. Cover the approved scenarios against the shipped texts; retain unaffected safeguards and size limits (persona below 4,000 characters, skills and references below 7,000). Run `pnpm exec vitest run tests/host/workflow-architect-preset.test.ts`.
- [x] 2.3 Run `pnpm run check`, strict OpenSpec validation, and the isolated `workflow-architect` composition scenario documented in `tests/e2e-dsh/README.md`. Verify the preset and skill mount and the existing Decision Request tool contract still works. Keep acceptance evidence out of version control and distinguish text/composition results from model behavior; use neither real-model calls nor the owner's profile.
