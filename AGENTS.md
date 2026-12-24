# AGENTS.md

Work from the repository root.
This is a standalone, private Andornaut hardening fork; the upstream monorepo instructions do not apply.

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

- Keep the package private.
  Do not publish it to npm or install the upstream Gotgenes package as a substitute.
- Preserve unrelated work and review the lockfile whenever dependencies change.
- Commit and push reviewed work with passing CI.
  Installation is a separate approved action performed by `ansible-ctrl` on the controller only; do not run `pi install` from this development checkout.
