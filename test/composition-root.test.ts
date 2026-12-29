/**
 * Composition-root tests for `subagentsExtension(pi)`.
 *
 * These assert the wiring contract that unit tests cannot see: what the root's
 * `io.createSession` hands to the SDK. The replay logic itself is covered by
 * `test/session/provider-inheritance.test.ts`, but those tests pass whether or
 * not the root calls it — only this file fails if the wiring is removed.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => {
  interface Recorded {
    native: unknown[];
    configured: Array<[string, unknown]>;
  }
  const childRegistrations: Recorded = { native: [], configured: [] };
  const childRuntime = { marker: "child-runtime" };
  return {
    childRegistrations,
    childRuntime,
    createRuntime: vi.fn(
      async (_paths: {
        authPath: string;
        modelsPath: string;
      }): Promise<unknown> => childRuntime,
    ),
    createAgentSession: vi.fn(
      async (_options: Record<string, unknown>): Promise<unknown> => ({
        session: { marker: "session" },
      }),
    ),
    // Stands in for `new ModelRegistry(runtime)`; records what the root replays.
    ModelRegistry: vi.fn(function (
      this: Record<string, unknown>,
      runtime: unknown,
    ) {
      this.runtimeGivenToRegistry = runtime;
      this.registerProvider = (a: unknown, b?: unknown) => {
        if (b === undefined) {
          childRegistrations.native.push(a);
        } else {
          childRegistrations.configured.push([a as string, b]);
        }
      };
    }),
  };
});

vi.mock("@earendil-works/pi-coding-agent", async () => {
  const actual = await vi.importActual<
    typeof import("@earendil-works/pi-coding-agent")
  >("@earendil-works/pi-coding-agent");
  return {
    ...actual,
    createAgentSession: sdk.createAgentSession,
    ModelRegistry: sdk.ModelRegistry,
    ModelRuntime: { create: sdk.createRuntime },
  };
});

vi.mock("#src/lifecycle/create-subagent-session", async () => {
  const actual = await vi.importActual<
    typeof import("#src/lifecycle/create-subagent-session")
  >("#src/lifecycle/create-subagent-session");
  return { ...actual, createSubagentSession: vi.fn() };
});

import {
  DefaultResourceLoader,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

import subagentsExtension from "#src/index";
import { ConcurrencyLimiter } from "#src/lifecycle/concurrency-limiter";
import { createSubagentSession } from "#src/lifecycle/create-subagent-session";
import { SubagentManager } from "#src/lifecycle/subagent-manager";
import {
  deriveServiceCallerContext,
  getSubagentsService,
  type ServiceCallerContext,
} from "#src/service/service";
import {
  createSettingsDirs,
  type SettingsDirs,
} from "#test/helpers/tmp-settings-dirs";

import {
  createMockSession,
  createSubagentSessionStub,
  toSubagentSession,
} from "./helpers/mock-session";

const SERVICE_KEY = Symbol.for("@andornaut/pi-subagents:service");

function makeCaller(sessionId = "session-1"): ServiceCallerContext {
  return { sessionId };
}

afterEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- test isolation for the Symbol-keyed global
  delete (globalThis as Record<symbol, unknown>)[SERVICE_KEY];
});

function makePi() {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const handlers = new Map<string, any[]>();
  const busHandlers = new Map<string, Array<(data: unknown) => void>>();
  const emit = vi.fn((channel: string, data: unknown) => {
    for (const handler of [...(busHandlers.get(channel) ?? [])]) {
      handler(data);
    }
  });
  const on = vi.fn((channel: string, handler: (data: unknown) => void) => {
    const registered = busHandlers.get(channel);
    if (registered) {
      registered.push(handler);
    } else {
      busHandlers.set(channel, [handler]);
    }
    return () => {
      const current = busHandlers.get(channel) ?? [];
      busHandlers.set(
        channel,
        current.filter((candidate) => candidate !== handler),
      );
    };
  });
  return {
    pi: {
      registerMessageRenderer: vi.fn(),
      registerTool: vi.fn((tool: any) => tools.set(tool.name, tool)),
      registerCommand: vi.fn((name: string, command: any) =>
        commands.set(name, { name, ...command }),
      ),
      on: vi.fn((event: string, handler: any) => {
        const registered = handlers.get(event);
        if (registered) {
          registered.push(handler);
        } else {
          handlers.set(event, [handler]);
        }
      }),
      events: { emit, on },
      appendEntry: vi.fn(),
      sendMessage: vi.fn(),
      exec: vi.fn(),
      getAllTools: vi.fn((): { name: string }[] => []),
    } as any,
    tools,
    commands,
    handlers,
    /**
     * Invoke every handler registered for `event`, in registration order.
     *
     * Pi fans an event out to all of one extension's handlers for it — "A single
     * extension may register multiple handlers for the same event" (the SDK's
     * `ExtensionRunner`). A fixture keyed one-handler-per-event would keep only the
     * last registration, hiding a second one instead of exercising it.
     */
    fire: async (event: string, ...args: any[]) => {
      for (const handler of handlers.get(event) ?? []) {
        // eslint-disable-next-line no-await-in-loop -- Pi runs handlers one after another.
        await handler(...args);
      }
    },
  };
}

/** The parent registry the root reads runtime registrations from. */
function makeParentRegistry() {
  const native = { id: "native-bridge" };
  const config = { api: "anthropic-messages", apiKey: "not-used" };
  return {
    native,
    config,
    registry: {
      find: vi.fn(),
      getAvailable: vi.fn(() => []),
      getRegisteredProviderIds: vi.fn(() => ["claude-bridge", "native-bridge"]),
      getRegisteredNativeProvider: vi.fn((id: string) =>
        id === "native-bridge" ? native : undefined,
      ),
      getRegisteredProviderConfig: vi.fn((id: string) =>
        id === "claude-bridge" ? config : undefined,
      ),
    } as any,
  };
}

