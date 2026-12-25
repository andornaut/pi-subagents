/**
 * runtime.ts - Session state and parent-context access for subagent execution.
 *
 * SubagentRuntime centralizes the active session context and latest prompt
 * options. Service publication and transition batching remain in index.ts.
 */

import {
  deriveServiceCallerContext,
  type ServiceCallerContext,
} from "#src/caller-context";
import {
  buildParentSnapshot,
  type ParentPromptOptions,
  type ParentSnapshot,
} from "#src/lifecycle/parent-snapshot";
import type { ModelInfo } from "#src/tools/spawn-config";
import type { SessionContext } from "#src/types";

/**
 * Narrow run configuration read when creating and executing a subagent session.
 * Kept separate so callers can satisfy it without depending on the full runtime.
 */
export interface RunConfig {
  readonly defaultMaxTurns: number | undefined;
  readonly wrapUpTurns: number;
  /** Whether a background child gets the `notify_parent` channel. */
  readonly midRunUpdates: boolean;
}

/**
 * Mutable session context and latest parent prompt options.
 *
 * Created once by the extension composition root in `index.ts`. Tests construct
 * fresh instances for isolation.
 */
export class SubagentRuntime {
  // ── Session state ────────────────────────────────────────────────────────
  /** Active Pi session context — set on session_start, cleared on session_shutdown. */
  currentCtx: SessionContext | undefined = undefined;

  /**
   * Prompt options Pi assembled for the parent's latest turn, captured from
   * `before_agent_start`. Undefined until the parent has run one.
   */
  private lastPromptOptions: ParentPromptOptions | undefined = undefined;

  // ── Session-context methods ──────────────────────────────────────────────

  /** Store the active Pi session context and invalidate prompt state from earlier sessions. */
  setSessionContext(ctx: SessionContext): void {
    this.currentCtx = ctx;
    this.lastPromptOptions = undefined;
  }

  /** Clear the session context and its captured prompt parts (called from session_shutdown). */
  clearSessionContext(): void {
    this.currentCtx = undefined;
    this.lastPromptOptions = undefined;
  }

  /**
   * Record the prompt options Pi assembled for the parent's latest turn.
   *
   * Captured from `before_agent_start`, which is the only event carrying them:
   * `getSystemPromptOptions()` is attached to a command context, not to the
   * session context this runtime holds.
   */
  setSystemPromptOptions(options: ParentPromptOptions): void {
    this.lastPromptOptions = options;
  }

  /**
   * Build a parent snapshot from the current session context.
   * Only valid during an active session (currentCtx is defined).
   */
  buildSnapshot(inheritContext: boolean): ParentSnapshot {
    return buildParentSnapshot(
      this.currentCtx!,
      inheritContext,
      this.lastPromptOptions,
    );
  }

  /** Extract model info from the current session context. */
  getModelInfo(): ModelInfo {
    return {
      parentModel: this.currentCtx?.model,
      modelRegistry: this.currentCtx?.modelRegistry,
    };
  }

  /** Derive the active session's service caller identity, including child lineage. */
  getCallerContext(): ServiceCallerContext {
    if (!this.currentCtx) {
      throw new Error("No active session: caller identity is unavailable.");
    }
    return deriveServiceCallerContext(this.currentCtx.sessionManager);
  }

  /** Extract session identity from the current session context. */
  getSessionInfo(): { parentSessionFile: string; parentSessionId: string } {
    return {
      parentSessionFile: this.currentCtx?.sessionManager.getSessionFile() ?? "",
      parentSessionId: this.currentCtx?.sessionManager.getSessionId() ?? "",
    };
  }
}

/**
 * Create a fully-initialized SubagentRuntime with default values.
 *
 * Call once at extension startup; pass the result to factories and handlers.
 */
export function createSubagentRuntime(): SubagentRuntime {
  return new SubagentRuntime();
}
