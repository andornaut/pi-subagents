import { describe, expect, it } from "vitest";
import { boundModelText, MAX_MODEL_TEXT_CHARS, PRESERVED_TAIL_CHARS } from "#src/observation/text-bounds";

describe("boundModelText", () => {
  it("leaves short text unchanged", () => {
    expect(boundModelText("short result")).toBe("short result");
  });

  it("leaves text at the exact limit unchanged", () => {
    const text = "x".repeat(MAX_MODEL_TEXT_CHARS);
    expect(boundModelText(text)).toBe(text);
  });

  it("caps long text and preserves the transcript path", () => {
    const text = "x".repeat(MAX_MODEL_TEXT_CHARS + 1);
    const bounded = boundModelText(text, "/tasks/agent.jsonl");

    expect(bounded).toHaveLength(MAX_MODEL_TEXT_CHARS);
    expect(bounded.startsWith("x".repeat(1000))).toBe(true);
    expect(bounded).toContain(`[Output truncated at ${MAX_MODEL_TEXT_CHARS} characters.`);
    expect(bounded).toContain("Full transcript: /tasks/agent.jsonl");
    expect(bounded.endsWith("x".repeat(PRESERVED_TAIL_CHARS))).toBe(true);
  });

  it("preserves actionable addenda at the end of a truncated result", () => {
    const addenda = '\n\nAnswer by calling subagent with resume: "agent-1" and your answer as the prompt.';
    const bounded = boundModelText(`${"x".repeat(MAX_MODEL_TEXT_CHARS)}${addenda}`, "/tasks/agent.jsonl");

    expect(bounded).toHaveLength(MAX_MODEL_TEXT_CHARS);
    expect(bounded).toContain("[Output truncated");
    expect(bounded).toContain(addenda);
  });

  it("points to the session viewer when no transcript path is available", () => {
    const bounded = boundModelText("x".repeat(MAX_MODEL_TEXT_CHARS + 1));

    expect(bounded).toHaveLength(MAX_MODEL_TEXT_CHARS);
    expect(bounded).toContain("Use /subagents:sessions to read the full transcript.");
  });

  it("uses the session-viewer fallback instead of truncating an overlong transcript path", () => {
    const bounded = boundModelText(
      "x".repeat(MAX_MODEL_TEXT_CHARS + 1),
      `/tasks/${"p".repeat(MAX_MODEL_TEXT_CHARS)}.jsonl`,
    );

    expect(bounded).toHaveLength(MAX_MODEL_TEXT_CHARS);
    expect(bounded).toContain("Use /subagents:sessions to read the full transcript.");
    expect(bounded).not.toContain("Full transcript: /tasks/");
  });
});
