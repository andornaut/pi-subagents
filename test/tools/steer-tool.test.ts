import { describe, expect, it, vi } from "vitest";

import {
  SteerTool,
  type SteerToolEvents,
  type SteerToolManager,
} from "#src/tools/steer-tool";
import type { Subagent } from "#src/types";
import { createTestSubagent } from "#test/helpers/make-subagent";
import {
  createMockSession,
  createSubagentSessionStub,
  toSubagentSession,
} from "#test/helpers/mock-session";
import { STUB_CTX } from "#test/helpers/stub-ctx";
import { textOf } from "#test/helpers/text-of";

function makeManager(
  records: Map<string, Subagent> = new Map(),
): SteerToolManager {
  return {
    getRecord: (id: string) => records.get(id),
  };
}

function makeEvents(): SteerToolEvents {
  return { emit: vi.fn() };
}

async function execute(
  manager: SteerToolManager,
  events: SteerToolEvents,
  params: { agent_id: string; message: string },
) {
  const tool = new SteerTool(manager, events);
  return tool.execute(
    "tc-1",
    params,
    new AbortController().signal,
    undefined,
    STUB_CTX,
  );
}

describe("SteerTool", () => {
  it("returns tool definition with correct name", () => {
    const tool = new SteerTool(makeManager(), makeEvents());
    expect(tool.toToolDefinition().name).toBe("steer_subagent");
  });

  it("includes promptSnippet", () => {
    const tool = new SteerTool(makeManager(), makeEvents());
    expect(tool.toToolDefinition().promptSnippet).toBe(
      "Send a mid-run message to redirect a running background subagent.",
    );
  });

  it("returns not-found message for unknown agent ID without claiming cleanup", async () => {
    const events = makeEvents();
    const result = await execute(makeManager(), events, {
      agent_id: "unknown",
      message: "hi",
    });
    expect(textOf(result)).toContain("Subagent not found");
    expect(textOf(result)).not.toContain("cleaned up");
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("rejects steering a non-running agent", async () => {
    const records = new Map([
      ["agent-1", createTestSubagent({ status: "completed" })],
    ]);
    const events = makeEvents();
    const result = await execute(makeManager(records), events, {
      agent_id: "agent-1",
      message: "hi",
    });
    expect(textOf(result)).toContain("not running");
    expect(textOf(result)).toContain("completed");
    expect(events.emit).not.toHaveBeenCalled();
  });

  it("queues steer when session is not ready", async () => {
    // No execution state set — session not yet created
    const record = createTestSubagent({ status: "running" });
    const records = new Map([["agent-1", record]]);
    const manager = makeManager(records);
    const events = makeEvents();
    const result = await execute(manager, events, {
      agent_id: "agent-1",
      message: "redirect",
    });
    expect(textOf(result)).toContain("queued");
    expect(record.pendingSteerCount).toBe(1);
    expect(events.emit).toHaveBeenCalledExactlyOnceWith("subagents:steered", {
      id: "agent-1",
      message: "redirect",
    });
  });

  it("sends steer and emits one event after delivery succeeds", async () => {
    const record = createTestSubagent({ status: "running" });
    const mockSession = createMockSession();
    let finishDelivery!: () => void;
    const delivery = new Promise<void>((resolve) => {
      finishDelivery = resolve;
    });
    mockSession.steer.mockReturnValue(delivery);
    record.subagentSession = toSubagentSession(
      createSubagentSessionStub(mockSession),
    );
    const records = new Map([["agent-1", record]]);
    const manager = makeManager(records);
    const events = makeEvents();
    const pending = execute(manager, events, {
      agent_id: "agent-1",
      message: "change plan",
    });

    expect(mockSession.steer).toHaveBeenCalledWith("change plan");
    // Let an unawaited delivery reach its emission before asserting none occurred.
    await Promise.resolve();
    expect(events.emit).not.toHaveBeenCalled();

    finishDelivery();
    const result = await pending;
    expect(events.emit).toHaveBeenCalledExactlyOnceWith("subagents:steered", {
      id: "agent-1",
      message: "change plan",
    });
    expect(textOf(result)).toContain("Steering message sent");
    expect(textOf(result)).toContain("3 tool uses");
  });

  it("returns error message when steer fails", async () => {
    const record = createTestSubagent({ status: "running" });
    const mockSession = createMockSession();
    mockSession.steer.mockRejectedValue(new Error("session closed"));
    record.subagentSession = toSubagentSession(
      createSubagentSessionStub(mockSession),
    );
    const records = new Map([["agent-1", record]]);
    const events = makeEvents();
    const result = await execute(makeManager(records), events, {
      agent_id: "agent-1",
      message: "hi",
    });
    expect(textOf(result)).toContain("Failed to steer subagent");
    expect(textOf(result)).toContain("session closed");
    expect(events.emit).not.toHaveBeenCalled();
  });
});