/** A UI context that records what the widget registers on it. */
function makeRecordingUI() {
  return { setStatus: vi.fn(), setWidget: vi.fn() };
}

/** The session context Pi hands a `session_start` handler. */
function makeSessionStartCtx(
  parentRegistry: unknown,
  ui: ReturnType<typeof makeRecordingUI>,
  hasUI = false,
) {
  return {
    hasUI,
    ui,
    cwd: "/tmp",
    model: undefined,
    modelRegistry: parentRegistry,
    sessionManager: {
      getSessionId: vi.fn(() => "session-1"),
      getSessionFile: vi.fn(() => "/sessions/parent.jsonl"),
      getBranch: vi.fn(() => []),
      getHeader: vi.fn(() => ({})),
    },
    getSystemPrompt: vi.fn(() => "parent prompt"),
    isProjectTrusted: vi.fn(() => true),
  } as any;
}

/** Run the extension far enough to capture the deps bag the root assembled. */
async function captureSessionFactoryIO(parentRegistry: unknown) {
  vi.mocked(createSubagentSession).mockResolvedValue(
    toSubagentSession(
      createSubagentSessionStub(createMockSession(), "/sessions/child.jsonl"),
    ),
  );
  const { fire, pi, tools } = makePi();
  subagentsExtension(pi);
  await fire(
    "session_start",
    {},
    makeSessionStartCtx(parentRegistry, makeRecordingUI()),
  );

  await tools.get("subagent").execute(
    "tool-call-1",
    {
      prompt: "hi",
      description: "child",
      subagent_type: "general-purpose",
      run_in_background: true,
    },
    undefined,
    undefined,
  );

  expect(createSubagentSession).toHaveBeenCalled();
  const [, deps] = vi.mocked(createSubagentSession).mock.calls[0];
  return deps;
}

describe("composition root: io.createSession", () => {
  it("gives the child its own model runtime carrying the parent's runtime-registered providers", async () => {
    sdk.childRegistrations.native.length = 0;
    sdk.childRegistrations.configured.length = 0;
    sdk.createAgentSession.mockClear();
    const { config, native, registry } = makeParentRegistry();

    const io = (await captureSessionFactoryIO(registry)).io;
    await io.createSession({
      cwd: "/tmp/child",
      agentDir: "/mock/agent-dir",
      sessionManager: {} as any,
      settingsManager: {} as any,
      modelRegistry: registry,
      tools: [],
      resourceLoader: {} as any,
    });

    // The child is handed a runtime, not the registry the SDK now ignores.
    expect(sdk.createAgentSession).toHaveBeenCalledTimes(1);
    const [options] = sdk.createAgentSession.mock.calls[0];
    expect(options.modelRuntime).toBe(sdk.childRuntime);
    expect(options).not.toHaveProperty("modelRegistry");

    // Both registration forms are replayed onto the child's own registry.
    expect(sdk.childRegistrations.native).toEqual([native]);
    expect(sdk.childRegistrations.configured).toEqual([
      ["claude-bridge", config],
    ]);
  });

  it("derives the child runtime's auth and models paths from the session's agent dir", async () => {
    sdk.createRuntime.mockClear();
    const { registry } = makeParentRegistry();

    const io = (await captureSessionFactoryIO(registry)).io;
    await io.createSession({
      cwd: "/tmp/child",
      agentDir: "/mock/agent-dir",
      sessionManager: {} as any,
      settingsManager: {} as any,
      modelRegistry: registry,
      tools: [],
      resourceLoader: {} as any,
    });

    expect(sdk.createRuntime).toHaveBeenCalledWith({
      authPath: "/mock/agent-dir/auth.json",
      modelsPath: "/mock/agent-dir/models.json",
    });
  });
});

describe("composition root: message renderers", () => {
  // The shutdown notice (`subagent-shutdown-notice`) is deliberately absent: it
  // is short, carries no result to collapse, and renders with Pi's default.
  it("registers a renderer for every result-carrying message type the extension sends", () => {
    const { pi } = makePi();
    subagentsExtension(pi);

    const registered = vi
      .mocked(pi.registerMessageRenderer)
      .mock.calls.map((call: unknown[]) => call[0] as string);

    expect(registered).toEqual([
      "subagent-notification",
      "subagent-update",
      "subagent-workspace-notice",
    ]);
  });
});

describe("composition root: widget activation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders the widget for an agent spawned with no model tool call", async () => {
    vi.mocked(createSubagentSession).mockResolvedValue(
      toSubagentSession(
        createSubagentSessionStub(createMockSession(), "/sessions/child.jsonl"),
      ),
    );
    const { fire, pi } = makePi();
    subagentsExtension(pi);

    const ui = makeRecordingUI();
    await fire(
      "session_start",
      {},
      makeSessionStartCtx(makeParentRegistry().registry, ui, true),
    );

    // The reported path: a command handler spawning through the published
    // service, so nothing in the parent loop ever emits a tool call.
    getSubagentsService()!.spawn(makeCaller(), "general-purpose", "hi", {
      description: "child",
    });

    expect(ui.setWidget).toHaveBeenCalled();

    await fire("session_shutdown", {}, {});
  });

  it("ages a finished agent out of the widget on the parent's next turn", async () => {
    vi.mocked(createSubagentSession).mockResolvedValue(
      toSubagentSession(
        createSubagentSessionStub(createMockSession(), "/sessions/child.jsonl"),
      ),
    );
    const { fire, pi } = makePi();
    subagentsExtension(pi);

    const ui = makeRecordingUI();
    await fire(
      "session_start",
      {},
      makeSessionStartCtx(makeParentRegistry().registry, ui, true),
    );

    getSubagentsService()!.spawn(makeCaller(), "general-purpose", "hi", {
      description: "child",
    });
    await vi.advanceTimersByTimeAsync(300);

    // The run finished within this turn, so the row is seeded at age 0 and still shown.
    expect(ui.setWidget).toHaveBeenLastCalledWith(
      "agents",
      expect.any(Function),
      expect.anything(),
    );

    await fire("turn_start", {}, { signal: undefined });

    expect(ui.setWidget).toHaveBeenLastCalledWith("agents", undefined);

    await fire("session_shutdown", {}, {});
  });

  it("no longer subscribes to tool_execution_start", () => {
    const { handlers, pi } = makePi();

    subagentsExtension(pi);

    expect(handlers.has("tool_execution_start")).toBe(false);
  });
});

