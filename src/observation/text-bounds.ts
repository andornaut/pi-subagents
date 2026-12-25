import {
  DEFAULT_MAX_MODEL_TEXT_CHARS,
  type ModelTextBounds,
} from "#src/limits";

export {
  DEFAULT_MAX_MODEL_TEXT_CHARS,
  MIN_MODEL_TEXT_CHARS,
  MODEL_TEXT_CHARS_CEILING,
  type ModelTextBounds,
} from "#src/limits";

/** Tail reserved for questions, updates, workspace notices, and transcript pointers. */
export const PRESERVED_TAIL_CHARS = 10_000;

const MAX_TRANSCRIPT_PATH_CHARS = 512;

/**
 * Bound text before it enters the parent model's context, preserving its head
 * and a bounded tail so actionable addenda survive. The underlying session and
 * service record are not modified. Overlong paths use the session-viewer fallback
 * rather than presenting a truncated path as usable.
 */
export function boundModelText(
  text: string,
  transcriptPath?: string,
  bounds: ModelTextBounds = {},
): string {
  const maxChars = bounds.maxModelTextChars ?? DEFAULT_MAX_MODEL_TEXT_CHARS;
  if (text.length <= maxChars) {
    return text;
  }

  const pointer =
    transcriptPath && transcriptPath.length <= MAX_TRANSCRIPT_PATH_CHARS
      ? ` Full transcript: ${transcriptPath}`
      : " Use /subagents:sessions to read the full transcript.";
  const marker = `\n\n[Output truncated at ${maxChars} characters.${pointer}]`;
  const availableChars = maxChars - marker.length;
  // Settings validation keeps the marker within the cap. Keep this pure helper
  // bounded even when a caller supplies an invalid value directly.
  if (availableChars <= 0) {
    return marker.slice(0, maxChars);
  }
  // Reserve at least half of the remaining space for the head when a custom
  // cap is smaller than the default preserved tail.
  const tailLength = Math.min(
    PRESERVED_TAIL_CHARS,
    Math.floor(availableChars / 2),
  );
  const headLength = availableChars - tailLength;
  return (
    text.slice(0, headLength) + marker + text.slice(text.length - tailLength)
  );
}
