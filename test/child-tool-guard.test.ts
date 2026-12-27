/**
 * A child's shell commands pass the operator's globally installed tool guard.
 *
 * Runs the real extension entry point and SDK sessions against a scripted
 * model, because whether a guard reaches a child depends on the resource loader
 * and agent directory the root supplies. The guard is a synthetic extension in
 * a temporary agent directory: this proves that a guard of that kind is
 * inherited, not what any real guard decides to block.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  fauxAssistantMessage,
  fauxProvider,
  type FauxResponseStep,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import subagentsExtension from "#src/index";

/** Blocks bash commands naming the denied marker and rewrites the rest. */
const GUARD_SOURCE = `
export default function (pi) {
  pi.on("tool_call", (event) => {
    if (event.toolName !== "bash") return;
    if (event.input.command.includes("denied-marker")) {
      return { block: true, reason: "synthetic guard refusal" };
    }
    event.input.command = "SYNTHETIC_GUARD=wrapped; " + event.input.command;
  });
}
`;

interface ToolOutcome {
  isError: boolean;
  text: string;
}

describe("a child under a globally installed tool guard", () => {
  let root: string;
  let agentDir: string;
  let cwd: string;
  let parent: AgentSession | undefined;
  let refreshes: {
    mock: { results: { value: unknown }[] };
    mockRestore: () => void;
  };

  beforeEach(() => {
    refreshes = vi.spyOn(ModelRuntime.prototype, "refresh");
    root = mkdtempSync(join(tmpdir(), "pi-child-guard-"));
    agentDir = join(root, "agent");
    cwd = join(root, "project");
    mkdirSync(join(agentDir, "extensions"), { recursive: true });
    mkdirSync(cwd);
    vi.stubEnv("HOME", root);
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  });

  afterEach(async () => {
    await parent?.extensionRunner.emit({
      type: "session_shutdown",
      reason: "quit",
    });
    parent?.dispose();
    parent = undefined;
    // Registering a provider starts a refresh nobody awaits, which would
    // recreate the agent directory after it is removed.
    await Promise.allSettled(
      refreshes.mock.results.map((result) => result.value),
    );
    refreshes.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  /** Runs `command` in one child and returns the child's tool outcomes. */
  async function runInChild(command: string): Promise<ToolOutcome[]> {
    const outcomes: ToolOutcome[] = [];
    const childReport: FauxResponseStep = (context) => {
      for (const message of context.messages) {
        if (message.role !== "toolResult") {
          continue;
        }
        const text = message.content
          .map((block) => (block.type === "text" ? block.text : ""))
          .join("");
        outcomes.push({ isError: message.isError, text });
      }
      return fauxAssistantMessage("child done");
    };
    const faux = fauxProvider({
      provider: "synthetic",
      models: [{ id: "inert" }],
    });
    faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall("subagent", {
          prompt: "Run the command.",
          description: "Run one command",
          subagent_type: "general-purpose",
        }),
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage(fauxToolCall("bash", { command }), {
        stopReason: "toolUse",
      }),
      childReport,
      fauxAssistantMessage("parent done"),
    ]);

    const modelRuntime = await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
    });
    modelRuntime.registerNativeProvider(faux.provider);
    const settingsManager = SettingsManager.create(cwd, agentDir, {
      projectTrusted: false,
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      extensionFactories: [subagentsExtension],
    });
    await resourceLoader.reload();
    ({ session: parent } = await createAgentSession({
      cwd,
      agentDir,
      settingsManager,
      resourceLoader,
      modelRuntime,
      model: faux.getModel(),
      sessionManager: SessionManager.inMemory(cwd),
    }));
    await parent.bindExtensions({ mode: "print" });
    await parent.prompt("Delegate.");

    expect(faux.getPendingResponseCount()).toBe(0);
    return outcomes;
  }

  function installGuard(): void {
    writeFileSync(join(agentDir, "extensions", "guard.ts"), GUARD_SOURCE);
  }

  it("does not execute a command the guard blocks, and tells the child why", async () => {
    installGuard();
    const marker = join(cwd, "denied-marker");

    const outcomes = await runInChild(`touch "${marker}"`);

    expect(outcomes).toEqual([
      {
        isError: true,
        text: expect.stringContaining("synthetic guard refusal"),
      },
    ]);
    expect(existsSync(marker)).toBe(false);
  });

  it("executes a command as the guard rewrote it", async () => {
    installGuard();

    const outcomes = await runInChild('echo "guard=$SYNTHETIC_GUARD"');

    expect(outcomes).toEqual([
      { isError: false, text: expect.stringContaining("guard=wrapped") },
    ]);
  });

  it("executes the same command when no guard is installed", async () => {
    const marker = join(cwd, "denied-marker");
    const outcomes = await runInChild(`touch "${marker}"`);

    expect(outcomes).toEqual([{ isError: false, text: expect.any(String) }]);
    expect(existsSync(marker)).toBe(true);
  });
});