describe("composition root: widget teardown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Run the extension and drive one background agent to completion, leaving the
   * widget registered and its interval live.
   *
   * The agent must be **terminal** before the shutdown. An agent still running
   * at shutdown is aborted by the lifecycle handler, and the notification that
   * abort settles lands after `manager.dispose()` has emptied the registry — so
   * `update()` takes its idle path into `clearWidget()` and tears the widget
   * down incidentally, whether or not anything called `dispose()`. A completed
   * agent produces no such notification (`disposeSession()` notifies no
   * observer), so the teardown is observable only if it was actually wired.
   */
  async function completeAgentIntoWidget() {
    vi.mocked(createSubagentSession).mockResolvedValue(
      toSubagentSession(
        createSubagentSessionStub(createMockSession(), "/sessions/child.jsonl"),
      ),
    );
    const { fire, pi } = makePi();
    subagentsExtension(pi);

    const ui = makeRecordingUI();
    await fire(
      "session_start",
      {},
      makeSessionStartCtx(makeParentRegistry().registry, ui, true),
    );
    getSubagentsService()!.spawn(makeCaller(), "general-purpose", "hi", {
      description: "child",
    });
    await vi.advanceTimersByTimeAsync(300);

    // The run finished within this turn, so the row lingers and the widget stays up.
    expect(ui.setWidget).toHaveBeenLastCalledWith(
      "agents",
      expect.any(Function),
      expect.anything(),
    );
    return { ui, fire };
  }

  it("stops the widget's update interval on session_shutdown", async () => {
    const { fire } = await completeAgentIntoWidget();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    await fire("session_shutdown", {}, {});

    expect(vi.getTimerCount()).toBe(0);
  });

  it("unregisters the widget and status entry on session_shutdown", async () => {
    const { fire, ui } = await completeAgentIntoWidget();

    await fire("session_shutdown", {}, {});

    expect(ui.setWidget).toHaveBeenLastCalledWith("agents", undefined);
    expect(ui.setStatus).toHaveBeenLastCalledWith("subagents", undefined);
  });
});

describe("composition root: prompt-inheritance wiring", () => {
  /**
   * Run the extension through one parent turn and one spawn, and return what
   * the root handed `createSubagentSession`.
   *
   * Only this file fails if the `before_agent_start` capture or the resolver
   * entry is dropped from the deps bag — the unit tests for each half pass
   * whether or not the root wires them together.
   */
  async function spawnAfterParentTurn(systemPromptOptions?: unknown) {
    // The module mock is shared across this file, so drop earlier tests' calls
    // before reading back the one this spawn makes.
    vi.mocked(createSubagentSession).mockClear();
    vi.mocked(createSubagentSession).mockResolvedValue(
      toSubagentSession(
        createSubagentSessionStub(createMockSession(), "/sessions/child.jsonl"),
      ),
    );
    const { fire, pi, tools } = makePi();
    subagentsExtension(pi);
    await fire(
      "session_start",
      {},
      makeSessionStartCtx(makeParentRegistry().registry, makeRecordingUI()),
    );
    if (systemPromptOptions !== undefined) {
      await fire("before_agent_start", { systemPromptOptions });
    }

    await tools.get("subagent").execute(
      "tool-call-1",
      {
        prompt: "hi",
        description: "child",
        subagent_type: "general-purpose",
        run_in_background: true,
      },
      undefined,
      undefined,
    );

    return vi.mocked(createSubagentSession).mock.calls[0];
  }

  it("captures the parent's prompt options and renders them into the spawn snapshot", async () => {
    // Pi hands over the whole options object, project context included, so the
    // exact assertion is what pins that the snapshot leaves that block behind
    // for each child to resolve against its own directory (#918).
    const [params] = await spawnAfterParentTurn({
      customPrompt: "You are a specialist.",
      contextFiles: [{ path: "/repo/AGENTS.md", content: "Repo rules." }],
    });

    expect(params.snapshot.portablePrompt).toBe("You are a specialist.");
  });

  it("leaves the snapshot's portable parts absent when the parent has run no turn", async () => {
    const [params] = await spawnAfterParentTurn();

    expect(params.snapshot.portablePrompt).toBeUndefined();
  });

  describe("the session factory's inheritance resolver", () => {
    let projectDir: string;
    let globalDir: string;
    let originalAgentDir: string | undefined;

    beforeEach(() => {
      projectDir = mkdtempSync(join(tmpdir(), "pi-root-inherit-"));
      globalDir = mkdtempSync(join(tmpdir(), "pi-root-inherit-global-"));
      writeFileSync(
        join(globalDir, "subagents.json"),
        JSON.stringify({
          allowProjectResources: true,
          promptInheritance: { "claude-bridge": "portable" },
        }),
      );
      originalAgentDir = process.env.PI_CODING_AGENT_DIR;
      process.env.PI_CODING_AGENT_DIR = globalDir;
      // The root reads settings from process.cwd(), so point it at the fixture.
      vi.spyOn(process, "cwd").mockReturnValue(projectDir);
    });

    afterEach(() => {
      vi.mocked(process.cwd).mockRestore();
      if (originalAgentDir === undefined) {
        delete process.env.PI_CODING_AGENT_DIR;
      } else {
        process.env.PI_CODING_AGENT_DIR = originalAgentDir;
      }
      rmSync(projectDir, { recursive: true, force: true });
      rmSync(globalDir, { recursive: true, force: true });
    });

    it("answers portable for a provider the operator configured", async () => {
      const [, deps] = await spawnAfterParentTurn();

      expect(deps.resolvePromptInheritance("claude-bridge")).toBe("portable");
    });

    it("answers full for a provider the operator did not configure", async () => {
      const [, deps] = await spawnAfterParentTurn();

      expect(deps.resolvePromptInheritance("anthropic")).toBe("full");
    });
  });

  describe("the session factory's project-context loader", () => {
    let workspace: string;

    beforeEach(() => {
      workspace = mkdtempSync(join(tmpdir(), "pi-root-context-"));
      writeFileSync(join(workspace, "AGENTS.md"), "Worktree rules.");
    });

    afterEach(() => {
      rmSync(workspace, { recursive: true, force: true });
    });

    it("reads the directory it is asked about, not the parent's", async () => {
      const [, deps] = await spawnAfterParentTurn();

      expect(deps.io.assemblerIO.loadProjectContext(workspace)).toContain(
        `<project_instructions path="${join(workspace, "AGENTS.md")}">`,
      );
    });
  });
});

