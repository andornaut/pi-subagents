# Configuration

`@andornaut/pi-subagents` has two configuration surfaces: **agent definition files** that describe an agent type, and a **`subagents.json`** settings file that tunes the runtime.
Neither is required — every field has a default.

For the tools, commands, events, and service API, see the [README](../README.md).

## Default Agent Types

| Type              | Tools                      | Model                         | Prompt Mode            | Description                                                                                      |
| ----------------- | -------------------------- | ----------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------ |
| `general-purpose` | all 7                      | inherit                       | `append` (parent twin) | Inherits the parent's prompt identity — same rules, CLAUDE.md, project conventions               |
| `Explore`         | read, bash, grep, find, ls | haiku (falls back to inherit) | `replace`              | Fast codebase exploration (read-only); inherits the parent prompt as a base                      |
| `Plan`            | read, bash, grep, find, ls | inherit                       | `replace`              | Software architect for implementation planning (read-only); inherits the parent prompt as a base |

The `general-purpose` agent is a **parent twin** — it receives the parent's inherited identity and nothing of its own, so it follows the same rules the parent does.
Explore and Plan use `replace` mode: the parent prompt is the cacheable base and their specialist read-only instructions are appended last, giving them the final say.
Their read-only behavior is an instruction, not an enforced restriction: neither has `edit` or `write`, but both have `bash`, which can change files.

Default agents can be **overridden** by a global agent file, or by a project file after both project-resource checks, with the same name (e.g. `general-purpose.md`).
They can be **disabled** in the same authorized scope with `enabled: false` frontmatter.

## What a child inherits from the parent's prompt

Pi assembles a system prompt in layers.
Its own preamble comes first, then its `<tools>` and `<rules>` sections, its documentation pointers, any `--append-system-prompt` addendum, your `AGENTS.md` or `CLAUDE.md` project context, the catalogue of available skills, and a `<cwd>` section naming the working directory — and finally whatever sections extensions add each turn.

A child inherits only the **stable identity** layers: everything up to, but not including, the skills catalogue.
The layers after it are resolved against one session, so Pi and the child's own extensions rebuild them for the child rather than the child borrowing the parent's:

| Layer                     | Where a child's copy comes from                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------- |
| Pi preamble               | inherited from the parent, byte for byte                                                                |
| `<project_context>`       | inherited byte for byte, unless the child runs in its own directory — then resolved from that directory |
| `<tools>` / `<rules>`     | never inherited; rebuilt by the child's own reviewed extensions, otherwise absent                       |
| Skills catalogue          | rebuilt by Pi for the child's own directory and tool set                                                |
| `<cwd>`                   | rebuilt by Pi for the child's own directory                                                             |
| Extension-appended blocks | rebuilt by the child's own extensions                                                                   |

This matters most for a child that runs somewhere other than the parent — one given an isolated workspace by a `WorkspaceProvider`.
Its skills resolve from its own workspace, and its working-directory claim names that workspace.
Inheriting the parent's copies instead would give such a child a catalogue of skills it may not have and a directory claim that walks it back out of its workspace.

