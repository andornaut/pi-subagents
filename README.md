# Subagents

[![Test](https://github.com/andornaut/pi-subagents/actions/workflows/test.yml/badge.svg?branch=main&event=push)](https://github.com/andornaut/pi-subagents/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/MIT)

Pi extension that runs subagents in-process, with trusted project resources and bounded execution. Agents run inside the same Pi runtime with isolated sessions, their own tools, prompts, models, and thinking levels.

Fork of [`@gotgenes/pi-subagents`](https://github.com/gotgenes/pi-packages/tree/main/packages/pi-subagents).

## Features

- **In-process & native** — agents run inside the same pi runtime (no spawned subprocesses), sharing tool names, calling conventions, and UI patterns (`subagent`, `get_subagent_result`, `steer_subagent`) — feels native
- **Parallel background agents** — spawn multiple agents that run concurrently with automatic queuing (configurable concurrency limit, default 4) and individual completion notifications
- **Live widget UI** — persistent above-editor widget with animated spinners, live tool activity, token counts, and colored status icons
- **Session transcripts** — open any subagent's full session transcript (running or with its session released) in pi's native read-only viewer via `/subagents:sessions`
- **Custom agent types** — define global agents in `~/.pi/agent/agents/<name>.md`, or project agents in `.pi/agents/<name>.md` after both policy checks, with YAML frontmatter for prompts, models, thinking levels, and tool restrictions
- **Mid-run steering** — inject messages into running agents to redirect their work without restarting
- **Session resume** — pick up where an agent left off, preserving full conversation context.
  An agent given an isolated workspace by a `WorkspaceProvider` is resumable while that workspace is live — which, for an agent that ended its turn with a question, lasts until you answer it
- **Ask-back** — an agent that needs information only you have calls `ask_parent` and ends its turn, and every result surfaces the question with the exact `resume` call that answers it; once that agent can no longer be resumed, the result says so and why instead of naming a call that would be refused
- **Mid-run updates**: an agent that finds something material calls `notify_parent` and keeps working; the message arrives on its own while you are idle and that agent is still running, and otherwise rides that agent's own result.
  Exactly-once latching keeps outcome carriers from repeating an update already handed to `sendMessage`, and only a still-running child gets a live announcement.
  Resuming an agent before collecting its result supersedes that result, updates included.
  A failed asynchronous `sendMessage` handoff can lose an update, an accepted residual because the SDK returns `void` and offers no delivery acknowledgement.
- **Turn budgets** — `max_turns` is a hard ceiling with a 30-turn default, and an agent is told how many turns it has left while it still has room to wrap up, so it answers instead of being cut off
- **Bounded model text** — tool results and notifications are capped at 50,000 characters with a transcript pointer; underlying session records are not truncated
- **Case-insensitive agent types** — `"explore"`, `"Explore"`, `"EXPLORE"` all work.
  Unknown types fall back to general-purpose with a note
- **Fuzzy model selection** — specify models by name (`"haiku"`, `"sonnet"`) instead of full IDs, with automatic filtering to only available/configured models
- **Context inheritance**: optionally fork the parent conversation into a subagent so it knows what's been discussed
- **Styled completion notifications** — background agent results render as themed, compact notification boxes (icon, stats, result preview) instead of raw XML.
  Expandable to show the bounded report
- **Event bus**: lifecycle events (`subagents:created`, `started`, `completed`, `failed`, `resuming`, `resumed`, `steered`, `compacted`) emitted via `pi.events`, enabling other extensions to react to subagent activity

### Hardening in this fork

- **Project resources are denied by default.**
  `.pi/agents/` and `.pi/subagents.json` require both the global `allowProjectResources: true` opt-in and Pi's project-trust decision.
  A project cannot opt itself in.
  The opt-in is machine-wide, not per-project.
  Pi does not classify these paths as trust-requiring, so a repository containing only them may be trusted without a prompt.
  Enable the opt-in only if you accept project resources from every repository Pi marks trusted; keep it false when you need per-project approval.
- **Bounded execution:** normal spawns default to 30 turns with wrap-up warning.
  Explicit `0` remains an operator-controlled unlimited option in authorized agent or operator configuration.
  A trusted top-level extension can also pass `maxTurns: 0` to `SubagentsService.spawn` as the explicit service API exception.
- **Bounded context injection:** each model-facing tool result or notification is capped at 50,000 characters by default, preserving the head and a bounded tail for questions, updates, workspace notices, and transcript routes.
  The cap is configurable through `/subagents:settings`.
  Overlong paths use the session-viewer fallback, and full session records remain available.
  The cap is per message, not a total context or token budget.
- **Standalone reproducibility:** committed lockfile, frozen-install CI, unit and composition tests, packaged public-type consumer checks, and isolated real-SDK project-policy checks.
- **No companion plugin requirement:** this fork does not install or require Gotgenes permission, worktree, or other third-party packages.

## Requirements

- [Pi](https://pi.dev) 1.0.0 or later
- Node.js 22 or later

## Installation

```bash
pi install npm:@andornaut/pi-subagents
```

Or from the repository:

```bash
pi install git:github.com/andornaut/pi-subagents
```

Do not install it together with `@gotgenes/pi-subagents`: both register the same tools.

## Configuration

Change settings with `/subagents:settings`.
[Configuration](./docs/configuration.md) describes the agent types, custom agent files and the `subagents.json` settings file.

### Turn Budget

`max_turns` is the ceiling on a run: no turn after turn `max_turns` runs.
Numeric turn limits must be finite integers; NaN, infinities, and fractional values are rejected at the tool and service boundaries.
Normal spawns default to **30 turns** when the call and agent declare no limit; trusted operator configuration can set another value or explicit `0` for unlimited.
An agent is told its remaining budget while it still has room to finish:

1. Once `wrapUpTurns` turns remain (a `/subagents:settings` value, default 2), the agent gets a context message stating how many turns it has left and that the harness stops it after that.
   It reads that message on its next turn, and the message never forces an extra turn.
   When every turn is a wrap-up turn, the budget is stated before the first one.
2. If the agent is still calling tools on turn `max_turns`, the harness stops it and the run ends `aborted`.
   An agent that gives its final answer on that turn finishes normally.

Only successful turns count: a response that errored and was retried does not spend budget.
The `subagent` tool accepts values of at least 1.
Its effective minimum `max_turns` is 2, one turn to work and one to answer; a tool value of 1 runs with 2, and the spawn result says so.
Explicit `0` is not an accepted `subagent` tool value.
It remains available in authorized agent or operator configuration and as the explicit `maxTurns: 0` exception for a trusted top-level `SubagentsService.spawn` caller.
A resumed agent gets a fresh budget with its original ceiling.

| Status      | Meaning                                | Icon       |
| ----------- | -------------------------------------- | ---------- |
| `completed` | Finished naturally                     | `✓` green  |
| `completed` | Finished after the turn-budget warning | `✓` yellow |
| `aborted`   | Still working at the ceiling; stopped  | `✗` red    |
| `stopped`   | User-initiated abort                   | `■` dim    |

The budget itself is the `turnBudget` field (`{ used, maxTurns, phase }`) on the subagent record, tool-result details, notifications, and the terminal events.
It is live while the agent runs: `used` counts the run's successful turns, `maxTurns` is absent for an unlimited run, and `phase` is `within`, then `warned` once the warning was sent, then `exhausted` when the harness stopped the run (always paired with `aborted`).
The widget shows a warned agent's turn count in the warning color.

### Model Text Bounds

Every model-facing tool result and notification is capped at **50,000 UTF-16 code units** by default.
Set **Model message cap** (`maxModelTextChars`) in `/subagents:settings` to any integer from 1,024 through 1,000,000; new results and notifications use the current value immediately.
This covers foreground results, resumes, `get_subagent_result` (including verbose conversations), completion notifications, mid-run updates, workspace notices, and shutdown notices.
Truncation preserves the head and a bounded tail, so short questions, updates, workspace notices, and transcript pointers remain actionable.
A usable transcript path is included when available; an overlong path or a missing path uses `/subagents:sessions` rather than a truncated path presented as usable.
The underlying session transcript and cross-extension service record are not truncated.

Each child's `notify_parent` update has a separate **2,000 UTF-16 code unit** cap by default.
Set **Mid-run update cap** (`maxUpdateMessageChars`) in `/subagents:settings` to any integer from 1 through 1,000,000; children created afterwards use the current value, and the child is told when its update is cut.
The parent-side model-message cap still applies to the resulting notification.

The cap applies to each message separately.
This extension does not limit the total across messages, a session's overall context or token use, or the parent conversation that `inherit_context` copies into a child.

### Concurrency

Background agents are subject to a configurable concurrency limit (default: 4).
Excess agents are automatically queued and start as running agents complete.
A background resume counts as well: at the limit it queues behind the agents already waiting, and while it waits, another resume of the same agent is refused as `resume-queued`.
The widget shows queued agents as a collapsed count.
It also bounds its own height to the terminal's, collapsing the agents that do not fit into a `+N more` summary, so a short pane keeps its conversation visible.

Foreground agents bypass the queue, and so does a foreground resume.
The `subagent` tool runs the tool calls of one assistant message one at a time, so several foreground spawns or resumes in a message run in call order rather than at once.
That applies to every other tool call in a message that includes a `subagent` call too (a `read` or `bash` beside it waits its turn); issue parallel work with `run_in_background: true`, whose launch returns at once.

Stopping a still-queued agent produces the same completion notification a running agent's stop does.
Because that agent never started, the notification says so and offers no result to collect.

## Usage

### Quick Start

The parent agent spawns subagents using the `subagent` tool:

```text
subagent({
  subagent_type: "Explore",
  prompt: "Find all files that handle authentication",
  description: "Find auth files",
  run_in_background: true,
})
```

Foreground agents block until complete and return results inline.
Background agents return an ID immediately and notify you on completion.

### UI

The extension renders a persistent widget above the editor showing the subagents whose current run is in the background (foreground runs, resumes included, are rendered inline by the `subagent` tool's progress stream):

![The subagent widget: four running Explore subagents, each with its model, turn count, tool uses, tokens and context use, and current activity, above a line reading 2 queued](./docs/assets/widget.png)

```text
● Subagents
├─ ⠹ Subagent [anthropic/claude-sonnet-5]  Refactor auth module · ↻5≤30 · 5 tool uses · 33.8k token (62%) · 12.3s
│    ⎿  editing 2 files…
├─ ⠹ Explore [anthropic/claude-haiku-5]  Find auth files · ↻3 · 3 tool uses · 12.4k token (8%) · 4.1s
│    ⎿  searching…
├─ ⠹ Subagent [openai/gpt-6]  Long-running task · ↻42 · 38 tool uses · 91.0k token (84% · ⇊2) · 2m17s
│    ⎿  reading…
└─ 2 queued
```

Each subagent line names the provider and model the subagent is running, read from its live session, so a model switched mid-run shows as the one actually in use.
The tag is omitted until the model is known.

The token field is annotated with two optional signals inside parens:

- **`NN%`** — context-window utilization (color-coded: <70% dim, 70–85% warning, ≥85% error).
  Omitted when the model has no declared `contextWindow`, or briefly right after compaction.
- **`⇊N`** — number of times the session has compacted, when > 0.
  Stays dim; the percent's color carries urgency.

Individual agent results render inline in the conversation:

| State          | Example                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------- |
| **Running**    | `⠹ ↻3≤30 · 3 tool uses · 12.4k token (8%)` / `⎿ searching, reading 3 files…`                 |
| **Completed**  | `✓ ↻8 · 5 tool uses · 33.8k token (62%) · 12.3s` / `⎿ Done`                                  |
| **Wrapped up** | `✓ ↻49≤50 · 49 tool uses · 89.1k token (84% · ⇊2) · 45.2s` / `⎿ Wrapped up (budget warning)` |
| **Stopped**    | `■ ↻3 · 3 tool uses · 12.4k token (8%)` / `⎿ Stopped`                                        |
| **Error**      | `✗ ↻3 · 3 tool uses · 12.4k token (8%)` / `⎿ Error: timeout`                                 |
| **Aborted**    | `✗ ↻50≤50 · 50 tool uses · 102.3k token (95% · ⇊3)` / `⎿ Aborted (turn limit reached)`       |

Completed results can be expanded (ctrl+o in pi) to show the full agent output inline.

Background agent completion notifications render as styled boxes:

```text
✓ Find auth files completed
  ↻3 · 3 tool uses · 12.4k token · 4.1s
  ⎿  Found 5 files related to authentication...
  transcript: <parent-dir>/<parent-basename>/tasks/<child-session>.jsonl
```

Child transcripts nest under the parent session's basename in `tasks/`.
The composition root sets that package-owned directory to mode `0700`, including the temporary fallback used when the parent has no persisted session.

The LLM receives structured `<task-notification>` XML for parsing, while the user sees the themed visual.

### Tools

#### `subagent`

Launch a subagent.

| Parameter           | Type    | Required | Description                                                      |
| ------------------- | ------- | -------- | ---------------------------------------------------------------- |
| `prompt`            | string  | yes      | The task for the subagent                                        |
| `description`       | string  | yes      | Short 3-5 word summary (shown in UI)                             |
| `subagent_type`     | string  | yes      | Subagent type (built-in or custom)                               |
| `model`             | string  | no       | Model — `provider/modelId` or fuzzy name (`"haiku"`, `"sonnet"`) |
| `thinking`          | string  | no       | Thinking level: off, minimal, low, medium, high, xhigh, max      |
| `max_turns`         | number  | no       | Finite integer >= 1; 1 runs with 2. Omit for the agent limit     |
| `run_in_background` | boolean | no       | Run without blocking                                             |
| `resume`            | string  | no       | Subagent ID to resume a previous session                         |
| `inherit_context`   | boolean | no       | Fork parent conversation into subagent                           |

These five parameters win over the agent file's own values, which fill whichever the call leaves unset.
An agent file can withhold one with [`locked`](./docs/configuration.md#locking-fields-against-callers); the result then names the agent and the parameters it ignored.

A call with `resume` and `run_in_background: true` resumes the subagent without waiting: it returns the subagent ID at once, and you are notified when the resumed run finishes.
Only the call's own flag does this; an agent file's `run_in_background` default does not apply to a resume.
A background resume shows in the widget regardless of the mode the agent was spawned in, and a foreground resume streams its progress inline.
Like a background spawn, a background resume waits for a slot when the [concurrency limit](#concurrency) is reached, and its result says it was queued.

#### `get_subagent_result`

Check status and retrieve results from a background subagent.

| Parameter  | Type    | Required | Description                   |
| ---------- | ------- | -------- | ----------------------------- |
| `agent_id` | string  | yes      | Subagent ID to check          |
| `wait`     | boolean | no       | Wait for completion           |
| `verbose`  | boolean | no       | Include full conversation log |
| `timeout`  | number  | no       | Seconds to bound a `wait`     |

Without `timeout`, a wait lasts until the subagent finishes.
With one, the wait ends at the bound and returns the current report; the subagent is not stopped, and its outcome is still delivered when it finishes.
A report on a running subagent names what it is doing, the turns it has used, and how long since it last made progress, so a parent can tell a stalled subagent from a long one.

The result renders as a compact three-line summary — status, stats, description, and a one-line preview.
Press `Ctrl+O` to expand it to the full report, bounded so a long result cannot fill the terminal; the expanded view names the transcript path when it withholds anything.
The model receives the report, including any conversation requested with `verbose`, up to the [per-message cap](#model-text-bounds), regardless of what the terminal shows.

#### `steer_subagent`

Send a steering message to a running subagent.
The message interrupts after the current tool execution.

| Parameter  | Type   | Required | Description                           |
| ---------- | ------ | -------- | ------------------------------------- |
| `agent_id` | string | yes      | Subagent ID to steer                  |
| `message`  | string | yes      | Message for the subagent conversation |

### Commands

| Command               | Description                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `/subagents:settings` | Configure subagent settings (concurrency, turn and message limits, retention, interrupt policy) |
| `/subagents:sessions` | View a subagent's session transcript (read-only)                                                |

#### `/subagents:settings`

Interactive list to tune runtime settings — max concurrency, default max turns, wrap-up turns, model-message and mid-run-update character caps, the two session-retention windows, and whether ESC aborts every subagent.
The numeric settings open an input prompt; the abort-on-ESC and mid-run-update entries are direct flips.
Changes persist across Pi restarts only when project resources are enabled; otherwise they remain session-only and the command returns a warning (see [Persistent Settings](./docs/configuration.md#persistent-settings)).

#### `/subagents:sessions`

Pick any subagent — running, or completed with its live session already released — and read its full session transcript in pi's native per-entry viewer.
Read-only: no steering, no session takeover (steering lives in the `steer_subagent` tool and the background widget).
Runs that finished earlier in the session stay listed after a `/reload`, and a resumed session lists the runs it recorded; both open from their saved transcript.

Tool calls, compaction and branch summaries, skill blocks, and bash runs open the way the main conversation shows them: collapsed, unless you expanded tool output there with `app.tools.expand` (`Ctrl+O` by default).
The same key expands or collapses every block in the viewer without changing the main conversation, and in fullscreen mode a left click toggles a single block, as it does in the conversation.
A released agent's calls to Pi's built-in tools (`read`, `bash`, `edit`, and the rest) draw with Pi's own renderers; calls to an extension's tools show their full output, as Pi draws any tool it has no renderer for.

The viewer is framed by two rules in the style of pi's editor border, coloured for the subagent's thinking level:

```text
── Subagent (twin)  Refactor auth module · anthropic/claude-sonnet-5 • high ───────
… transcript …
── 142 lines · 87% ─ ↑↓ scroll · PageUp/PageDown · Ctrl+Home/Ctrl+End · Esc close ──
```

The top rule names the subagent, its task, model, and thinking level; the bottom carries the scroll position and key hints.
Paging and jumping to the top or bottom follow Pi's viewport keybindings (`tui.altScreen.pageUp`, `pageDown`, `top`, `bottom`), so a remap applies here too, and the footer names the keys you bound; the mouse wheel scrolls the transcript as well.
In fullscreen mode the viewer floats over the bottom of the screen, above Pi's footer, so those keys reach it instead of scrolling the conversation behind it.
The footer also names the `app.tools.expand` key when the terminal is wide enough.
On a narrower terminal the footer drops that key first and then the other key hints, and the header drops the task and then the model before it shortens the subagent's name.

Creating and editing agent definitions is not a command — write an agent `.md` file in your editor, or ask a pi session to generate one (see [Custom Agents](./docs/configuration.md#custom-agents)).

### When the parent session ends

Reloading (`/reload`), quitting, starting or switching to another session, and forking all stop every running and queued subagent, and Pi gives extensions no way to defer or cancel them.
When that stops anything, the parent session gets one message listing each stopped agent: its ID, type, and description, whether it was running or still queued, and its transcript path when it has one.
The message starts no turn; the parent agent reads it on its next one, so neither you nor the agent waits for results that will not arrive.

Pi refuses `/reload` only while the parent itself is responding, so a background agent is still exposed to it.
Let background agents finish, or collect their results, before reloading.

### Child session lifecycle

A child session runs in the parent's process but is a full Pi session with its own extension set.
It receives the standard pair of session lifecycle events:

| Event              | When                                                | Reason      |
| ------------------ | --------------------------------------------------- | ----------- |
| `session_start`    | Extensions are bound, before the child's first turn | `"startup"` |
| `session_shutdown` | The child session is disposed                       | `"quit"`    |

Disposal happens when the retention window for a finished agent expires, when completed records are cleared at session start or switch, when the parent session shuts down, or when child extension binding fails partway.
It does **not** happen the moment an agent finishes: the session is retained so the agent can be resumed, per the `consumedSessionRetentionMinutes` and `unconsumedSessionRetentionMinutes` settings above.

The shutdown event is dispatched and awaited **before** the child's `AgentSession` is disposed, so a handler still has a live context and can close what it opened — stdio subprocesses, sockets, timers, file handles.
Each child's shutdown is bounded: a handler that never resolves is abandoned after a few seconds and disposal proceeds, so one misbehaving extension cannot stall the parent's teardown or Pi's exit.

If you author an extension that runs in children, note that its `session_shutdown` handler now fires **once per child session** in addition to once for the parent.
A handler that flushes a log, writes a summary, or closes a shared resource should be safe to run repeatedly within one process.

### Events

Agent lifecycle events are emitted via `pi.events.emit()` so other extensions can react:

| Event                        | When                                                       | Key fields                                                                                                               |
| ---------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `subagents:created`          | Background agent registered                                | `id`, `type`, `description`, `isBackground`                                                                              |
| `subagents:started`          | Agent transitions to running (including queued→running)    | `id`, `type`, `description`                                                                                              |
| `subagents:completed`        | Agent finished successfully                                | `id`, `type`, `status`, `turnBudget`, `durationMs`, `tokens` (lifetime `{ input, output, total }`), `toolUses`, `result` |
| `subagents:failed`           | Agent errored, stopped, or aborted                         | same as completed + `error`, `status`                                                                                    |
| `subagents:resuming`         | Resume started (a queued resume, once admitted)            | `id`, `type`, `description`                                                                                              |
| `subagents:resumed`          | Resumed run ended (including one stopped while queued)     | same as completed + `error`, `status` (`buildEventData` shape) — `status`/`error` discriminate                           |
| `subagents:steered`          | Steering message sent                                      | `id`, `message`                                                                                                          |
| `subagents:update`           | A running child sent a mid-run update (`notify_parent`)    | `id`, `type`, `description`, `message`                                                                                   |
| `subagents:compacted`        | Agent's session successfully compacted                     | `id`, `type`, `description`, `reason` (`"manual"` / `"threshold"` / `"overflow"`), `tokensBefore`, `compactionCount`     |
| `subagents:settings_loaded`  | Persisted settings applied at extension init/session start | `settings` (global plus authorized project overrides)                                                                    |
| `subagents:settings_changed` | `/subagents:settings` mutation was applied                 | `settings`, `persisted` (`false` on write failure or when project resources are disabled)                                |

`tokens.total` = `input + output + cacheWrite`.
`cacheRead` is excluded — each turn's `cacheRead` is the cumulative cached prefix re-read on that one API call, so summing per-message would over-count it.
Use `contextUsage.percent` (surfaced as `(NN%)` in the widget) for current context size.

### For Extension Authors

This package exposes two public entry points for companion extensions to import.

#### `@andornaut/pi-subagents` — cross-extension service contract

Access the subagent service from a top-level session handler after `session_start`:

```typescript
const { deriveServiceCallerContext, getSubagentsService } =
  await import("@andornaut/pi-subagents");
const caller = deriveServiceCallerContext(ctx.sessionManager);
const svc = getSubagentsService();
if (svc) {
  svc.spawn(caller, "Explore", "Check for stale TODOs");
}
```

After a different agent settles, the same caller resumes it: `await svc?.resume(caller, settledAgentId, "Continue the investigation")`.

`deriveServiceCallerContext` reads the active session's ID and lineage.
The service is published at `session_start` with an owner record.
Only a top-level owner can publish or replace its service; child sessions and different owners cannot replace it, and unpublication requires both the same service instance and owner.
`getSubagentsService()` returns `undefined` before publication and after the owner's shutdown.

`spawn` and `resume` fail closed for missing, child, unknown, or mismatched caller identity.
Derive the caller from the same active top-level session rather than constructing an identity for another session.

Declare this package as an optional peer dependency.
See `src/service/service.ts` for the full `SubagentsService` interface and `src/caller-context.ts` for identity derivation.

##### `spawn` contract

`spawn(caller, type, prompt, options?)` returns the new agent's id immediately; it never waits for the run.
Use `getRecord(id)` to poll, `steer` to send a message, and the `subagents:completed` event to learn when it finished.

The agent type is canonicalized, so `"explore"` and `"Explore"` reach the same agent.
An unrecognized type falls back to `general-purpose` rather than throwing, matching the `subagent` tool's behavior.

Identity and input failures throw before the manager starts a run:

- there is no active session, or the caller is missing, child, unknown, or mismatched;
- `maxTurns` is NaN, infinite, or fractional;
- a `model` string does not resolve against the session's model registry;
- a `thinkingLevel` is not one of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`;
- the named agent type exists but is disabled (`enabled: false`).

`maxTurns` must be a finite integer.
Explicit `maxTurns: 0` means unlimited for this trusted top-level service caller, the explicit service API exception to the `subagent` tool's bounded parameter.
Other values below 2 run with 2.

Agent frontmatter never overrides an option you pass.
It fills `model`, `thinkingLevel`, and `maxTurns` when you omit them; `inheritContext` is the exception, and defaults to `false` whatever the agent file declares.
An agent file's [`locked`](./docs/configuration.md#locking-fields-against-callers) frontmatter does not apply here — it guards against a model guessing harness settings, and an SDK caller is not that.

Background mode follows the caller's degree of commitment.
Omit `foreground` and the agent's own `run_in_background` frontmatter decides, defaulting to background when the agent declares nothing.
Pass `foreground` explicitly and it wins outright, whatever the frontmatter says.

A spawned agent is a first-class citizen of the runtime: it appears in the background widget, carries its parent's session identity so permission prompts route correctly, and nests its session file under the parent's.

##### `getRecord` / `listAgents` contract

Both return `SubagentRecord`, a by-value snapshot: nothing in it changes after you receive it, and writing to it cannot reach the agent.
Poll again for fresh data.

The snapshot carries identity (`id`, `type`, `description`), lifecycle status (`status`, `startedAt`, `completedAt`, `result`, `error`, `pendingQuestion`), `isBackground` (whether the current run is in the background: the spawn's mode until the first run starts, and each resume's own afterwards), the current run's `turnBudget`, cumulative metrics (`toolUses`, `compactionCount`, `lifetimeUsage`), and `outputFile` — the path to the agent's session JSONL, which you can read with Pi's own `parseSessionEntries`.

It also carries `resumeRefusal`: absent when `resume` would start a run, otherwise the reason it would refuse with (the [`resume` contract](#resume-contract) lists them).
Render a Resume affordance from it without calling `resume` first.
`still-running` clears when the run settles, `resume-queued` clears when the queued resume's run settles, and a queued agent's `no-session` clears once it starts; the other reasons are final.

It deliberately withholds momentary activity (the tools running right now, the partial response text) and this package's internal bookkeeping.
A pulled snapshot of momentary state would be stale on arrival; [decision 0005](docs/decisions/0005-subagent-record-admission-policy.md) records the full policy and what would reopen it.

`SubagentRecord` and `SubagentsService` are types this package produces and you read — not contracts to implement.
A new field is therefore a minor release; use a cast or a `Partial<>` for a test double rather than implementing either type.

##### `resume` contract

`resume(caller, id, prompt, options?)` continues a settled agent's session, and is the one service call that waits: it resolves when the resumed run reaches a terminal state, carrying the terminal snapshot.
A caller that does not need the outcome can ignore the promise.
The resumed run is in the background, as a service spawn is by default: it shows in the widget, and the record's `isBackground` reads `true` regardless of the mode the agent was spawned in.
Like a background spawn, it waits for a slot when the [concurrency limit](#concurrency) is reached, reading `queued` until one frees, and the promise spans that wait.

Caller identity failures reject before the manager is called.
A resume that the record state refuses resolves to `{ kind: "refused", reason }` instead, promptly; those checks are synchronous and no turn loop runs:

| `reason`             | Meaning                                                        |
| -------------------- | -------------------------------------------------------------- |
| `unknown-agent`      | No record answers to that id (records are cleared per session) |
| `still-running`      | The agent has not settled; wait, or `steer` it while it runs   |
| `resume-queued`      | A resume is waiting for a concurrency slot; wait for its run   |
| `no-session`         | The agent never had a session to continue                      |
| `session-released`   | Its session was released after the retention window            |
| `workspace-disposed` | Its isolated workspace is gone, so a resume cannot re-enter it |

Every record's `resumeRefusal` field predicts this record-state answer before the call, minus `unknown-agent`, which no record can carry.

A resumed run that _fails_ is still `{ kind: "resumed" }`; the snapshot carries `status: "error"` and the message.
Refused means nothing started.

By default the resumed outcome is announced to the parent like any other background completion.
Pass `claimOutcome: true` to declare that your extension is delivering it, which suppresses that announcement — do this only if you will actually carry the result to the parent, or it reaches nobody.

Pass `signal` to cancel the resumed turn loop.
It is wired through the record's own lever, so it ends the resume exactly as `abort(id)` does — either cancel reaches the same run, and the record reads `stopped`.
A signal that has already fired stops the resume before its first turn.

#### `@andornaut/pi-subagents/settings` — layered config loader

Extensions that store configuration in JSON files can use the shared loaders.
The global file (`<agentDir>/<filename>`) is always available.
The project file (`<cwd>/.pi/<filename>`) is **denied by default**: both `loadLayeredSettings` and `loadProjectSettings` take an optional second `projectAuthorized` argument that defaults to `false`.
Pass `true` only after your own policy has authorized that exact project directory.
A denied project file is not read and produces no malformed-file warning.

```typescript
import {
  loadGlobalSettings,
  loadLayeredSettings,
  loadProjectSettings,
  type LayeredSettingsSource,
} from "@andornaut/pi-subagents/settings";

interface MyConfig {
  enabled?: boolean;
  limit?: number;
}

function sanitize(raw: unknown): Partial<MyConfig> {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<MyConfig> = {};
  if (typeof r.enabled === "boolean") out.enabled = r.enabled;
  if (typeof r.limit === "number") out.limit = r.limit;
  return out;
}

const source: LayeredSettingsSource<MyConfig> = {
  agentDir, // Pi runtime agent home directory
  cwd, // directory whose trust policy you evaluated
  filename: "my-extension.json",
  sanitize,
  warnLabel: "my-extension",
};

const globalConfig = loadGlobalSettings(source);
// Only after your own trust and directory policy authorizes project access:
const config = loadLayeredSettings(source, true);
const projectConfig = loadProjectSettings(source, true);
```

`loadGlobalSettings` reads only the global layer.
`loadProjectSettings` reads only the project layer after explicit authorization.
`loadLayeredSettings` merges them with project values winning when authorized; without the second argument, it returns only global values.
All return `Partial<T>` (all fields optional), so apply your defaults after the call.
Missing files are silent; malformed files in an authorized layer warn and fall back to `{}` for that layer.

#### Extensions that append to the system prompt

If your extension appends to the system prompt from a `before_agent_start` handler, your parent-session block does **not** ride into child sessions.
A child inherits only the stable part of the parent's prompt — everything Pi assembled ahead of the skills catalogue, and ahead of `<project_context>` too for a child running in its own workspace — so anything appended after that is dropped.
See [What a child inherits from the parent's prompt](./docs/configuration.md#what-a-child-inherits-from-the-parents-prompt) for the full layer breakdown.

This is usually invisible to you, because your handler runs in the child too: a child binds the parent's extension set, and its turn loop fires `before_agent_start` the same way the parent's does.
An unconditional appender therefore writes a fresh block built for the child's own session — which is what you want, since the parent's copy named the parent's directory, model, and session.

Two cases need care:

- A handler gated on something a child lacks — an interactive UI, a terminal, or state your extension cached at `session_start` — appends nothing in the child.
  That child now carries no block at all, where previously it inherited one built for the parent.
  If your guidance applies to children, make the handler unconditional or derive its inputs from the event context rather than from cached session state.
- An extension excluded from children through [`excludedExtensionPackages`](./docs/configuration.md#excluding-package-extensions-from-children) contributes nothing to a child by design, and no longer leaks its parent-session block in either.

Extensions that _shape_ the prompt at the provider boundary rather than appending to it are unaffected — the region they rewrite is the identity a child inherits verbatim.

An extension that states something **per session** — which tools this session may call, which skills it loaded — should append it rather than edit the inherited identity, even when Pi wrote its own copy up there.
Editing that region rewrites bytes the child inherited from its parent, which ends the prefix the two share ([#890](https://github.com/gotgenes/pi-packages/issues/890)).
Pi's own `<tools>` and `<rules>` sections are the exception: they describe one session's tools, so a child drops its parent's copies, and a per-session tool statement belongs after `<cwd>` ([ADR 0011](./docs/decisions/0011-tool-surface-sections-are-session-resolved.md)).

## Privacy and safety

This fork does not install or require a third-party permission system.
Agent `tools:` frontmatter provides the capability allowlist, children inherit the parent's project-trust decision, and `excludedExtensionPackages` can keep selected parent packages out of child sessions.
Review the resulting child tool set whenever an exclusion is used: an excluded extension contributes no tools, which can leave a child less restricted or less capable than intended.
Lifecycle events remain available for reviewed, user-owned policy extensions.

Children inherit the parent's skills and extensions by default, and the parent's [project-trust decision](./docs/configuration.md#project-trust-in-child-sessions): a child of an untrusted parent loads none of the project's own extensions, skills, or settings.
Package-level extension opt-outs live in the [`excludedExtensionPackages`](./docs/configuration.md#excluding-package-extensions-from-children) setting.

## Limitations

### Worktree Isolation

Worktree isolation is not included in this fork, and no companion package is required.
The `WorkspaceProvider` seam remains available for a reviewed, user-owned provider that needs an isolated working directory.

### Scope and non-goals

**Purpose.**
A minimal, in-process subagent core.
It spawns a child session derived from the parent, runs the turn loop, streams and collects the result, gates concurrency, supports resume, and publishes its lifecycle.
Everything else is a consumer.

**In scope.**
Defects in the surfaces the core already owns, completeness of the public lifecycle-event contract, and internal work toward the minimal-core target.
Anything attaching to the core either subscribes to a lifecycle event, or registers a provider if it must return a value the core consumes — see [ADR-0002](./docs/decisions/0002-extensions-on-a-minimal-core.md).

**Non-goals.**

- _Capability the fork deliberately left behind._
  Scheduling, cross-extension RPC, model-scope enforcement, and a built-in tool denylist belong to upstream — see [Relationship to upstream](#relationship-to-upstream).
- _Policy about what a child may do._
  Capability allowlists belong to reviewed agent configuration and operator policy, not to an untrusted project file.
- _Widening a child's tool allowlist with **capability** tools on the agent's behalf._
  An agent's `tools:` frontmatter is the only thing that admits a capability tool, and no settings key may name one, because a settings-level list would hand a read-only `Explore` agent write-capable tools from a file its author never saw.
  The core does install its own protocol in every child — the `<active_agent>` tag, the parent-context prefix, and the `ask_parent` / `notify_parent` tools — none of which reaches the filesystem, the shell, or the network.
- _A global run-mode default._
  Foreground or background is a per-invocation argument and a per-agent frontmatter key; a global flip changes every existing agent file at once.
- _Provider seams with no consumer._
  A seam nobody supplies is a speculative abstraction that taxes every reader; the architecture may admit one without shipping it until a real consumer exists.

The [architecture doc](./docs/architecture/architecture.md#scope-and-non-goals) carries the full inventory, including the removed UI surfaces and the reasoning behind each.

**Where adjacent requests belong.**
Tool restriction and per-agent policy → reviewed agent `tools:` allowlists and operator-controlled policy.
Worktree isolation → a reviewed, user-owned `WorkspaceProvider`.
Timed dispatch, telemetry, and alternate UIs → a consumer over the lifecycle events and the typed service.
Upstream comparison and history → [`NOTICE.md`](./NOTICE.md) and [Comparison with upstream](./docs/comparison-with-upstream.md).

## Developing

Requires Node.js `22` or later, pnpm, GNU Make, Bash, Git, GNU coreutils/findutils, POSIX awk and Docker. CI uses Docker `29.10.2`. Container checks follow the [container check contract](./docs/container-checks.md).

```bash
make check  # Static checks, all tests, Markdown lint, ShellCheck and package checks
make lint   # Static checks, Markdown lint and ShellCheck
make test   # Unit, composition and project-policy tests
make build  # Public type check and package dry run
```

To load a local checkout for one run:

```bash
pnpm install --frozen-lockfile --ignore-scripts
pi -e ./src/index.ts
```

### Architecture

This extension is a minimal, composable core: it owns agent spawning, execution, and result retrieval, and exposes a typed `SubagentsService` plus lifecycle events that other extensions build on.

### Documentation

| Document                                                       | Contents                                                                                                       |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Configuration](./docs/configuration.md)                       | Default agent types, custom agent files and their frontmatter fields, and the `subagents.json` settings file   |
| [Architecture](./docs/architecture/architecture.md)            | Design principles, domain decomposition, module dependency flow, Mermaid diagrams, and the improvement roadmap |
| [Comparison with upstream](./docs/comparison-with-upstream.md) | Historical comparison of Gotgenes 16.2.1 and tintinweb 0.10.3; not the current Andornaut fork                  |

### Releasing

Set the new version in `package.json`, commit it to `main` and wait for its checks. Then push a tag named after the version, which publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers):

```bash
git tag -a v1.2.3 -m v1.2.3
git push origin v1.2.3
```

## License

[MIT](./LICENSE), by [tintinweb](https://github.com/tintinweb) and [Chris Lasher](https://github.com/gotgenes), whose packages this one is based on.

### Relationship to upstream

This package is a hardening fork of `@gotgenes/pi-subagents` 27.0.0, itself a hard fork of `tintinweb/pi-subagents`.
It preserves the minimal core, typed service API, and lifecycle events while adding fail-closed project-resource policy, bounded turns, bounded model text, and a standalone reproducible build.
It does not install upstream companion packages.

See [NOTICE.md](./NOTICE.md) for exact provenance and [Comparison with upstream](./docs/comparison-with-upstream.md) for the inherited architectural comparison.
