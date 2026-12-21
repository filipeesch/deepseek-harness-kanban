# Proposal

## Why

On Windows every Git operation the board runs fails with `SANDBOX_INCOMPLETE`, so worktree creation never works. The native executor confines each Git command and then requires the backend to report full enforcement, while the only Windows backend, the windows-acl runner, always reports partial enforcement: reads stay unconfined and an NTFS hard link can alias a file outside the workspace. Every confined mode therefore fails, and the only workaround is a full-access profile that runs Git with no confinement at all.

A second gap remains once partial enforcement is accepted. A worktree destination usually lies outside every conversation's workspace, and the Windows process sandbox grants writes to the workspace root only, ignoring additional writable roots. A confined `git worktree add` to a configured base path is denied even when the preflight would admit it.

## What Changes

- Accept partial as well as full enforcement for Git commands the plugin builds itself. These commands still run through the wrapped runner argv, keep the policy's write fence, and classify denials and runner failures as before. Any other enforcement result and a missing or failing backend still fail closed.
- Introduce a three-valued Git access, `read`, `write`, and `worktree`, in place of the boolean write flag on the Git executor and Git port.
- Run worktree add, remove, and repair without process confinement for every task, the way a task without conversations already ran its worktree writes. Their paths are still canonicalized, and repository ownership, target, sharing, and discard checks still apply.
- Run those worktree commands with Git hooks and fsmonitor disabled and with filter drivers that the repository's own configuration defines neutralized, because an agent or automation can trigger them and a confined conversation can write `.git`. Re-check their target paths immediately before Git runs.
- Keep every other Git read and write under the participating conversations' own policies and the existing write preflight. Git with no participating conversation keeps confined reads and full-access writes.
- Keep scripted stages unchanged: they run user code and still require full enforcement.

## Impact

- Code: `src/shared/ports.ts`, `src/host/native.ts`, `src/host/git-hardening.ts`, `src/host/git.ts`, `src/host/git-repository.ts`, the worktree reader and writer, create recovery, checkout removal, and the coordinator's directory switch.
- Docs: `docs/operations/boundaries.md` states the confinement and hardening rules, and `docs/user/git-worktrees.md` states the Git LFS consequence.
- Spec: `worktree-management`.
