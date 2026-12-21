# Design

## Context

See `proposal.md` for motivation. The native executor in `src/host/native.ts` resolves every participating conversation's sandbox policy, selects the narrowest common policy, wraps the Git argv through the host sandbox provider, and spawns the wrapped argv. A task without conversations has no policy to inherit; its Git reads were rooted at the Git root under the default mode and every one of its Git writes ran with full access.

## Decisions

### Accept partial enforcement for plugin-built Git only

Any backend that reports partial enforcement is accepted, not only the Windows ACL backend; an older Landlock ABI also reports partial. The gaps a partial backend leaves, such as unconfined reads and hard-link aliasing, matter when the confined process runs untrusted code that could exploit them. Kanban Git commands are fixed argv the plugin builds from validated, canonical inputs, so the write fence a partial backend does enforce is the guarantee these commands need. Scripted stages run user code and keep requiring full enforcement through `src/host/scripted/native-policy.ts`.

Alternative rejected: keep failing closed with a better message. Worktrees would stay unusable on Windows unless the user ran with full access, which removes every fence instead of the two gaps.

Alternative rejected: run Git unconfined whenever the backend is partial. It drops the write fence that the partial backend still enforces.

### Worktree mutations run unconfined

`git worktree add`, `remove`, and `repair` touch a destination that is normally a sibling of the repository or under the configured worktree base path, outside every conversation's workspace. On Windows the process sandbox grants writes to the workspace root only, so a confined mutation cannot succeed there even when a path preflight admits it. The plugin already ran them unconfined for tasks without conversations. They now run unconfined for every task, and their preflight canonicalizes paths without checking writable roots. An agent tool or an automation, such as a cross-card message or a plan gate's automatic start, can trigger them as well as a person, so the argv being plugin-built is not enough on its own; see the next decision.

Moving the task's conversations into a created or attached checkout belongs to the same action, so its preflight uses the same rule. Holding it to writable roots would refuse the move after Git already created the checkout and leave it unadopted. The move still grants nothing: the host keeps a conversation's sandbox root at its original directory, and a later write it denies is surfaced as before.

Alternative rejected: stay confined and fail early with guidance. The configured worktree base path, the default destination, would stay unusable for confined conversations on Windows.

Alternative rejected: run unconfined only when the target is outside the enforceable roots. It needs a per-platform model of what the host process sandbox actually grants, which the public sandbox API does not expose.

### Disable repository-controlled programs for unconfined worktree commands

`git worktree add` runs the `post-checkout` and `reference-transaction` hooks and checkout filter drivers, and `git worktree remove` runs an internal status that honors `core.fsmonitor` and clean filters. The host's `workspace-write` policy has no `.git` carve-out, so a confined conversation whose workspace holds the repository can plant any of these in `.git/hooks` or `.git/config`, and an unconfined worktree command would run it with the user's full privileges.

Every `worktree` command therefore runs as `git -c core.hooksPath=<null device> -c core.fsmonitor=false …`. No hook can exist below the null device. Immediately before the command, the executor reads `git config --show-scope -z --get-regexp '^filter\.'` from the command's repository and from each existing directory it names, since a checkout being removed can carry its own `config.worktree`. For every driver that a `local` or `worktree` scope entry mentions, the command overrides `clean`, `smudge`, and `process` with the last global or system value, or empty, and `required` with the global or system value, or `false`. A driver the repository never mentions, such as a globally installed Git LFS, is untouched. A driver name containing `=` cannot be addressed by `-c`, so the command refuses with `UNSAFE_GIT_CONFIG`.

Immediately before the command, the executor also re-resolves every absolute argument and refuses with `PATH_CHANGED` when one no longer resolves to itself, so a symlink swapped in after validation is caught before Git writes through it.

Alternative rejected: run unconfined only on a partial backend and keep worktree commands confined elsewhere. Hooks would still run unconfined on Windows, where the original failure is, and the destination outside every workspace would still be denied on other platforms whenever the base path lies outside the conversation's roots.

Alternative rejected: neutralize every filter driver. It also disables a user's global Git LFS, so new checkouts would hold pointer files.

Alternative rejected: confine the worktree command under a policy widened to a common ancestor of the repository and the target. The Windows sandbox grants one root, which would usually be a large ancestor such as the home directory, and planted hooks would still write anywhere under it.

### A three-valued access instead of a boolean

`GitAccess = 'read' | 'write' | 'worktree'` names which rule applies. A read is confined and skips the writable-root preflight; a write is confined and checked against every participant's writable roots; a worktree mutation is unconfined and only canonicalized. A boolean could not tell an ordinary write from a worktree mutation.

Git with no participating conversation keeps its existing rule: reads run under the default policy rooted at the Git root, and writes run with full access. The Hub transfer service relies on it, because `git bundle create` writes into the plugin's private directory, outside every Git root. Only `worktree` access gets the hardening described above; other agentless writes stay plugin-built host actions as before.

## Risks / Trade-offs

- A worktree mutation from a read-only or confined conversation can write outside that conversation's sandbox. This is accepted because the mutation targets a plugin-validated path and runs without repository-controlled programs.
- Hooks are disabled for these commands, including a user's own global hooks, and a filter defined only in repository configuration does not run, so a repository that installed Git LFS with `git lfs install --local` gets pointer files in a Kanban-created checkout until `git lfs pull`.
- The configuration read and the path re-check happen just before Git runs, not atomically with it. A conversation that rewrites `.git/config` or swaps a symlink in that window can still win the race. Configuration that a global or system file includes from inside the workspace is treated as user configuration.
- Agentless writes outside worktree actions, such as the Hub transfer's `fetch`, `update-ref`, and `bundle create`, still run with full access and without that hardening.
- Other Git configuration that names a program, such as a diff driver or an editor, is not overridden, because worktree add, remove, and repair do not invoke it.
- Under a partial backend, other plugin Git commands can read anywhere and follow hard links outside the workspace. Their writes stay fenced to the policy's workspace.
