/** Identity a session presents when calling the published subagents service. */
export interface ServiceCallerContext {
  readonly sessionId: string;
  /** Present for a child session, containing its parent's session ID. */
  readonly parentSessionId?: string;
}

/** Narrow SDK session-manager shape needed to derive caller identity. */
export interface ServiceSessionManager {
  getSessionId(): string;
  /** Optional for structural compatibility; derivation fails closed when absent. */
  getHeader?(): { readonly parentSession?: string } | null;
}

/** Derive caller identity from the SDK session header, rejecting unknown lineage. */
export function deriveServiceCallerContext(
  sessionManager: ServiceSessionManager | undefined,
): ServiceCallerContext {
  if (
    !sessionManager ||
    typeof sessionManager.getSessionId !== "function" ||
    typeof sessionManager.getHeader !== "function"
  ) {
    throw new Error(
      "Unknown session identity: session manager lineage is unavailable.",
    );
  }
  const sessionId = sessionManager.getSessionId();
  const header = sessionManager.getHeader();
  if (!header) {
    throw new Error("Unknown session identity: session header is unavailable.");
  }
  const parentSessionId = header.parentSession;
  if (
    !isNonEmptyString(sessionId) ||
    (parentSessionId !== undefined && !isNonEmptyString(parentSessionId))
  ) {
    throw new Error(
      "Unknown session identity: session manager returned an invalid ID.",
    );
  }
  return parentSessionId === undefined
    ? { sessionId }
    : { sessionId, parentSessionId };
}

/** Runtime guard for callers that bypass the TypeScript contract. */
export function isServiceCallerContext(
  value: unknown,
): value is ServiceCallerContext {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const caller = value as Record<string, unknown>;
  return (
    isNonEmptyString(caller.sessionId) &&
    (caller.parentSessionId === undefined ||
      isNonEmptyString(caller.parentSessionId))
  );
}

/** Compare both session identity and lineage. */
export function sameServiceCaller(
  left: ServiceCallerContext,
  right: ServiceCallerContext,
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.parentSessionId === right.parentSessionId
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