Project context is the same kind of claim, which is why such a child resolves it too: `<project_context>` names each context file by absolute path, and the parent's paths point into the parent's checkout ([#918]).
A relocated child's block is built from its own directory — the same discovery Pi runs for a session, so an `AGENTS.md` in the workspace, in any ancestor of it, or in `~/.pi/agent/` is found.
If **none** of those carries one, the child receives no project instructions at all rather than the parent's; run with `PI_SUBAGENTS_DEBUG=1` to see that reported.
A `WorkspaceProvider` whose workspace is not a checkout — a bare sandbox directory — should place the instructions it wants its children to follow inside that workspace.

Inheriting the identity rather than the whole prompt also gives the child a leading prefix it shares with the parent, which local inference engines reuse instead of reprocessing.
How much that is worth depends on the host: a provider whose cache prefix covers the tool definitions ahead of the system prompt — Anthropic's does — reuses nothing for a child, because a child's tool set always differs from its parent's.

Pi renders the `<tools>` and `<rules>` sections from one session's tool set, and writes neither for a child, so a child drops its parent's copies rather than presenting the parent's tools as its own.
A child carries no inherited tool list or guidelines in its prompt; reviewed extensions can add their own, and its tool definitions still name exactly the tools it holds ([#901]).

If you write extensions that add to the system prompt, see [Extensions that append to the system prompt](../README.md#extensions-that-append-to-the-system-prompt).
The reasoning behind the boundary is recorded in [ADR 0006](decisions/0006-inherited-prompt-is-identity-only.md), what the inherited region guarantees in [ADR 0008](decisions/0008-inherited-region-is-shared-parts.md), and why the tool sections are dropped in [ADR 0011](decisions/0011-tool-surface-sections-are-session-resolved.md).

### Portable inheritance (opt-in)

The inherited identity includes Pi's own preamble.
That is correct when the child talks to the same API as its parent, and wrong when the child's provider **re-homes** the prompt into another harness — `pi-claude-bridge`, for example, projects it onto Claude Code's preset as an append.
There, Pi's preamble reaches an API that already has a base prompt of its own, and Anthropic's subscription gate scores the documentation-routing line inside it as a third-party app ([#883]).

Opt such a provider into `portable`, which replaces the inherited identity with the parent's operator-authored parts only:

```json
{
  "promptInheritance": { "claude-bridge": "portable" }
}
```

| Strategy         | The child's identity                                           | Shares a prefix with the parent |
| ---------------- | -------------------------------------------------------------- | ------------------------------- |
| `full` (default) | the parent's identity layers, byte for byte                    | yes                             |
| `portable`       | the parent's custom prompt, append prompt, and project context | no                              |

The map keys on the **provider id of the child's resolved model**, so only children whose requests actually travel through that provider change strategy.
That is also why the key is the provider rather than the agent: a `subagent` call may override an agent's model, which moves the child to a different transport, and the strategy follows it.

Skills stay un-inherited either way — the child builds its own catalogue — and the parent's tool guidelines are never inherited under `portable`, because Pi derives them from the tools a session actually holds.
Project context files ride along, and must: the child's loader is built with context files suppressed, so this is the only way a portable child sees your `AGENTS.md` at all.

**Use `portable` only for a provider that re-homes the prompt into a harness supplying its own base.**
It is not enforced, because Pi exposes no way to identify such a provider — but pointing it at an ordinary provider is worse than leaving the default.
An auth extension that shapes Pi's role line shows the same boundary: a portable child has no such line, so shaping returns it unchanged and the child never receives the neutral role prompt that shaping would have substituted.

If the parent has no context files, custom prompt, or append prompt, a portable child falls back to a short generic base rather than to the full parent prompt — opting in never silently re-embeds the preamble it exists to avoid.

The reasoning is recorded in [ADR 0009](decisions/0009-portable-inheritance-is-provider-scoped.md).

[#883]: https://github.com/gotgenes/pi-packages/issues/883
[#901]: https://github.com/gotgenes/pi-packages/issues/901
[#918]: https://github.com/gotgenes/pi-packages/issues/918

## Custom Agents

Define custom agent types by creating `.md` files.
The filename becomes the agent type name.
Any name is allowed — using a default agent's name overrides it.

Global agents always load.
Project agents are denied by default and load only when the global `allowProjectResources: true` opt-in and Pi's `isProjectTrusted() === true` are both present.
A project file cannot grant itself this access.

Agents are discovered from two locations (higher priority wins when project resources are enabled):

| Priority    | Location                                                                         | Scope                         |
| ----------- | -------------------------------------------------------------------------------- | ----------------------------- |
| 1 (highest) | `.pi/agents/<name>.md`                                                           | Project — per-repo agents     |
| 2           | `$PI_CODING_AGENT_DIR/agents/<name>.md` (default `~/.pi/agent/agents/<name>.md`) | Global — available everywhere |

Authorized project-level agents override global ones with the same name, so you can customize a global agent for a specific trusted project.
The global location follows the `PI_CODING_AGENT_DIR` env var — set it to relocate all pi-coding-agent state (agents, skills, settings) to a custom directory.

### Example: `.pi/agents/auditor.md`

```markdown
---
description: Security Code Reviewer
tools: read, grep, find, bash
model: anthropic/claude-opus-4-6
thinking: high
max_turns: 30
---

You are a security auditor.
Review code for vulnerabilities including:

- Injection flaws (SQL, command, XSS)
- Authentication and authorization issues
- Sensitive data exposure
- Insecure configurations

Report findings with file paths, line numbers, severity, and remediation advice.
```

Then spawn it like any built-in type:

```text
subagent({ subagent_type: "auditor", prompt: "Review the auth module", description: "Security audit" })
```

### Frontmatter Fields

All fields are optional — sensible defaults for everything.

| Field               | Default              | Description                                                                                                                                                                                                                                   |
| ------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`       | filename             | Agent description shown in tool listings                                                                                                                                                                                                      |
| `display_name`      | —                    | Display name for UI (e.g. widget, agent list)                                                                                                                                                                                                 |
| `tools`             | all 7                | The agent's complete tool allowlist — built-in or extension-registered names. `none` for no tools. See [Tool selection](#tool-selection)                                                                                                      |
| `model`             | inherit parent       | Model — `provider/modelId` or fuzzy name (`"haiku"`, `"sonnet"`)                                                                                                                                                                              |
| `thinking`          | inherit              | off, minimal, low, medium, high, xhigh, max. An unrecognized value is dropped, and the agent inherits the parent's level                                                                                                                      |
| `max_turns`         | runtime default (30) | Turn ceiling: the harness stops the agent after this many turns (minimum 2). Omit for the agent/runtime default; explicit `0` means unlimited in authorized configuration                                                                     |
| `prompt_mode`       | `append`             | `replace`: parent prompt is the cacheable base; body is appended last with full control and no `<agent_instructions>` wrapper. `append`: parent prompt is the base; body is wrapped in `<agent_instructions>` (agent acts as a "parent twin") |
| `inherit_context`   | `false`              | Fork parent conversation into agent                                                                                                                                                                                                           |
| `run_in_background` | `false`              | Run in background by default                                                                                                                                                                                                                  |
| `enabled`           | `true`               | Set to `false` to disable an agent (useful for hiding a default agent per-project)                                                                                                                                                            |
| `locked`            | —                    | Fields a `subagent` tool caller may not override. `true` or a list of field names. See [Locking fields against callers](#locking-fields-against-callers)                                                                                      |

Invalid `thinking` and `max_turns` values become unset rather than invalidating the whole agent file. Numeric turn limits must be finite integers. An unrecognized thinking level and a non-finite or fractional numeric `max_turns` log a `[pi-subagents:debug]` warning when `PI_SUBAGENTS_DEBUG=1`. For `max_turns`, negative and non-number values are also unset without that warning. Thinking then inherits unless an allowed call overrides it, and turn resolution uses an allowed call value or the operator default.

The caller decides, and the agent file fills the gaps.
A `subagent` tool parameter wins over the agent file's value for `model`, `thinking`, `max_turns`, `inherit_context`, and `run_in_background`; the agent file supplies whichever of those the caller left unset.

### Locking fields against callers

An agent whose model, thinking level, or turn limit is a correctness requirement rather than a default can withhold it from callers with `locked`.

```yaml
---
model: anthropic/claude-haiku-4-5
max_turns: 10
locked: true
---
```

`locked: true` withholds every field this file sets — here `model` and `max_turns`, while `thinking`, `inherit_context`, and `run_in_background` stay open because the file names no value for them.
This is the behavior every agent file had before locking became opt-in, so it is the one-line way to keep an existing file working unchanged.

A list withholds exactly the fields it names, in either YAML spelling:

```yaml
locked: model, thinking # comma-separated
locked: [model, max_turns] # flow sequence
```

The list form also withholds a field this file leaves unset — `locked: [model]` with no `model:` denies the caller a model override and lets the child inherit the parent's.
An entry naming anything other than `model`, `thinking`, `max_turns`, `inherit_context`, or `run_in_background` is ignored.

A lock is never silent: when a caller passes a value for a locked field, the tool result says which agent locked which parameters.

A lock binds the `subagent` tool only.
[`SubagentsService.spawn`](../README.md#for-extension-authors) is a programmatic caller rather than a model guessing at harness settings, so its options win regardless.

### Tool selection

`tools` is the agent's **complete allowlist** of capability tools, not a filter over the built-ins.
No tool that touches the filesystem, the shell, or the network reaches a child unless the agent names it — whoever registered it.

Entries may name built-in tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`) or tools registered by any extension:

```yaml
---
description: Browser-driving researcher
tools: read, grep, find, agent_browser
---
```

Naming an extension's tool is the supported way to give a child access to it.
This matters because a child loads the parent's extensions and runs their setup functions, so an extension **does** call `registerTool` inside the child — and Pi then drops that tool, because the allowlist is applied before the child's tool registry is built.
The registration reports no error; the tool simply is not there.
List the tool by name and it is admitted the moment its extension registers it.

Three names are always removed from a child, even when an agent lists them: `subagent`, `get_subagent_result`, and `steer_subagent`.
This is the recursion guard — without it, an agent could spawn agents of its own without bound.

Two names are always **added**, whatever an agent lists: `ask_parent` and `notify_parent`.
These are the child's channel back to the agent that delegated to it — protocol the core installs in every child, like the `<active_agent>` tag and the parent-context prefix.
Neither reaches the filesystem, the shell, or the network, so a read-only agent stays read-only.
`ask_parent` records a question and tells the child to end its turn, so the delegating agent can answer by resuming it; `notify_parent` sends a one-way update and returns at once.
A question outlives the window in which it can be answered — the session is released after its retention window, and a workspace is torn down at run end unless the child completed — so once a resume would be refused, the result reports the question and the reason rather than the `resume` call.
Both go to every agent, `notify_parent` only while [`midRunUpdates`](#persistent-settings) is on.
Where an update lands depends on whether an announcement can still reach you in time to act on it.
It arrives as its own message when you are idle and the agent is still running — the one case where steering it is still possible.
Otherwise it rides that agent's outcome, under "Updates this agent sent while it worked": the foreground call, the resume, the `get_subagent_result` report, or the completion notice, whichever delivers that run.
Exactly-once latching marks an update as announced immediately before `sendMessage` is called, so an outcome carrier does not repeat it. Resuming the agent before collecting that run supersedes the run's completion notice and the updates riding it.
A failed asynchronous `sendMessage` handoff can lose an update. This is an accepted residual because the SDK returns `void` and offers no delivery acknowledgement.

Accepted forms, all equivalent:

```yaml
tools: read, grep, find # comma-separated
tools: [read, grep, find] # YAML flow sequence
tools: # YAML block sequence
  - read
  - grep
  - find
tools: none # no tools at all
```

Omitting `tools` entirely gives the agent all seven built-ins and no extension tools.

Two other settings interact with this list:

- [`excludedExtensionPackages`](#excluding-package-extensions-from-children) stops an extension from loading in children at all, so naming one of its tools has no effect there.
- Reviewed, user-owned policy extensions may narrow the set further; this fork does not require a third-party permission plugin.
  Use it to deny a tool; use `tools` to decide what the agent has in the first place.

#### Codemode, `tool_search`, and MCP tools

Pi supplies `codemode`, `tool_search`, and MCP tools through built-in extensions.
A child loads one only when its `tools` list names a tool that extension supplies:

| Name in `tools`                                                                                          | Built-in the child loads |
| -------------------------------------------------------------------------------------------------------- | ------------------------ |
| `codemode`                                                                                               | codemode                 |
| `tool_search`                                                                                            | tool-search              |
| any `mcp__<server>__<tool>`, `list_mcp_resources`, `list_mcp_resource_templates`, or `read_mcp_resource` | MCP                      |

A child that names none of them loads none of them.
That matters for MCP, which starts every enabled server in your `mcp.json` when it loads, whether or not the child can reach that server's tools.
A built-in you disabled in your Pi settings (for example `"extensions": ["-builtin:mcp"]`) stays disabled in children, and an extension that replaces a built-in in your session replaces it in children too.

Pi names each MCP tool `mcp__<server>__<tool>`, where `<server>` is the server's key in `mcp.json`.
Characters other than letters, digits, and `_` become `_`, and a name longer than 64 characters, or one that collides with another tool's, gets a hash suffix; a pattern saves you writing those by hand.
An MCP server's tools are exposed `codemode` by default: the model calls them from a `codemode` script, so the agent must name `codemode` as well.
A server configured with `deferred` exposure needs `tool_search` instead; a `direct` one needs neither.
The child does not add these for you.

You can name each MCP tool:

```yaml
---
description: Triage GitHub issues
tools: read, codemode, mcp__github__get_issue, mcp__github__list_issues, mcp__github__search_issues
---
```

Or name a whole server, or a prefix of its tools, with `*`:

```yaml
tools: read, codemode, mcp__github__* # every github tool
tools: read, codemode, mcp__github__get_*, mcp__github__list_* # a read-shaped subset
tools: read, codemode, mcp__* # every MCP tool
```

A pattern is any entry that starts with `mcp__` and contains `*`, which matches any run of characters.
`*` in any other entry is not special.
The pattern expands when the agent spawns, to the matching tools **your session** has registered at that moment:

- A server that has not connected yet (still starting, signed out, or disabled) contributes no tools, so the pattern matches nothing and is dropped.
  Set `PI_SUBAGENTS_DEBUG=1` to see which patterns matched nothing.
- A child running in another directory (a worktree) expands against your session's servers, even when that directory's `.pi/mcp.json` configures different ones.
- Tools a server adds after the child started do not reach that child.

## Persistent Settings

Runtime tuning values set via `/subagents:settings` persist across Pi restarts **only when project resources are enabled**.
While project resources are disabled, changes remain session-only, the command returns a warning, and no project file is created or modified.
A completed subagent's record is kept for the whole parent session (so `get_subagent_result` never misses); only its heavy in-memory session is released — after `consumedSessionRetentionMinutes` once the result has been collected, or after the `unconsumedSessionRetentionMinutes` safety cap if it never was.
An agent that asked a question and has not been answered holds the safety cap rather than the consumed window, because reading a question is not finishing with the agent — the answer is delivered by resuming the very session the short window would release.

Set `midRunUpdates` to `false` to withhold `notify_parent` from every agent, leaving them no way to tell you anything before they finish.
`ask_parent` is unaffected: a blocked agent can still end its turn with a question.

Two files have different trust rules:

- **Global:** `~/.pi/agent/subagents.json` — operator-controlled defaults and the `allowProjectResources` policy.
  This file is always read; edit it by hand.
- **Project:** `<cwd>/.pi/subagents.json` — per-project overrides.
  This file is read only after both policy checks and is written by `/subagents:settings` only in that state.

| Global `allowProjectResources` | Pi `isProjectTrusted()` | Project read | Settings UI writes project |
| ------------------------------ | ----------------------- | ------------ | -------------------------- |
| absent or `false` (default)    | either                  | no           | no — session only          |
| `true`                         | `false`                 | no           | no — session only          |
| `true`                         | `true`                  | yes          | yes                        |

`allowProjectResources` is **global-only**.
A project cannot set it to opt itself in, override it, or have it copied into its own file.
Global agents and global operational settings continue to work when project resources are disabled.
When both checks pass, project values override global values on fields present in both.

The opt-in is **machine-wide, not per-project**.
Pi's trust-requiring resource list does not include `.pi/agents/` or `.pi/subagents.json`, so a repository containing only those files may be marked trusted without a prompt, even with `defaultProjectTrust: "never"`.
`isProjectTrusted() === true` is therefore not proof of explicit human approval for these files.
Enable the opt-in only if you accept project resources from every repository Pi marks trusted; keep it absent or `false` when you require per-project approval.

Missing operational fields fall back to these defaults: max concurrency `4`, default max turns **`30`**, wrap-up turns `2`, model-message cap `50000` characters, mid-run-update cap `2000` characters, consumed-session retention `10` minutes, unconsumed-session retention `720` minutes, abort-all-on-interrupt `true`, and mid-run updates `true`.
Numeric turn limits must be finite integers. In a settings file, `defaultMaxTurns` accepts integers from `0` through `10000`.
An explicit `defaultMaxTurns: 0` means unlimited and is honored only in configuration the operator is allowed to load.

**Example — global defaults with project overrides enabled for trusted projects:**

```bash
mkdir -p ~/.pi/agent
cat > ~/.pi/agent/subagents.json <<'EOF'
{
  "allowProjectResources": true,
  "maxConcurrent": 16,
  "defaultMaxTurns": 30,
  "wrapUpTurns": 3,
  "maxModelTextChars": 50000,
  "maxUpdateMessageChars": 2000,
  "unconsumedSessionRetentionMinutes": 1440,
  "abortAllOnInterrupt": false,
  "midRunUpdates": true
}
EOF
```

Leave `allowProjectResources` absent or `false` to keep every project's agent definitions and settings unread.
With the machine-wide opt-in enabled, projects Pi marks trusted can override operational fields via `/subagents:settings`, subject to the auto-trust limitation above.

`wrapUpTurns` is how many turns an agent has left when it is warned about its budget; see [Turn Budget](../README.md#turn-budget).
It replaced `graceTurns`, which allowed extra turns past `max_turns`: a file that still sets `graceTurns` logs a `[pi-subagents] graceTurns was removed…` warning and the key is ignored, so replace it with `wrapUpTurns`.
A `defaultMaxTurns` of `1` runs with `2`, the minimum, and logs a warning.

`maxModelTextChars` bounds each model-facing tool result or notification and accepts integers from `1024` through `1000000`.
`maxUpdateMessageChars` independently bounds each child's `notify_parent` update and accepts integers from `1` through `1000000`.
Both are UTF-16 code-unit limits, not token budgets or aggregate context limits.
Changes to `maxModelTextChars` apply to newly emitted results and notifications immediately; `maxUpdateMessageChars` is read when each child is created.
Invalid or out-of-range values are dropped, and revoking project access resets both values to their defaults.

**Failure behavior:** a missing file is silent.
Malformed JSON in a file that policy allows logs a `[pi-subagents] Ignoring malformed settings at …` warning; a denied project file is not read and produces no warning.
Invalid/out-of-range field values are dropped per-field.
Write failures downgrade the toast to `(session only; failed to persist)`; disabled project resources use `(session only; project resources are disabled)` instead.

### Excluding package extensions from children

Some package extensions are parent-scoped or expensive to initialize per session.
Because children run in the parent's process, such an extension initializing once per child multiplies its cost in a single heap — enough, in the case that motivated this feature, to exhaust the V8 heap with four concurrent children.

List the offending packages under `excludedExtensionPackages` to keep their extensions out of child sessions:

```json
{
  "excludedExtensionPackages": ["npm:@cortexkit/pi-magic-context"]
}
```

Entries must match Pi's configured package source string exactly, as it appears in your Pi `settings.json` `packages` array — there is no glob or prefix matching.

What this does and does not do:

- Only the matched packages' **extensions** are disabled, and only in children.
  Their skills, prompts, and themes stay available to children.
- The parent session is unaffected, as is the child's own settings — only the child's resource loading is filtered.
- The exclusion happens during package resolution, so the extension's module is never imported and its factory never runs in the child.
- Excluding a package keeps the **tools** that extension registers out of child sessions too: its factory never runs there, so an agent that names one of those tools in [`tools`](#tool-selection) gets nothing.
  If you need the tools but want the extension's resources released when the child is disposed, exclusion is the wrong lever — see [Child session lifecycle](../README.md#child-session-lifecycle).

This key is hand-edited in the global or authorized project `subagents.json`; `/subagents:settings` does not expose it, but it is preserved when you change other settings there.
An absent or empty list reproduces the default behavior, in which children inherit every parent extension.

The same is true of [`promptInheritance`](#portable-inheritance-opt-in): hand-edited only, preserved across other settings changes, and absent means every child inherits the full parent identity.

#### Reviewing extension exclusions

No third-party permission package is required by this fork.
When you exclude a package, review both sides of the result: its extensions and the tools they register stay out of the child, while its skills, prompts, and themes remain available.
An exclusion can therefore change capability as well as cost.
Test the resulting child tool set rather than assuming the parent's policy still describes it.

### Abort on interrupt

By default, pressing ESC to interrupt the parent agent also aborts every subagent.
Set `abortAllOnInterrupt` to `false` (or flip it from `/subagents:settings`) to keep background and queued subagents running when you interrupt the parent — useful when you spawn long background work and then want to steer the parent without losing it.

A foreground agent aborts on ESC regardless of this setting.
It holds the parent's own run signal for the duration of its blocking tool call, so the interrupt reaches it directly; the policy governs background and queued agents.

The policy is read at the moment ESC fires, so flipping it mid-session applies to the very next interrupt.

## Model providers in child sessions

A subagent inherits every model provider the parent can reach, including providers an extension registered at runtime with `pi.registerProvider` rather than through `models.json` or `auth.json`.
This is what lets a child run under a dynamically registered provider such as `pi-claude-bridge`.

The child does not share the parent's provider pool — it gets its own, with the parent's registrations copied onto it.
An extension loaded in a child can therefore register or unregister providers without disturbing the parent or any sibling agent.

Inheritance is a **snapshot taken when the agent spawns**.
A provider registered in the parent after a child has started does not appear in that running child; agents spawned afterwards pick it up.
This matches the rest of the parent state a child captures at spawn — working directory, model, and system prompt are all frozen the same way.

Provider inheritance needs no configuration, and every Pi release this package supports (1.0.0 or newer) exposes the runtime registrations it replays.

One thing the child does still share with the parent: when a provider's API key is a shell command (`"apiKey": "!my-command"`), Pi caches the command's resolved output process-wide, so parent and children reuse one result rather than re-running it per agent.
That cache is Pi's, not this extension's, and it predates provider inheritance.

## Project trust in child sessions

A subagent inherits the parent session's project-trust decision; it never asks for or resolves its own.
When you decline Pi's trust prompt, launch with `--no-approve`, or run headless in a project with no saved decision, the parent ignores the project's `.pi/settings.json`, `.pi/extensions/`, and project skills (`.pi/skills/` and project or ancestor `.agents/skills/`), and so does every child it spawns.
A child of an untrusted parent also reports `ctx.isProjectTrusted() === false` to the extensions running inside it, so an extension that gates project-scoped config on trust keeps its project config out of the child too.
A child of a trusted parent loads the project's settings, extensions, and skills exactly as the parent does.

The decision is captured when the agent spawns, like the rest of the parent state a child inherits.
A queued agent keeps the decision from its spawn request, and a resumed agent keeps the session it was created with.
An agent a workspace provider relocated to another directory, such as a git worktree, inherits the parent's decision rather than resolving one for that directory.

Project trust does not cover context files such as `AGENTS.md` and `CLAUDE.md`.
Pi loads them even in an untrusted project, and their instructions reach its children too.

To give children a project's resources, trust the project in the parent: accept Pi's trust prompt, or launch with `--approve`.

This fork additionally gates its own two project reads on the global `allowProjectResources` opt-in and the parent's trust decision: custom agent definitions in `.pi/agents/` and the project `subagents.json`.
Without both, neither file is read.
See [Persistent Settings](#persistent-settings) for the policy table and write behavior.
