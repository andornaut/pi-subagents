/** Maximum UTF-16 code units in one model-facing tool result or notification. */
export const MAX_MODEL_TEXT_CHARS = 50_000;

/** Tail reserved for questions, updates, workspace notices, and transcript pointers. */
export const PRESERVED_TAIL_CHARS = 10_000;

const MAX_TRANSCRIPT_PATH_CHARS = 512;

/**
 * Bound text before it enters the parent model's context, preserving its head
 * and a bounded tail so actionable addenda survive. The underlying session and
 * service record are not modified. Overlong paths use the session-viewer fallback
 * rather than presenting a truncated path as usable.
 */
export function boundModelText(text: string, transcriptPath?: string): string {
  if (text.length <= MAX_MODEL_TEXT_CHARS) return text;

  const pointer = transcriptPath && transcriptPath.length <= MAX_TRANSCRIPT_PATH_CHARS
    ? ` Full transcript: ${transcriptPath}`
    : " Use /subagents:sessions to read the full transcript.";
  const marker = `\n\n[Output truncated at ${MAX_MODEL_TEXT_CHARS} characters.${pointer}]`;
  const tailLength = Math.min(PRESERVED_TAIL_CHARS, MAX_MODEL_TEXT_CHARS - marker.length);
  const headLength = MAX_MODEL_TEXT_CHARS - marker.length - tailLength;
  return text.slice(0, headLength) + marker + text.slice(text.length - tailLength);
}
