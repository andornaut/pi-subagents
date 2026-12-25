/**
 * Dependency-free shared limits and turn-input validation.
 * Budget normalization and enforcement live in lifecycle/turn-limits.ts.
 */

/** The error for a non-finite or fractional numeric turn limit, if it is one. */
export function invalidMaxTurnsError(value: unknown): string | undefined {
  if (
    typeof value !== "number" ||
    (Number.isFinite(value) && Number.isInteger(value))
  ) {
    return undefined;
  }
  return `Invalid turn limit ${String(value)}. Expected a finite integer.`;
}

/** Reject a numeric turn limit that is non-finite or fractional. */
export function assertValidMaxTurns(value: unknown): void {
  const error = invalidMaxTurnsError(value);
  if (error !== undefined) {
    throw new Error(error);
  }
}

/** Default maximum UTF-16 code units in one model-facing tool result or notification. */
export const DEFAULT_MAX_MODEL_TEXT_CHARS = 50_000;
/** Smallest cap that leaves room for the truncation marker and a transcript route. */
export const MIN_MODEL_TEXT_CHARS = 1_024;
export const MODEL_TEXT_CHARS_CEILING = 1_000_000;

/** Live operator configuration read when a model-facing message is emitted. */
export interface ModelTextBounds {
  readonly maxModelTextChars?: number;
}

/** Default maximum UTF-16 code units in one child's notify_parent update. */
export const DEFAULT_UPDATE_MESSAGE_MAX_LENGTH = 2000;
export const UPDATE_MESSAGE_CHARS_CEILING = 1_000_000;
