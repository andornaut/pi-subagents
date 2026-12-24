/** Maximum UTF-16 code units in one model-facing tool result or notification. */
export const MAX_MODEL_TEXT_CHARS = 50_000;

/**
 * Bound text before it enters the parent model's context.
 *
 * The underlying session and service record are not modified. When a transcript
 * path is available, the truncation marker preserves a route to the full output.
 */
export function boundModelText(text: string, transcriptPath?: string): string {
  if (text.length <= MAX_MODEL_TEXT_CHARS) return text;

  const pointer = transcriptPath
    ? ` Full transcript: ${transcriptPath.slice(0, 512)}`
    : " Use /subagents:sessions to read the full transcript.";
  const marker = `\n\n[Output truncated at ${MAX_MODEL_TEXT_CHARS} characters.${pointer}]`;
  return text.slice(0, MAX_MODEL_TEXT_CHARS - marker.length) + marker;
}
