import type {
  AgentToolResult,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentTypeRegistry } from "#src/config/agent-types";
import { AgentTool } from "#src/tools/agent-tool";
import type { AgentDetails, Theme } from "#src/ui/display";
import {
  createToolDeps,
  createToolDepsWithDisabledBuiltInAgents,
  mockResumeRefusal,
  mockResumeStart,
} from "#test/helpers/make-deps";
import { createTestSubagent } from "#test/helpers/make-subagent";
import { textOf } from "#test/helpers/text-of";

function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    ui: { fake: true },
    ...overrides,
  } as unknown as ExtensionContext;
}

function makeTool(deps: ReturnType<typeof createToolDeps>) {
  return new AgentTool(
    deps.manager,
    deps.runtime,
    deps.settings,
    deps.registry,
    deps.agentDir,
  );
}

const renderTheme: Theme = {
  fg: (color, text) => `[${color}:${text}]`,
  bold: (text) => `**${text}**`,
};

function renderAgentToolResult(
  result: AgentToolResult<AgentDetails | undefined>,
  expanded: boolean,
  isPartial = false,
): string {
  const { renderResult } = makeTool(createToolDeps()).toToolDefinition();
  if (!renderResult) {
    throw new Error("subagent registers no renderResult");
  }
  // Bridge the SDK's full Theme and ToolRenderContext parameters: this renderer
  // reads only fg/bold and ignores context, so the test supplies a small theme and
  // undefined context through never casts.
  return renderResult(
    result,
    { expanded, isPartial },
    renderTheme as never,
    undefined as never,
  )
    .render(100)
    .join("\n");
}

async function execute(
  deps: ReturnType<typeof createToolDeps>,
  params: Record<string, unknown>,
  ctx?: ReturnType<typeof makeCtx>,
) {
  return makeTool(deps).execute(
    "tc-1",
    params,
    new AbortController().signal,
    vi.fn(),
    ctx ?? makeCtx(),
  );
}