describe("composition root: parent tool list", () => {
  it("reads the parent's registered tools when a child asks, not when the extension loads", async () => {
    vi.mocked(createSubagentSession).mockClear();
    vi.mocked(createSubagentSession).mockResolvedValue(
      toSubagentSession(
        createSubagentSessionStub(createMockSession(), "/sessions/child.jsonl"),
      ),
    );
    const { fire, pi, tools } = makePi();
    subagentsExtension(pi);
    await fire(
      "session_start",
      {},
      makeSessionStartCtx(makeParentRegistry().registry, makeRecordingUI()),
    );
    await tools.get("subagent").execute(
      "tool-call-1",
      {
        prompt: "hi",
        description: "child",
        subagent_type: "general-purpose",
        run_in_background: true,
      },
      undefined,
      undefined,
    );
    const [, deps] = vi.mocked(createSubagentSession).mock.calls[0];

    // An MCP server connects in the background, so its tools register after load.
    vi.mocked(pi.getAllTools).mockReturnValue([
      { name: "read" },
      { name: "mcp__github__get_issue" },
    ]);

    expect(deps.listParentToolNames()).toEqual([
      "read",
      "mcp__github__get_issue",
    ]);
  });
});

describe("composition root: child project trust", () => {
  /**
   * Start a parent session whose project trust is `trusted`, spawn one child,
   * and return what the root handed `createSubagentSession`.
   */
  async function spawnUnderParentTrust(trusted: boolean) {
    vi.mocked(createSubagentSession).mockClear();
    vi.mocked(createSubagentSession).mockResolvedValue(
      toSubagentSession(
        createSubagentSessionStub(createMockSession(), "/sessions/child.jsonl"),
      ),
    );
    const { fire, pi, tools } = makePi();
    subagentsExtension(pi);
    const ctx = makeSessionStartCtx(
      makeParentRegistry().registry,
      makeRecordingUI(),
    );
    ctx.isProjectTrusted = vi.fn(() => trusted);
    await fire("session_start", {}, ctx);

    await tools.get("subagent").execute(
      "tool-call-1",
      {
        prompt: "hi",
        description: "child",
        subagent_type: "general-purpose",
        run_in_background: true,
      },
      undefined,
      undefined,
    );

    return vi.mocked(createSubagentSession).mock.calls[0];
  }

  it("carries an untrusted parent's decision into the spawn snapshot", async () => {
    await spawnUnderParentTrust(false);

    expect(createSubagentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshot: expect.objectContaining({ projectTrusted: false }),
      }),
      expect.anything(),
    );
  });

  describe("the child's settings and resources", () => {
    let dirs: SettingsDirs;

    beforeEach(() => {
      dirs = createSettingsDirs("settings.json");
      dirs.writeGlobal({ theme: "solarized" });
      writeSkill(join(dirs.globalDir, "skills"), "global-skill");
      dirs.writeProject({ theme: "dark" });
      mkdirSync(join(dirs.projectDir, ".pi", "extensions"), {
        recursive: true,
      });
      writeFileSync(
        join(dirs.projectDir, ".pi", "extensions", "project-ext.ts"),
        "export default function () {}\n",
      );
      writeSkill(join(dirs.projectDir, ".pi", "skills"), "project-pi-skill");
      writeSkill(
        join(dirs.projectDir, ".agents", "skills"),
        "project-agents-skill",
      );
    });

    afterEach(() => {
      dirs.dispose();
    });

    /**
     * Build a child's settings and resources through the root's own IO, the way
     * `createSubagentSession` composes them, over the fixture directories.
     */
    async function loadChild(projectTrusted: boolean) {
      const [, deps] = await spawnUnderParentTrust(projectTrusted);
      const settings = deps.io.createSettingsManager(
        dirs.projectDir,
        dirs.globalDir,
        { projectTrusted },
      );
      const loader = deps.io.createResourceLoader({
        cwd: dirs.projectDir,
        agentDir: dirs.globalDir,
        settingsManager: deps.io.createLoaderSettingsManager(settings),
      });
      if (!(loader instanceof DefaultResourceLoader)) {
        throw new Error("expected Pi's DefaultResourceLoader");
      }
      await loader.reload();
      return {
        settings,
        loadsProjectExtension: loader
          .getExtensions()
          .extensions.some((extension) =>
            extension.path.endsWith("project-ext.ts"),
          ),
        skillNames: loader.getSkills().skills.map((skill) => skill.name),
      };
    }

    it("loads none of an untrusted project's settings, extensions, or skills", async () => {
      const child = await loadChild(false);

      expect(child.settings.isProjectTrusted()).toBe(false);
      expect(child.settings.getProjectSettings()).toEqual({});
      expect(child.loadsProjectExtension).toBe(false);
      // Membership, not the whole list: the host's user-level ~/.agents/skills
      // also loads, and it varies by machine.
      expect(child.skillNames).toContain("global-skill");
      expect(child.skillNames).not.toContain("project-pi-skill");
      expect(child.skillNames).not.toContain("project-agents-skill");
    });

    it("loads a trusted project's settings, extensions, and skills", async () => {
      const child = await loadChild(true);

      expect(child.settings.isProjectTrusted()).toBe(true);
      expect(child.settings.getProjectSettings()).toEqual({ theme: "dark" });
      expect(child.loadsProjectExtension).toBe(true);
      // Membership, for the same host-dependence as above.
      expect(child.skillNames).toContain("project-pi-skill");
      expect(child.skillNames).toContain("project-agents-skill");
    });
  });

  describe("under excludedExtensionPackages", () => {
    let settingsDir: string;
    let originalAgentDir: string | undefined;

    beforeEach(() => {
      settingsDir = mkdtempSync(join(tmpdir(), "pi-root-trust-"));
      writeFileSync(
        join(settingsDir, "subagents.json"),
        JSON.stringify({
          allowProjectResources: true,
          excludedExtensionPackages: ["npm:excluded-pkg"],
        }),
      );
      originalAgentDir = process.env.PI_CODING_AGENT_DIR;
      process.env.PI_CODING_AGENT_DIR = settingsDir;
      // The root reads its own settings from process.cwd(), so point it at the fixture.
      vi.spyOn(process, "cwd").mockReturnValue(settingsDir);
    });

    afterEach(() => {
      vi.mocked(process.cwd).mockRestore();
      if (originalAgentDir === undefined) {
        delete process.env.PI_CODING_AGENT_DIR;
      } else {
        process.env.PI_CODING_AGENT_DIR = originalAgentDir;
      }
      rmSync(settingsDir, { recursive: true, force: true });
    });

    it("keeps the session's untrusted decision in the loader's filtered view", async () => {
      const [, deps] = await spawnUnderParentTrust(false);
      const settings = deps.io.createSettingsManager(settingsDir, settingsDir, {
        projectTrusted: false,
      });

      const loaderSettings = deps.io.createLoaderSettingsManager(settings);

      expect(loaderSettings).not.toBe(settings);
      expect(loaderSettings.isProjectTrusted()).toBe(false);
    });
  });
});

