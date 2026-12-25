import { describe, expect, it } from "vitest";

import {
  boundModelText,
  DEFAULT_MAX_MODEL_TEXT_CHARS,
  PRESERVED_TAIL_CHARS,
} from "#src/observation/text-bounds";

describe("boundModelText", () => {
  it("leaves short text unchanged", () => {
    expect(boundModelText("short result")).toBe("short result");
  });

  it("leaves text at the exact limit unchanged", () => {
    const text = "x".repeat(DEFAULT_MAX_MODEL_TEXT_CHARS);
    expect(boundModelText(text)).toBe(text);
  });

  it("caps long text and preserves the transcript path", () => {
    const text = "x".repeat(DEFAULT_MAX_MODEL_TEXT_CHARS + 1);
    const bounded = boundModelText(text, "/tasks/agent.jsonl");

    expect(bounded).toHaveLength(DEFAULT_MAX_MODEL_TEXT_CHARS);
    expect(bounded.startsWith("x".repeat(1000))).toBe(true);
    expect(bounded).toContain(
      `[Output truncated at ${DEFAULT_MAX_MODEL_TEXT_CHARS} characters.`,
    );
    expect(bounded).toContain("Full transcript: /tasks/agent.jsonl");
    expect(bounded.endsWith("x".repeat(PRESERVED_TAIL_CHARS))).toBe(true);
  });

  it("preserves actionable addenda at the end of a truncated result", () => {
    const addenda =
      '\n\nAnswer by calling subagent with resume: "agent-1" and your answer as the prompt.';
    const bounded = boundModelText(
      `${"x".repeat(DEFAULT_MAX_MODEL_TEXT_CHARS)}${addenda}`,
      "/tasks/agent.jsonl",
    );

    expect(bounded).toHaveLength(DEFAULT_MAX_MODEL_TEXT_CHARS);
    expect(bounded).toContain("[Output truncated");
    expect(bounded).toContain(addenda);
  });

  it("points to the session viewer when no transcript path is available", () => {
    const bounded = boundModelText(
      "x".repeat(DEFAULT_MAX_MODEL_TEXT_CHARS + 1),
    );

    expect(bounded).toHaveLength(DEFAULT_MAX_MODEL_TEXT_CHARS);
    expect(bounded).toContain(
      "Use /subagents:sessions to read the full transcript.",
    );
  });

  it("uses the session-viewer fallback instead of truncating an overlong transcript path", () => {
    const bounded = boundModelText(
      "x".repeat(DEFAULT_MAX_MODEL_TEXT_CHARS + 1),
      `/tasks/${"p".repeat(DEFAULT_MAX_MODEL_TEXT_CHARS)}.jsonl`,
    );

    expect(bounded).toHaveLength(DEFAULT_MAX_MODEL_TEXT_CHARS);
    expect(bounded).toContain(
      "Use /subagents:sessions to read the full transcript.",
    );
    expect(bounded).not.toContain("Full transcript: /tasks/");
  });

  it("reads a custom cap when each message is bounded", () => {
    const bounds = { maxModelTextChars: 2048 };
    const text = "x".repeat(3000);

    const bounded = boundModelText(text, "/tasks/agent.jsonl", bounds);

    expect(bounded).toHaveLength(2048);
    expect(bounded).toContain("Output truncated at 2048 characters");
    expect(bounded).toContain("Full transcript: /tasks/agent.jsonl");

    bounds.maxModelTextChars = 4000;
    expect(boundModelText(text, undefined, bounds)).toBe(text);
  });

  it("preserves both head and tail when a custom cap is below the default tail", () => {
    const bounded = boundModelText(
      `${"h".repeat(2000)}${"t".repeat(2000)}`,
      undefined,
      { maxModelTextChars: 2048 },
    );

    expect(bounded).toHaveLength(2048);
    expect(bounded.startsWith("h".repeat(100))).toBe(true);
    expect(bounded.endsWith("t".repeat(100))).toBe(true);
  });
});
