# Proposal

## Why

Card deletion spends most of its time checking whether other tasks and native sessions share the checkout, including exact reads of cold sessions with missing directories. The owner accepts stale references in other tasks and conversations and wants deletion to remove only worktrees created by Kanban.

## What Changes

- **BREAKING:** Confirmed card deletion removes only the associated worktree created by Kanban, when Git and host checks allow it. An externally attached checkout stays on disk, including its local changes and Git registration.
- **BREAKING:** Another task's binding or a foreign session, live or cold, does not block card deletion. The host skips both sharing scans, and Delete no longer offers a separate force action. Other tasks and sessions may retain a reference to the removed path.
- Preserve the native archive and readable histories, Git branches, base project protection, background queue and recovery, and separate consent to discard uncommitted changes. Worktree-only removal keeps its sharing checks and force consent.
- Make the existing individual and bulk confirmations, recovery surfaces, and tool preview accurately distinguish retained and removable checkouts. The owner approved proceeding without a separate UX Designer stage; no redesign is planned.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `task-lifecycle`: Limit physical removal to Kanban-created worktrees, drop sharing as a deletion gate, and preserve archive, queue, and discard behavior for every deletion entry point.
- `worktree-management`: Scope shared-checkout refusal and force consent to worktree-only removal.
- `task-conversations`: Limit the drawer's force action to worktree-only removal failures.
- `kanban-board`: Report deliberately retained external checkouts and scope force recovery to worktree-only removal.
- `product-tools`: Report retained external checkouts without implying a discard step or adding a force or discard parameter to card deletion.

## Impact

- Host: checkout target resolution, preflight and teardown, retained-checkout and recovery bookkeeping, and deletion preview. No change to DSH native archive APIs or the generic session topology adapter.
- Client: existing Delete and bulk confirmation copy, counts and recovery affordances; no new dialog or breakpoint.
- Verification: temporary Git and isolated DSH replay, browser checks, and paired individual and same-repository batch benchmarks. A separate owner-run timing on the real profile is operational evidence, not acceptance.