describe("AgentTool", () => {
  it("returns tool definition with correct name and label", () => {
    const def = makeTool(createToolDeps()).toToolDefinition();
    expect(def.name).toBe("subagent");
    expect(def.label).toBe("Subagent");
  });

  it("includes promptSnippet", () => {
    const def = makeTool(createToolDeps()).toToolDefinition();
    expect(def.promptSnippet).toBe(
      "Launch a specialized subagent for complex, multi-step tasks.",
    );
  });

  it("describes max_turns validation and normalization", () => {
    const def = makeTool(createToolDeps()).toToolDefinition();
    const maxTurns = def.parameters.properties.max_turns;
    expect(maxTurns.minimum).toBe(1);
    expect(maxTurns.description).toContain(
      "Must be a finite integer greater than or equal to 1",
    );
    expect(maxTurns.description).toContain(
      "NaN, infinities, and fractional values are rejected",
    );
    expect(maxTurns.description).toContain(
      "Nonzero values below 2 normalize to 2",
    );
    expect(maxTurns.description).toContain("so 1 runs with 2");
    expect(maxTurns.description).toContain(
      "This tool does not accept zero; unlimited is set only in authorized subagent or operator configuration",
    );
  });

  it("derives type list from registry: includes default subagents in description", () => {
    const def = makeTool(createToolDeps()).toToolDefinition();
    // testRegistry loads default subagents: general-purpose, Explore, Plan
    expect(def.description).toContain(
      "- general-purpose: General-purpose subagent",
    );
    expect(def.description).toContain(
      "- Explore: Fast codebase exploration subagent",
    );
  });

  it("lists the built-in subagent guidelines in registry order", () => {
    const def = makeTool(createToolDeps()).toToolDefinition();
    const guidelines = [
      "- Use general-purpose for complex tasks that need file editing.",
      "- Use Explore for codebase searches and code understanding.",
      "- Use Plan for architecture and implementation planning.",
    ];
    for (const line of guidelines) {
      expect(def.description).toContain(line);
    }
    const positions = guidelines.map((line) => def.description.indexOf(line));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it.for(["Explore", "Plan", "general-purpose"])(
    "omits the type-list entry and guideline for a disabled built-in %s",
    (name) => {
      const def = makeTool(
        createToolDepsWithDisabledBuiltInAgents(name),
      ).toToolDefinition();
      expect(def.description).not.toContain(`- ${name}:`);
      expect(def.description).not.toContain(`- Use ${name} for `);
    },
  );

  describe("execution mode", () => {
    it("declares sequential execution so Pi runs a message's calls one at a time", () => {
      const def = makeTool(createToolDeps()).toToolDefinition();
      expect(def.executionMode).toBe("sequential");
    });

    it("tells the model that calls in a message with a subagent call run one at a time", () => {
      const def = makeTool(createToolDeps()).toToolDefinition();
      expect(def.description).toContain(
        "- Tool calls in a message that includes a subagent call run one at a time, so foreground " +
          "subagents never overlap. For parallel work, use run_in_background: true on each subagent.",
      );
      expect(def.description).not.toContain(
        "Foreground calls run sequentially",
      );
    });
  });

  it("calls registry.reload() on each execute", async () => {
    const deps = createToolDeps();
    const reloadSpy = vi.spyOn(deps.registry, "reload");
    await execute(deps, {
      prompt: "test",
      description: "test",
      subagent_type: "general-purpose",
    });
    expect(reloadSpy).toHaveBeenCalledOnce();
    reloadSpy.mockRestore();
  });
});

describe("AgentTool: result rendering", () => {
  const details: AgentDetails = {
    displayName: "Subagent",
    description: "test task",
    subagentType: "general-purpose",
    toolUses: 2,
    tokens: "",
    durationMs: 1000,
    status: "completed",
  };
  const result: AgentToolResult<AgentDetails | undefined> = {
    content: [{ type: "text", text: "first line\nsecond line" }],
    details,
  };

  it("renders plain result text when no details are attached", () => {
    const output = renderAgentToolResult(
      {
        content: [{ type: "text", text: "plain failure" }],
        details: undefined,
      },
      false,
    );

    expect(output).toBe("plain failure".padEnd(100));
  });

  it("uses details and includes result text when the result is expanded", () => {
    const output = renderAgentToolResult(result, true);

    expect(output).toContain("[success:\u2713]");
    expect(output).toContain("first line");
    expect(output).toContain("second line");
  });

  it("renders a partial result as running even when its details say completed", () => {
    const output = renderAgentToolResult(result, false, true);

    expect(output).toContain("thinking\u2026");
    expect(output).not.toContain("first line");
  });
});

describe("AgentTool — resume path", () => {
  // What the foreground door starts a resume with: the foreground mode, the tool
  // call's signal, and the claim that keeps the outcome it returns from being
  // announced. The background door passes the background mode and neither of
  // the others, so these options tell the doors apart.
  const foregroundStart = {
    background: false,
    signal: expect.any(AbortSignal),
    claimOutcome: true,
  };

  describe("refused", () => {
    it("names an id no record answers to", async () => {
      const deps = createToolDeps();
      mockResumeRefusal(deps, "unknown-agent");
      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "nonexistent",
      });
      expect(textOf(result)).toBe(
        'Subagent not found: "nonexistent". Records are cleared at session start/switch, so it ' +
          "may be from a previous session.",
      );
    });

    it("names a missing session without offering a cleanup story it cannot tell", async () => {
      const deps = createToolDeps();
      mockResumeRefusal(deps, "no-session");
      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });
      expect(textOf(result)).toBe(
        'Subagent "agent-1" has no active session to resume.',
      );
    });

    it("points a released-agent resume at get_subagent_result instead of resuming", async () => {
      const deps = createToolDeps();
      mockResumeRefusal(deps, "session-released");
      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });
      expect(textOf(result)).toBe(
        'Subagent "agent-1" had its session released after its retention window; resume is ' +
          "unavailable, but its result is still retrievable via get_subagent_result.",
      );
    });

    it("tells the parent to wait out a run that has not finished", async () => {
      const deps = createToolDeps();
      mockResumeRefusal(deps, "still-running");

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(textOf(result)).toBe(
        'Subagent "agent-1" is still running; wait for it to finish before resuming. ' +
          "Use steer_subagent to send it a message while it runs.",
      );
    });

    it("tells the parent a resume is already waiting for a slot", async () => {
      const deps = createToolDeps();
      mockResumeRefusal(deps, "resume-queued");

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(textOf(result)).toBe(
        'Subagent "agent-1" already has a resume waiting for a concurrency slot; wait for that run ' +
          "to finish before resuming it again (get_subagent_result with wait: true returns when it does).",
      );
    });

    it("names a torn-down workspace as the reason a resume cannot re-enter it", async () => {
      const deps = createToolDeps();
      mockResumeRefusal(deps, "workspace-disposed");

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(textOf(result)).toBe(
        'Subagent "agent-1" ran in an isolated workspace that no longer exists; resume is ' +
          "unavailable because the subagent would re-enter a directory that has been removed. " +
          "Spawn a new subagent instead; the subagent's result records where any work was saved.",
      );
    });
  });

  describe("accepted", () => {
    it("resumes an agent whose run never had a workspace", async () => {
      const deps = createToolDeps();
      const noWorkspace = createTestSubagent();
      await noWorkspace.run();
      deps.manager.getRecord = vi.fn().mockReturnValue(noWorkspace);
      mockResumeStart(deps, { result: "Resumed output." });

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(deps.manager.startResume).toHaveBeenCalledExactlyOnceWith(
        "agent-1",
        "continue",
        foregroundStart,
      );
      expect(textOf(result)).toContain("Resumed output.");
    });

    it("returns result text on successful resume", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps, { result: "Resumed output." });
      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });
      expect(textOf(result)).toContain("Resumed output.");
    });

    it("surfaces a follow-up question from a resumed child as answerable", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps, {
        id: "agent-9",
        result: "Thanks.",
        pendingQuestion: "And the fallback?",
        sessionReady: true,
      });

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(textOf(result)).toContain(
        "This subagent is waiting on an answer:",
      );
      expect(textOf(result)).toContain("And the fallback?");
      expect(textOf(result)).toContain('resume: "agent-9"');
    });

    it("reports a resumed child's question without a resume call once its session is gone", async () => {
      const deps = createToolDeps();
      const answered = mockResumeStart(deps, {
        id: "agent-9",
        result: "Thanks.",
        pendingQuestion: "And the fallback?",
        sessionReady: true,
      });
      await answered.releaseSession();

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(textOf(result)).toContain("And the fallback?");
      expect(textOf(result)).toContain(
        "its session was released after its retention window",
      );
      expect(textOf(result)).not.toContain("resume:");
    });

    it("reports the updates a resumed child sent while the parent was blocked", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps, {
        id: "agent-9",
        runUpdates: ["The bug is in the retry wrapper."],
      });

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(textOf(result)).toContain(
        "Updates this subagent sent while it worked:",
      );
      expect(textOf(result)).toContain("The bug is in the retry wrapper.");
    });

    it("names where a teardown saved the work of a resumed child", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps, {
        id: "agent-9",
        status: "error",
        error: "resume exploded",
        workspaceNotice: "\n\n---\nChanges saved to branch `pi-agent-9`.",
      });

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(textOf(result)).toContain("Changes saved to branch `pi-agent-9`.");
    });

    it("names an abort on the resume return, which previously reported nothing", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps, { status: "aborted", result: "Half of it" });

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(textOf(result)).toContain(
        "aborted \u2014 turn limit reached, output may be incomplete",
      );
      expect(textOf(result)).toContain("Half of it");
    });

    it("claims the outcome as it resumes, so the resume is never announced", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps, { result: "Resumed output." });

      await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      // The claim is the manager's to take: it passes it into the resume, whose
      // run is claimed at creation.
      expect(deps.manager.startResume).toHaveBeenCalledWith(
        "agent-1",
        "continue",
        foregroundStart,
      );
    });

    it("returns only once the resumed run settles", async () => {
      const deps = createToolDeps();
      const record = mockResumeStart(deps, { result: "Resumed output." });
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- The rule rejects void here.
      const run = Promise.withResolvers<void>();
      vi.spyOn(record, "promise", "get").mockReturnValue(run.promise);
      let returned = false;

      const pending = execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      }).then((result) => {
        returned = true;
        return result;
      });
      // A macrotask outlasts every microtask a door that did not wait would settle in.
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      expect(returned).toBe(false);

      run.resolve();
      expect(textOf(await pending)).toContain("Resumed output.");
    });

    it("reports a resumed run that failed as the error it carries", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps, { status: "error", error: "resume exploded" });

      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });

      expect(textOf(result)).toContain("resume exploded");
    });

    it("marks the resumed record consumed (resume-return delivery edge)", async () => {
      const deps = createToolDeps();
      const resumed = mockResumeStart(deps, { result: "Resumed output." });
      await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });
      expect(resumed.consumed).toBe(true);
    });

    it("names the agent ID in the resumed result text", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps, { result: "Resumed output." });
      const result = await execute(deps, {
        prompt: "continue",
        description: "resume",
        subagent_type: "general-purpose",
        resume: "agent-1",
      });
      expect(textOf(result)).toContain("Subagent ID: agent-1");
    });
  });

  describe("inline progress of a foreground resume", () => {
    const foregroundResume = {
      prompt: "continue",
      description: "resume",
      subagent_type: "general-purpose",
      resume: "agent-1",
    };

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Start a foreground resume whose run stays in flight until `finish` is called. */
    function startPendingResume() {
      const deps = createToolDeps();
      const record = mockResumeStart(deps, {
        status: "running",
        completedAt: undefined,
        toolUses: 5,
      });
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- The rule rejects void here.
      const run = Promise.withResolvers<void>();
      vi.spyOn(record, "promise", "get").mockReturnValue(run.promise);
      const onUpdate = vi.fn();
      const pending = makeTool(deps).execute(
        "tc-1",
        foregroundResume,
        new AbortController().signal,
        onUpdate,
        makeCtx(),
      );
      return { onUpdate, pending, finish: () => run.resolve() };
    }

    it("streams the resumed record's progress while its run is in flight", async () => {
      const { finish, onUpdate, pending } = startPendingResume();

      await vi.advanceTimersByTimeAsync(80);

      // Partial match: the streamed details also carry the call's presentation and a spinner frame.
      expect(onUpdate).toHaveBeenLastCalledWith({
        content: [{ type: "text", text: "5 tool uses..." }],
        details: expect.objectContaining({
          status: "running",
          toolUses: 5,
          durationMs: 80,
        }),
      });
      finish();
      await pending;
    });

    it("stops streaming once the resumed run returns", async () => {
      const { finish, onUpdate, pending } = startPendingResume();
      finish();
      await pending;

      onUpdate.mockClear();
      await vi.advanceTimersByTimeAsync(400);

      expect(onUpdate).not.toHaveBeenCalled();
    });

    it("streams nothing for a resume that was refused", async () => {
      const deps = createToolDeps();
      mockResumeRefusal(deps, "still-running");
      const onUpdate = vi.fn();

      await makeTool(deps).execute(
        "tc-1",
        foregroundResume,
        new AbortController().signal,
        onUpdate,
        makeCtx(),
      );
      await vi.advanceTimersByTimeAsync(400);

      expect(onUpdate).not.toHaveBeenCalled();
    });
  });

  describe("background resume", () => {
    const backgroundResume = {
      prompt: "continue",
      description: "answer",
      subagent_type: "general-purpose",
      resume: "agent-1",
      run_in_background: true,
    };

    it("starts the resume in the background without waiting for it, unclaimed and with no signal", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps);

      await execute(deps, backgroundResume);

      expect(deps.manager.startResume).toHaveBeenCalledExactlyOnceWith(
        "agent-1",
        "continue",
        { background: true },
      );
    });

    it("returns the background launch message for the resumed agent", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps);

      const result = await execute(deps, backgroundResume);

      expect(textOf(result)).toBe(
        "Subagent resumed in background.\n" +
          "Subagent ID: agent-1\n" +
          "Type: Subagent\n" +
          "Description: answer\n" +
          "\nYou will be notified when this subagent completes.\n" +
          "Use get_subagent_result to retrieve results, or steer_subagent to send it messages.\n" +
          "Do not duplicate this subagent's work.",
      );
      expect(result.details).toMatchObject({
        status: "background",
        agentId: "agent-1",
      });
    });

    it("says the resume is queued, with its position, when it waits for a slot", async () => {
      const deps = createToolDeps();
      mockResumeStart(deps, { status: "queued" });

      const result = await execute(deps, backgroundResume);

      expect(textOf(result)).toBe(
        "Subagent resume queued in background.\n" +
          "Subagent ID: agent-1\n" +
          "Type: Subagent\n" +
          "Description: answer\n" +
          "Position: queued (max 4 concurrent)\n" +
          "\nYou will be notified when this subagent completes.\n" +
          "Use get_subagent_result to retrieve results, or steer_subagent to send it messages.\n" +
          "Do not duplicate this subagent's work.",
      );
    });

    it("leaves the resumed outcome uncollected, for the completion notice to deliver", async () => {
      const deps = createToolDeps();
      const record = mockResumeStart(deps);

      await execute(deps, backgroundResume);

      expect(record.consumed).toBe(false);
    });

    it.for(["unknown-agent", "still-running", "resume-queued"] as const)(
      "words a %s refusal the way the foreground resume does",
      async (reason) => {
        const foreground = createToolDeps();
        mockResumeRefusal(foreground, reason);
        const background = createToolDeps();
        mockResumeRefusal(background, reason);

        const expected = await execute(foreground, {
          ...backgroundResume,
          run_in_background: undefined,
        });
        const result = await execute(background, backgroundResume);

        expect(textOf(result)).toBe(textOf(expected));
      },
    );

    it("resumes in the foreground when the call says run_in_background: false", async () => {
      const deps = createToolDeps();

      await execute(deps, { ...backgroundResume, run_in_background: false });

      expect(deps.manager.startResume).toHaveBeenCalledExactlyOnceWith(
        "agent-1",
        "continue",
        foregroundStart,
      );
    });

    it("ignores an agent file's run_in_background default, resuming in the foreground", async () => {
      const deps = createToolDeps({
        registry: new AgentTypeRegistry(
          () =>
            new Map([
              [
                "watcher",
                {
                  name: "watcher",
                  description: "background by default",
                  promptMode: "append" as const,
                  systemPrompt: "",
                  runInBackground: true,
                },
              ],
            ]),
        ),
      });

      await execute(deps, {
        ...backgroundResume,
        subagent_type: "watcher",
        run_in_background: undefined,
      });

      expect(deps.manager.startResume).toHaveBeenCalledExactlyOnceWith(
        "agent-1",
        "continue",
        foregroundStart,
      );
    });
  });
});

