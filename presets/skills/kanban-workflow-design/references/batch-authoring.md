# Batch Authoring

Use `preview_workflow_batch` when one change touches several authored surfaces — an agent, its stage binding, instruction, routes, and layout — and `apply_workflow_batch` to save exactly what you reviewed. A focused tool fits one isolated edit; `edit_board_yaml` fits a span no structured operation covers.

## Ask first when an answer changes the design

After the opening round in the [design skill](../SKILL.md#discover-and-interview), ask a short, adaptive `decision_request` batch only while an unresolved material choice could change the design — the goal, stage ownership, completion criteria, or any route, rework, exit, or implicit/default routing. Do not repeat answers or pad rounds. Discovery is not approval; dismissal or skipping is not an answer. Preserve the stage-and-route graph by default, compare current and proposed effective routes, including order-derived defaults and indirect effects, and settle any material shift before the design is final. Compose no candidate before explicit approval of the complete design; a preview or dry run is candidate review, not discovery.

## Compose one candidate

1. Read the exact document and its revision with `get_board_yaml`, and the stages you will change with `get_stage`.
2. Send the ordered operations. Each operation sees the result of the previous one, so add an agent before binding it and clear a binding before removing its agent. The supported operations are `set_agent`, `remove_agent`, `set_stage_agent`, `set_stage_prompt`, `set_stage_routes`, and `set_layout`; each keeps its counterpart's rules, destination checks, and byte preservation.
3. A failing operation names its index and the preview returns no handle. Fix the batch and preview again; nothing was stored.

The preview persists nothing and returns the exact candidate YAML, its diff from the base, the SHA-256 of the candidate bytes, the base Hub revision, the validation report, and an impact report.

## Compose one coordinated set across boards

When one agreed change spans related boards in the same Hub, pass `boards` instead of `board_id` and `operations`: a bounded list of distinct boards, each with its ordered operations, plus one `expected_revision` for the Hub. The preview composes and reviews every board from that one Hub snapshot and returns a `manifestSha256` that binds the revision, the board identities, and every exact candidate; it returns `boards` with each board's name and digest, and the first board's candidate, diff, report, and impact. Read any other board through the same preview with `board_id`, `part`, `offset`, and `limit`. An invalid, duplicate, missing, or out-of-Hub member names the board and yields no handle, so no member is stored.

Apply the set with `apply_workflow_batch` and `expect_sha256` set to the manifest digest. The whole set becomes visible in one Hub transaction at one revision, or none of it does: a stale revision, a mismatched digest, an invalid candidate, or a failed write saves nothing and releases no instruction update. `verified: true` means every stored digest matches its reviewed one. Single-board batches keep working exactly as before.

## Review before asking for approval

Read the candidate and diff, not only the report: it names changed stages and fields, the diff shows the authored text. Compare the candidate with the agreed design: an added stage appears only by id and an implicit default is not reported; derive each stage's effective destination from candidate and baseline, including a default that follows stage order when no list is authored, and treat a shifted default as a difference even when its YAML is unchanged. `validate_workflow` checks structure only. If unreconciled, do not save; remove or renew approval and quote the reviewed digest.
- `report.problems` are errors that make the candidate inapplicable; `report.warnings` are advisory. An unavailable preset or model the host reports is a warning; a roster that cannot be inspected proves neither availability nor absence.
- `impact.changedStages` names stages the candidate changes; `impact.changedAgents` names agent definitions it adds, changes, or removes.
- `impact.cards` lists cards by identity only, under the engine's routing rules before and after. `route-stale` is a declaration that stops resolving, including when a removed transition list leaves manual moves unrestricted; an already-stale declaration, an exceptional recording, and a scripted entry are not blamed. `admitted-advance` is one whose destination or instruction the candidate affects and whose placement permission still holds; permitted placement is not proof of delivery, since a decision, parameter, admission, or busy check can still refuse it. `placement-blocked` is one the candidate would make the engine refuse at placement; permission is checked again unless the advance carries the stored override or the card already stands there. `affectedCards` uses the same basis, so no card appears in one field and not the other.
- `report.scripts` is the reviewed authorization of each scripted stage, from the same snapshot. `scriptAuthorizationInspected: false` means the host could not inspect it — an installed projection without a scripted runtime included — and a stage it cannot check is listed as unverifiable rather than omitted. Retargeting a named exit can revoke an approval the person gave, so show it before asking.
- A first response stays under the tool-result budget. A reviewed report or impact that cannot fit keeps true counts and omission fields and sets `reportTruncated` or `impactTruncated`; read it fully with `part: report` or `part: impact` from offset 0, following `nextOffset`. `reportCharacters` and `impactCharacters` give each size.
- Read the candidate or diff again through the same preview with `preview_id`, `part`, `offset`, and `limit`; offsets are characters, pages end on a character boundary, and concatenating each page from `nextOffset` reproduces the exact bytes, including one very long line. Never substitute the live board.
- Measure layout on the returned candidate with `layout_metrics` and a synthetic card count per stage, to check the drawing at the board's size.

Then state what you inspected, validated, and exercised; a valid candidate, clean layout, and reported roster prove configuration, not that a stage runs or an agent follows an instruction.

## Distinguish three kinds of rule

- Engine-enforced: routing permission, decision gates, orphaned cards, revision checks, scripted exits. These refuse a write or stop an advance.
- Card configuration: agents, stage instructions, routes, layout, automation mode. These are what an authored change edits.
- Agent instructions: prose that asks an agent to declare a route or report a result. Nothing enforces it; an agent can ignore it, and a stage can advance by default.

Say which kind a claim belongs to; never present prose as enforcement.

## Apply only after the required approvals

After design approval, present the reviewed batch candidate and its impacts. Obtain explicit approval of that exact candidate before applying. A preview handle is not approval.

`apply_workflow_batch` takes only the preview handle and the candidate digest. It stores exactly the previewed bytes in one local change, refuses a stale Hub revision or mismatched digest without saving or rebasing, and returns the stored digest and revision with `verified: true` when they match. `committedRevision` is the revision that write reached; `currentHubRevision` may be later when another write landed after it. Publishing stays a separate manual action.

For a stale preview or a changed candidate, preview again, review the new candidate and its impacts, and obtain fresh explicit candidate approval. If the design changes materially, align and approve it before composing the replacement. Never retry a stale handle.

## Keep the boundary

Never widen a preset's tool allowlist for a missing capability, or reproduce a write through shell, API calls, or storage edits. If the role cannot, say so and offer the step the person can take.
