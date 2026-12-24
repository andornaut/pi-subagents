/** Shared operator-configurable execution and model-facing message limits. */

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