describe("AgentTool — model resolution error", () => {
  it("returns error when model resolution fails", async () => {
    const deps = createToolDeps();
    const result = await execute(deps, {
      prompt: "test",
      description: "test",
      subagent_type: "general-purpose",
      model: "nonexistent-model-xyz",
    });
    // User-specified model that doesn't resolve → error message
    expect(textOf(result)).toContain("nonexistent-model-xyz");
  });
});

describe("AgentTool — background execution", () => {
  it("returns background launch message with agent ID", async () => {
    const deps = createToolDeps();
    const record = createTestSubagent({ status: "running" });
    deps.manager.getRecord = vi.fn().mockReturnValue(record);
    const result = await execute(deps, {
      prompt: "do something",
      description: "bg task",
      subagent_type: "general-purpose",
      run_in_background: true,
    });
    const text = textOf(result);
    expect(text).toContain("background");
    expect(text).toContain("agent-1");
    expect(text).toContain("bg task");
  });

  it("does not emit subagents:created directly — delegated to observer.onSubagentCreated", async () => {
    // The subagents:created event is now emitted by SubagentManagerObserver.onSubagentCreated,
    // called from SubagentManager.spawn(). Tested in subagent-manager.test.ts.
    // This test ensures the tool no longer holds an emitEvent dep for this purpose.
    const deps = createToolDeps();
    deps.manager.getRecord = vi
      .fn()
      .mockReturnValue(createTestSubagent({ status: "running" }));
    const result = await execute(deps, {
      prompt: "do something",
      description: "bg task",
      subagent_type: "general-purpose",
      run_in_background: true,
    });
    // Background spawn succeeds — no emitEvent dep required
    expect(textOf(result)).toContain("background");
  });

  it("passes parentSession.toolCallId to manager.spawn", async () => {
    const deps = createToolDeps();
    deps.manager.getRecord = vi
      .fn()
      .mockReturnValue(createTestSubagent({ status: "running" }));
    await execute(deps, {
      prompt: "do something",
      description: "bg task",
      subagent_type: "general-purpose",
      run_in_background: true,
    });
    const spawnOpts = (deps.manager.spawn as ReturnType<typeof vi.fn>).mock
      .calls[0][3];
    expect(spawnOpts.parentSession?.toolCallId).toBe("tc-1");
  });
});

