import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { ModelTextBounds } from "#src/observation/text-bounds";
import { formatLifetimeTokens, textResult } from "#src/tools/helpers";
import type { SteerOutcome, Subagent } from "#src/types";

// ---- Deps interfaces ----

export interface SteerToolManager {
  getRecord(id: string): Subagent | undefined;
}

export interface SteerToolEvents {
  emit(name: string, data: unknown): void;
}

// ---- Class ----

export class SteerTool {
  constructor(
    private readonly manager: SteerToolManager,
    private readonly events: SteerToolEvents,
    private readonly bounds?: ModelTextBounds,
  ) {}

  async execute(
    _toolCallId: string,
    params: { agent_id: string; message: string },
    _signal: AbortSignal,
    _onUpdate: unknown,
    _ctx: unknown,
  ) {
    const record = this.manager.getRecord(params.agent_id);
    if (!record) {
      return this.result(
        `Subagent not found: "${params.agent_id}". Records are cleared at session start/switch, so it ` +
          `may be from a previous session.`,
      );
    }

    let outcome: SteerOutcome;
    try {
      outcome = await record.steer(params.message);
    } catch (err) {
      return this.result(
        `Failed to steer subagent: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    switch (outcome.kind) {
      case "rejected":
        return this.result(
          `Subagent "${params.agent_id}" is not running (status: ${outcome.status}). Cannot steer a ` +
            `non-running subagent.`,
        );
      case "buffered":
      case "delivered":
        this.events.emit("subagents:steered", {
          id: record.id,
          message: params.message,
        });
        return outcome.kind === "buffered"
          ? this.result(
              `Steering message queued for subagent ${record.id}. It will be delivered once the session initializes.`,
            )
          : this.renderDelivered(record);
      default:
        return outcome satisfies never;
    }
  }

  private result(message: string) {
    return textResult(message, undefined, undefined, this.bounds);
  }

  /** Render the success message with live state for a delivered steer. */
  private renderDelivered(record: Subagent) {
    const tokens = formatLifetimeTokens(record);
    const contextPercent = record.getContextPercent();
    const stateParts: string[] = [];
    if (tokens) {
      stateParts.push(tokens);
    }
    stateParts.push(
      `${record.toolUses} tool ${record.toolUses === 1 ? "use" : "uses"}`,
    );
    if (contextPercent !== null) {
      stateParts.push(`context ${Math.round(contextPercent)}% full`);
    }
    if (record.compactionCount) {
      stateParts.push(
        `${record.compactionCount} compaction${record.compactionCount === 1 ? "" : "s"}`,
      );
    }
    return this.result(
      `Steering message sent to subagent ${record.id}. The subagent will process it after its current ` +
        `tool execution.\n` +
        `Current state: ${stateParts.join(" · ")}`,
    );
  }

  toToolDefinition() {
    return defineTool({
      name: "steer_subagent" as const,
      label: "Steer Subagent",
      promptSnippet:
        "Send a mid-run message to redirect a running background subagent.",
      description:
        "Send a steering message to a running subagent. The message will interrupt the subagent after " +
        "its current tool execution " +
        ("and be injected into its conversation, allowing you to redirect its work mid-run. Only works " +
          "on running subagents."),
      parameters: Type.Object({
        agent_id: Type.String({
          description: "The subagent ID to steer (must be currently running).",
        }),
        message: Type.String({
          description:
            "The steering message to send. This will appear as a user message in the subagent's conversation.",
        }),
      }),
      execute: (
        toolCallId: string,
        params: { agent_id: string; message: string },
        signal: AbortSignal,
        onUpdate: unknown,
        ctx: unknown,
      ) => this.execute(toolCallId, params, signal, onUpdate, ctx),
    });
  }
}