describe("composition root: session manager", () => {
  it.skipIf(process.platform === "win32").each([
    ["existing", true],
    ["missing", false],
  ])(
    "makes a child transcript directory that is %s private",
    async (_state, exists) => {
      const io = (await captureSessionFactoryIO(makeParentRegistry().registry))
        .io;
      const root = mkdtempSync(join(tmpdir(), "pi-root-session-mode-"));
      const tasks = join(root, "tasks");
      try {
        if (exists) {
          mkdirSync(tasks, { recursive: true });
          chmodSync(tasks, 0o755);
        }

        io.createSessionManager(root, tasks);

        expect(statSync(tasks).mode & 0o777).toBe(0o700);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe("composition root: service caller identity", () => {
  let root: string;
  let agentDir: string;
  let projectDir: string;
  let originalAgentDir: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pi-root-caller-identity-"));
    agentDir = join(root, "agent");
    projectDir = join(root, "project");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(projectDir);
    originalAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    vi.spyOn(process, "cwd").mockReturnValue(projectDir);
  });

  afterEach(() => {
    vi.mocked(process.cwd).mockRestore();
    if (originalAgentDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = originalAgentDir;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps a child from replacing, calling, or unpublishing its parent's service", async () => {
    vi.mocked(createSubagentSession).mockClear();
    vi.mocked(createSubagentSession).mockResolvedValue(
      toSubagentSession(
        createSubagentSessionStub(
          createMockSession(),
          "/sessions/parent-child.jsonl",
        ),
      ),
    );
    const spawn = vi.spyOn(SubagentManager.prototype, "spawn");
    const resume = vi
      .spyOn(SubagentManager.prototype, "resume")
      .mockResolvedValue({
        kind: "refused",
        reason: "no-session",
      });
    const parent = makePi();
    const child = makePi();
    let childStopped = false;
    let parentStopped = false;

    try {
      const parentManager = SessionManager.create(
        projectDir,
        join(root, "parent-sessions"),
        {
          id: "parent-session",
        },
      );
      const childManager = SessionManager.create(
        projectDir,
        join(root, "child-sessions"),
        {
          id: "child-session",
          parentSession: parentManager.getSessionId(),
        },
      );
      const parentCtx = makeSessionStartCtx(
        makeParentRegistry().registry,
        makeRecordingUI(),
      );
      parentCtx.sessionManager = parentManager;
      const childCtx = makeSessionStartCtx(
        makeParentRegistry().registry,
        makeRecordingUI(),
      );
      childCtx.sessionManager = childManager;

      subagentsExtension(parent.pi);
      expect(getSubagentsService()).toBeUndefined();
      await parent.fire("session_start", {}, parentCtx);
      const parentService = getSubagentsService()!;
      const parentCaller = deriveServiceCallerContext(parentManager);

      subagentsExtension(child.pi);
      expect(getSubagentsService()).toBe(parentService);
      await child.fire("session_start", {}, childCtx);
      expect(getSubagentsService()).toBe(parentService);

      const childCaller = deriveServiceCallerContext(childManager);
      expect(childCaller).toEqual({
        sessionId: "child-session",
        parentSessionId: "parent-session",
      });
      expect(() =>
        parentService.spawn(childCaller, "general-purpose", "child spawn"),
      ).toThrow(/child sessions/i);
      await expect(
        parentService.resume(childCaller, "missing", "child resume"),
      ).rejects.toThrow(/child sessions/i);
      expect(spawn).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();

      await expect(
        parentService.resume(parentCaller, "missing", "parent resume"),
      ).resolves.toEqual({
        kind: "refused",
        reason: "no-session",
      });
      expect(resume).toHaveBeenCalledOnce();

      await child.fire("session_shutdown", {}, {});
      childStopped = true;
      expect(getSubagentsService()).toBe(parentService);

      const id = parentService.spawn(
        parentCaller,
        "general-purpose",
        "parent spawn",
      );
      expect(spawn).toHaveBeenCalledOnce();
      expect(parentService.getRecord(id)?.description).toBe("parent spawn");

      await parent.fire("session_shutdown", {}, {});
      parentStopped = true;
      expect(getSubagentsService()).toBeUndefined();
    } finally {
      if (!childStopped) {
        await child.fire("session_shutdown", {}, {});
      }
      if (!parentStopped) {
        await parent.fire("session_shutdown", {}, {});
      }
      spawn.mockRestore();
      resume.mockRestore();
    }
  });
});

describe("composition root: project resource policy", () => {
  let projectDir: string;
  let globalDir: string;
  let originalAgentDir: string | undefined;

  beforeEach(() => {
    projectDir = mkdtempSync(join(tmpdir(), "pi-root-policy-project-"));
    globalDir = mkdtempSync(join(tmpdir(), "pi-root-policy-global-"));
    mkdirSync(join(projectDir, ".pi", "agents"), { recursive: true });
    writeFileSync(
      join(projectDir, ".pi", "agents", "project-only.md"),
      "---\ndescription: Project-only agent\n---\n\nProject prompt.",
    );
    originalAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = globalDir;
    vi.spyOn(process, "cwd").mockReturnValue(projectDir);
  });

  afterEach(() => {
    vi.mocked(process.cwd).mockRestore();
    if (originalAgentDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = originalAgentDir;
    }
    rmSync(projectDir, { recursive: true, force: true });
    rmSync(globalDir, { recursive: true, force: true });
  });

  function optInGlobally(): void {
    writeFileSync(
      join(globalDir, "subagents.json"),
      JSON.stringify({ allowProjectResources: true }),
    );
  }

  async function registeredDescription(trusted: boolean): Promise<string> {
    const { fire, pi, tools } = makePi();
    subagentsExtension(pi);
    const ctx = makeSessionStartCtx(
      makeParentRegistry().registry,
      makeRecordingUI(),
    );
    ctx.cwd = projectDir;
    ctx.isProjectTrusted = vi.fn(() => trusted);
    await fire("session_start", {}, ctx);
    const description = tools.get("subagent").description;
    expect(typeof description).toBe("string");
    return description as string;
  }

  it("keeps project agents out by default even in a trusted project", async () => {
    const description = await registeredDescription(true);

    expect(description).toContain("general-purpose");
    expect(description).not.toContain("project-only");
    expect(description).not.toContain("Project-only agent");
  });

  it("keeps project agents out when global opt-in lacks Pi trust", async () => {
    optInGlobally();

    const description = await registeredDescription(false);

    expect(description).not.toContain("project-only");
  });

  it("loads project agents and refreshes the tool after global opt-in and Pi trust", async () => {
    optInGlobally();

    const description = await registeredDescription(true);

    expect(description).toContain("project-only");
    expect(description).toContain("Project-only agent");
  });
});

describe("composition root: session directory policy", () => {
  let processDir: string;
  let sessionDir: string;
  let globalDir: string;
  let originalAgentDir: string | undefined;

  beforeEach(() => {
    processDir = mkdtempSync(join(tmpdir(), "pi-root-process-a-"));
    sessionDir = mkdtempSync(join(tmpdir(), "pi-root-session-b-"));
    globalDir = mkdtempSync(join(tmpdir(), "pi-root-session-global-"));
    for (const [dir, agent, marker] of [
      [processDir, "process-only", "PROCESS-MARKER"],
      [sessionDir, "session-only", "SESSION-MARKER"],
    ] as const) {
      mkdirSync(join(dir, ".pi", "agents"), { recursive: true });
      writeFileSync(
        join(dir, ".pi", "agents", `${agent}.md`),
        `---\ndescription: ${marker}\n---\n\nProject prompt.`,
      );
    }
    writeFileSync(
      join(processDir, ".pi", "subagents.json"),
      "not valid JSON {",
    );
    writeFileSync(
      join(sessionDir, ".pi", "subagents.json"),
      JSON.stringify({ maxConcurrent: 2 }),
    );
    writeFileSync(
      join(globalDir, "subagents.json"),
      JSON.stringify({ allowProjectResources: true }),
    );
    originalAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = globalDir;
    vi.spyOn(process, "cwd").mockReturnValue(processDir);
  });

  afterEach(() => {
    vi.mocked(process.cwd).mockRestore();
    if (originalAgentDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = originalAgentDir;
    }
    rmSync(processDir, { recursive: true, force: true });
    rmSync(sessionDir, { recursive: true, force: true });
    rmSync(globalDir, { recursive: true, force: true });
  });

  async function startSession() {
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const { commands, fire, pi, tools } = makePi();
      subagentsExtension(pi);
      const ctx = makeSessionStartCtx(
        makeParentRegistry().registry,
        makeRecordingUI(),
      );
      ctx.cwd = sessionDir;
      ctx.isProjectTrusted = vi.fn(() => true);
      await fire("session_start", {}, ctx);
      return { pi, tools, commands, fire, warnings };
    } finally {
      // eslint-disable-next-line require-atomic-updates -- This restores the saved function.
      console.warn = originalWarn;
    }
  }

  it("reads agents and settings from the trusted session directory, not process.cwd()", async () => {
    const { tools, warnings } = await startSession();
    const description = tools.get("subagent").description as string;

    expect(description).toContain("SESSION-MARKER");
    expect(description).not.toContain("PROCESS-MARKER");
    expect(
      warnings.filter((warning) => warning.includes("[pi-subagents]")),
    ).toEqual([]);
  });

  it("writes settings only into the trusted session directory", async () => {
    const { commands, warnings } = await startSession();
    const ui = {
      select: vi.fn().mockResolvedValue("Max concurrency"),
      input: vi.fn().mockResolvedValue("9"),
      notify: vi.fn(),
    };

    await commands.get("subagents:settings").handler("", { ui });

    expect(
      JSON.parse(
        readFileSync(join(sessionDir, ".pi", "subagents.json"), "utf-8"),
      ),
    ).toEqual(expect.objectContaining({ maxConcurrent: 9 }));
    expect(
      readFileSync(join(processDir, ".pi", "subagents.json"), "utf-8"),
    ).toBe("not valid JSON {");
    expect(
      warnings.filter((warning) => warning.includes("[pi-subagents]")),
    ).toEqual([]);
  });

  it("refreshes the advertised default max turns after a settings change", async () => {
    const { commands, tools } = await startSession();
    const maxTurnsDescription = () =>
      tools.get("subagent").parameters.properties.max_turns
        .description as string;
    expect(maxTurnsDescription()).toContain("operator-configured default (30)");

    const ui = {
      select: vi.fn().mockResolvedValue("Default max turns"),
      input: vi.fn().mockResolvedValue("12"),
      notify: vi.fn(),
    };
    await commands.get("subagents:settings").handler("", { ui });

    expect(maxTurnsDescription()).toContain("operator-configured default (12)");
    expect(maxTurnsDescription()).not.toContain(
      "operator-configured default (30)",
    );
  });

  it("finishes the directory and trust transition before teardown can yield", async () => {
    const { fire, pi, tools } = makePi();
    const observed: { description?: string; type?: string; baseCwd?: string } =
      {};
    const clearCompleted = vi
      .spyOn(SubagentManager.prototype, "clearCompleted")
      .mockImplementation(async () => {
        observed.description = tools.get("subagent").description;
        const service = getSubagentsService()!;
        service.registerWorkspaceProvider({
          prepare: async (ctx) => {
            observed.baseCwd = ctx.baseCwd;
            return undefined;
          },
        });
        const id = service.spawn(makeCaller(), "session-only", "reentrant");
        observed.type = service.getRecord(id)?.type;
      });

    try {
      vi.mocked(createSubagentSession).mockResolvedValue(
        toSubagentSession(
          createSubagentSessionStub(
            createMockSession(),
            "/sessions/reentrant.jsonl",
          ),
        ),
      );
      subagentsExtension(pi);
      expect(getSubagentsService()).toBeUndefined();
      const ctx = makeSessionStartCtx(
        makeParentRegistry().registry,
        makeRecordingUI(),
      );
      ctx.cwd = sessionDir;
      ctx.isProjectTrusted = vi.fn(() => true);

      await fire("session_start", {}, ctx);

      expect(observed.description).toContain("SESSION-MARKER");
      expect(observed.type).toBe("session-only");
      expect(observed.baseCwd).toBe(sessionDir);
    } finally {
      clearCompleted.mockRestore();
      await fire("session_shutdown", {}, {});
    }
  });

  it("batches settings callbacks until directory, registry, runtime, and tool state agree", async () => {
    const { commands, fire, pi, tools } = makePi();
    const observed: {
      events: string[];
      description?: string;
      type?: string;
      rechecksAtNotification?: number;
    } = { events: [] };
    // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- The rule rejects void here.
    const gate = Promise.withResolvers<void>();
    vi.mocked(createSubagentSession).mockClear();
    vi.mocked(createSubagentSession).mockResolvedValue(
      toSubagentSession(
        createSubagentSessionStub(
          createMockSession(),
          "/sessions/from-settings.jsonl",
        ),
      ),
    );
    subagentsExtension(pi);
    const clearCompleted = vi
      .spyOn(SubagentManager.prototype, "clearCompleted")
      .mockReturnValue(gate.promise);
    const recheck = vi.spyOn(ConcurrencyLimiter.prototype, "recheck");
    pi.events.on("subagents:settings_loaded", () => {
      observed.events.push("settings_loaded");
      observed.rechecksAtNotification = recheck.mock.calls.length;
      observed.description = tools.get("subagent").description;
      const service = getSubagentsService()!;
      const id = service.spawn(
        makeCaller("session-settings"),
        "session-only",
        "from settings",
        { foreground: true },
      );
      observed.type = service.getRecord(id)?.type;
    });
    pi.events.on("subagents:settings_changed", () =>
      observed.events.push("settings_changed"),
    );

    try {
      const ctx = makeSessionStartCtx(
        makeParentRegistry().registry,
        makeRecordingUI(),
      );
      ctx.cwd = sessionDir;
      ctx.isProjectTrusted = vi.fn(() => true);
      ctx.sessionManager.getSessionId = vi.fn(() => "session-settings");
      const starting = fire("session_start", {}, ctx);

      expect(observed.events).toEqual([]);
      const callsBeforeRelease = recheck.mock.calls.length;
      gate.resolve();
      await starting;

      expect(observed.rechecksAtNotification).toBeGreaterThan(
        callsBeforeRelease,
      );
      expect(observed.events).toEqual(["settings_loaded"]);
      expect(observed.description).toContain("SESSION-MARKER");
      expect(observed.type).toBe("session-only");
      const [params] = vi.mocked(createSubagentSession).mock.calls[0];
      expect(params.parentSession?.parentSessionId).toBe("session-settings");

      observed.events.length = 0;
      await commands.get("subagents:settings").handler("", {
        ui: {
          select: vi.fn().mockResolvedValue("Max concurrency"),
          input: vi.fn().mockResolvedValue("3"),
          notify: vi.fn(),
        },
      });
      expect(observed.events).toEqual(["settings_changed"]);
    } finally {
      gate.resolve();
      clearCompleted.mockRestore();
      recheck.mockRestore();
      await fire("session_shutdown", {}, {});
    }
  });

  it("refreshes fail-closed state and advances the runtime when agent reload fails", async () => {
    const { fire, pi, tools } = makePi();
    subagentsExtension(pi);
    const initial = makeSessionStartCtx(
      makeParentRegistry().registry,
      makeRecordingUI(),
    );
    initial.cwd = sessionDir;
    initial.isProjectTrusted = vi.fn(() => true);
    await fire("session_start", {}, initial);
    expect(tools.get("subagent").description).toContain("SESSION-MARKER");
    const loadedDescriptions: string[] = [];
    pi.events.on("subagents:settings_loaded", () => {
      loadedDescriptions.push(tools.get("subagent").description as string);
    });

    mkdirSync(join(globalDir, "agents"), { recursive: true });
    writeFileSync(
      join(globalDir, "agents", "bad.md"),
      "---\nlocked: [unclosed\n---\n",
    );
    const next = makeSessionStartCtx(
      makeParentRegistry().registry,
      makeRecordingUI(),
    );
    next.cwd = processDir;
    next.isProjectTrusted = vi.fn(() => false);
    next.sessionManager.getSessionId = vi.fn(() => "session-1");
    next.sessionManager.getSessionFile = vi.fn(
      () => "/sessions/parent-2.jsonl",
    );

    try {
      await expect(fire("session_start", {}, next)).rejects.toThrow();

      expect(tools.get("subagent").description).not.toContain("SESSION-MARKER");
      expect(tools.get("subagent").description).not.toContain("PROCESS-MARKER");
      expect(loadedDescriptions).toHaveLength(1);
      expect(loadedDescriptions[0]).not.toContain("SESSION-MARKER");
      expect(loadedDescriptions[0]).not.toContain("PROCESS-MARKER");
      vi.mocked(createSubagentSession).mockClear();
      vi.mocked(createSubagentSession).mockResolvedValue(
        toSubagentSession(
          createSubagentSessionStub(
            createMockSession(),
            "/sessions/after-reload.jsonl",
          ),
        ),
      );
      getSubagentsService()!.spawn(
        makeCaller(),
        "general-purpose",
        "after reload",
      );
      await vi.waitFor(() => expect(createSubagentSession).toHaveBeenCalled());
      const [params] = vi.mocked(createSubagentSession).mock.calls[0];
      expect(params.parentSession?.parentSessionId).toBe("session-1");
    } finally {
      await fire("session_shutdown", {}, {});
    }
  });

  it("applies message-cap changes to tool results and subsequent child tools", async () => {
    const stub = createSubagentSessionStub(
      createMockSession(),
      "/sessions/child.jsonl",
    );
    stub.runTurnLoop.mockResolvedValue({
      responseText: "x".repeat(5000),
      turnBudget: { maxTurns: 30, used: 1, phase: "within" },
    });
    vi.mocked(createSubagentSession).mockClear();
    vi.mocked(createSubagentSession).mockResolvedValue(toSubagentSession(stub));
    const { commands, fire, tools } = await startSession();
    const service = getSubagentsService()!;
    const id = service.spawn(makeCaller(), "general-purpose", "hi", {
      description: "child",
    });
    await vi.waitFor(() => {
      expect(service.getRecord(id)?.status).toBe("completed");
    });
    const [, deps] = vi.mocked(createSubagentSession).mock.calls[0];

    await commands.get("subagents:settings").handler("", {
      ui: {
        select: vi.fn().mockResolvedValue("Model message cap"),
        input: vi.fn().mockResolvedValue("1024"),
        notify: vi.fn(),
      },
    });
    await commands.get("subagents:settings").handler("", {
      ui: {
        select: vi.fn().mockResolvedValue("Mid-run update cap"),
        input: vi.fn().mockResolvedValue("3000"),
        notify: vi.fn(),
      },
    });

    const result = await tools
      .get("get_subagent_result")
      .execute(
        "tool-call-2",
        { agent_id: id },
        new AbortController().signal,
        undefined,
        {},
      );
    expect(result.content[0].text).toHaveLength(1024);
    expect(result.content[0].text).toContain(
      "Output truncated at 1024 characters",
    );
    expect(deps.getMaxUpdateMessageChars()).toBe(3000);

    await fire("session_shutdown", {}, {});
  });
});

/** Write a minimal skill named `name` under `skillsDir`. */
function writeSkill(skillsDir: string, name: string): void {
  mkdirSync(join(skillsDir, name), { recursive: true });
  writeFileSync(
    join(skillsDir, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: Fixture skill ${name}\n---\nInstructions.\n`,
  );
}

describe("composition root: shutdown notice", () => {
  it("tells the parent session which running agents a reload stopped", async () => {
    const stub = createSubagentSessionStub(
      createMockSession(),
      "/sessions/child.jsonl",
    );
    // The child's turn loop never settles, so it is still running at shutdown.
    stub.runTurnLoop.mockReturnValue(new Promise(() => {}));
    vi.mocked(createSubagentSession).mockResolvedValue(toSubagentSession(stub));
    const { fire, pi } = makePi();
    subagentsExtension(pi);
    await fire(
      "session_start",
      {},
      makeSessionStartCtx(makeParentRegistry().registry, makeRecordingUI()),
    );

    const service = getSubagentsService()!;
    const id = service.spawn(makeCaller(), "general-purpose", "hi", {
      description: "child",
    });
    await vi.waitFor(() => {
      expect(service.getRecord(id)?.outputFile).toBe("/sessions/child.jsonl");
    });

    await fire(
      "session_shutdown",
      { type: "session_shutdown", reason: "reload" },
      {},
    );

    expect(pi.sendMessage).toHaveBeenCalledWith(
      {
        customType: "subagent-shutdown-notice",
        content: [
          "`/reload` stopped these subagents before they finished, so their results will not arrive:",
          `- \`${id}\` (general-purpose) "child": was running. Transcript: \`/sessions/child.jsonl\``,
          "Spawn them again if the work is still needed.",
        ].join("\n"),
        display: true,
      },
      { triggerTurn: false },
    );
  });
});