describe("AgentTool — foreground execution", () => {
  it("returns completion message with stats", async () => {
    const deps = createToolDeps();
    deps.manager.spawnAndWait = vi
      .fn()
      .mockResolvedValue(
        createTestSubagent({ result: "Task complete.", toolUses: 5 }),
      );
    const result = await execute(deps, {
      prompt: "do task",
      description: "fg task",
      subagent_type: "general-purpose",
    });
    const text = textOf(result);
    expect(text).toContain("Subagent completed");
    expect(text).toContain("Task complete.");
  });

  it("returns error message when agent fails", async () => {
    const deps = createToolDeps();
    deps.manager.spawnAndWait = vi
      .fn()
      .mockResolvedValue(
        createTestSubagent({ status: "error", error: "Out of context" }),
      );
    const result = await execute(deps, {
      prompt: "do task",
      description: "fg task",
      subagent_type: "general-purpose",
    });
    expect(textOf(result)).toContain("Subagent failed");
    expect(textOf(result)).toContain("Out of context");
  });

  it("returns error when spawnAndWait throws", async () => {
    const deps = createToolDeps();
    deps.manager.spawnAndWait = vi
      .fn()
      .mockRejectedValue(new Error("spawn failure"));
    const result = await execute(deps, {
      prompt: "do task",
      description: "fg task",
      subagent_type: "general-purpose",
    });
    expect(textOf(result)).toContain("spawn failure");
  });

  it("names the agent ID in the foreground result text", async () => {
    const deps = createToolDeps();
    deps.manager.spawnAndWait = vi
      .fn()
      .mockResolvedValue(createTestSubagent({ result: "Task complete." }));
    const result = await execute(deps, {
      prompt: "do task",
      description: "fg task",
      subagent_type: "general-purpose",
    });
    expect(textOf(result)).toContain("Subagent ID: agent-1");
  });
});
