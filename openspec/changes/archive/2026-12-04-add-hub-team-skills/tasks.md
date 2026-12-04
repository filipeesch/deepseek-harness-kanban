# Tasks

## 1. Resolve Hub scope and read skill definitions

- [x] 1.1 Resolve direct card ownership, verified delegated lineage, and unambiguous ordinary-chat workspace membership through the host adapters. Add host tests for two Hubs sharing a workspace, multiple projects in the same Hub, unlinked chats, and unverifiable session scope.
- [x] 1.2 Implement bounded discovery and raw UTF-8 loads through the existing Team Files binding boundary. Test Git, local folder, Google Drive Local, unbound and unsupported storage, invalid frontmatter, and paths redirected outside the skill directory or into trash. Verify discovery never fetches or creates files.

## 2. Integrate with DSH skill lookup

- [x] 2.1 Mount and dispose the provider through the supported native lifecycle. Test list, model lookup, and native user invocation against the pinned registry with existing project, user, global, and scoped skills, including preset invocation restrictions and an inherited provider with a different Hub. Confirm native winners are unchanged. If the public scope APIs cannot make inherited lookups safe, stop and report the host dependency instead of using a directory-based fallback.
- [x] 2.2 Refresh local observations and invalidate only when needed. Test a new skill, a description change, a body-only change, removal, disconnect or rebind, and scope changes in a live conversation. Include Git refresh through the existing sync cadence and direct folder edits; verify no extra fetch, repeated unchanged catalog, history rewrite, or stale load.
- [x] 2.3 Return native resource hints and support authorized Team Files authoring without changing preset tool allowlists or sandbox grants. Verify existing create and edit tools maintain a definition and its text asset, normal tools can use the permitted resource, and neither a missing resource nor a policy denial triggers an execution fallback.

## 3. Verify and document

- [x] 3.1 Add an isolated replay test using the real DSH composition. Exercise an eligible card, an eligible ordinary chat, and an ambiguous or unrelated chat, including fresh native selector results, normal invocation, and open-chat refresh. Have an allowed session run a harmless text helper through an existing tool, and verify no execution on load or when execution is denied. Capture browser evidence of the existing skill surfaces under the ignored verification directory.
- [x] 3.2 Extend the Team Files guide with the folder layout, Hub eligibility, name precedence, trust boundary, refresh behavior, authoring, and execution limits. Run the documentation gate with `pnpm run check` and the affected host and real-composition tests. Apply the repository's version bump rule for the changed installed artifact, verify package checks, and revalidate the OpenSpec change.