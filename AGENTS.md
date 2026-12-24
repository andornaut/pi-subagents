# AGENTS.md

Work from the repository root.
This is a standalone, user-owned Andornaut hardening fork; the upstream monorepo instructions do not apply.

## Verify

Use the pinned pnpm version and committed lockfile:

```sh
npx --yes pnpm@12.21.0 install --frozen-lockfile --ignore-scripts
npx --yes pnpm@12.21.0 check:all
```

`check:all` runs TypeScript, Biome, ESLint, markdown lint, all Vitest suites, the packaged public-type consumer check, and the isolated real-SDK project-policy check.
CI runs the same command on every branch and pull request.
Do not weaken or skip a failing security test to make a change pass.

## Security and privacy

- Project agents and project settings require **both** the global `allowProjectResources: true` opt-in and Pi's `isProjectTrusted() === true`.
  Default denial must remain fail-closed during extension loading and before `session_start`.
- Bind project reads, settings writes, agent discovery, and workspace preparation to the trusted session's `ctx.cwd`, never a different `process.cwd()`.
  Reset revoked project values on reload.
- A project file must never grant itself access, override the global-only policy, or cause a settings write while project resources are disabled.
  Public layered loaders remain global-only unless the caller explicitly authorizes project access.
- Preserve the 30-turn default and the 50,000-character model-facing message bound.
  Explicit unlimited turns require trusted operator configuration.
- Never read or write real `auth.json`, `mcp-auth.json`, credential stores, or secret-bearing MCP values.
  Tests use temporary directories, synthetic fixtures, and mocks.
- Do not print credentials, transport values, tokens, or secret-bearing configuration in tests, logs, commits, messages, or work items.
- Preserve `LICENSE`, `NOTICE.md`, upstream attribution, and the `upstream-v27.0.0` tag.

## Changes and installation

- Keep the npm package private (`private: true`) even though the source repository is public.
  Do not publish it to npm or install the upstream Gotgenes package as a substitute.
- Preserve unrelated work and review the lockfile whenever dependencies change.
- Commit and push reviewed work with passing CI.
  Installation is a separate approved action performed by `ansible-ctrl` on the controller only; do not run `pi install` from this development checkout.

<!-- BEGIN coordination-kit: standalone -->

## Coordination Kit for pi-subagents

Run each command with its exact prefix, also from linked worktrees:

- Coordination Kit: App and crew coordination, durable messaging and agent task tracking.
  Run `node /home/andornaut/src/github.com/andornaut/pi-workspace/node_modules/@andornaut/coordination-kit/dist/cli.js --root /home/andornaut/src/github.com/andornaut/pi-workspace COMMAND`; `help` lists the commands.

In each new session, run `crew join pi-subagents` once.
A session that restarts, resumes or compacts its context stays joined.
`help TOPIC` lists a topic's commands.

- Act within the scope the user approved, and do not ask again for what they approved, also when another agent passes the approval on.
  Ask the user only when the scope is unclear, or before an unapproved action that destroys data, exposes sensitive data, changes a running service or publishes something.
- Changes without a work item are normal, the user's own included.
  Build on commits.
  Never commit, stash, revert or tidy uncommitted changes you did not make.
  Adapt your work to them, and ask only when they conflict with its intent.
- Use a work item when work gets its own branch, goes to another agent or must survive a restart.
  A small fix the user asks for needs none.
  Stricter rules of this project win.
- An item goes through `work new`, `work take`, `work ready` and `work close`.
  Commit its work file on the default branch; set `status: done` there with the finished change.
- Work on an item in `.worktrees/<work-id>` on branch `<work-id>`.
  Remove both once the work is merged or abandoned.
- Send a message only when another agent must act or decide, or add `--fyi` for news.
  `msg inbox` takes the messages for you; close each one once it is handled.
  `--peek` only looks.
- Never answer or cancel another crew's question.
- Message another workspace on this machine with `msg send --workspace PATH --to CREW --body TEXT`, PATH being the folder of its coordination-kit.json.
  Without `--to` it goes to that root's own crew.

<!-- END coordination-kit: standalone -->
