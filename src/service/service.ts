/**
 * service.ts — Public API surface for cross-extension access to subagents.
 *
 * Consumers declare this package as an optional peer dependency and use
 * dynamic import to access the accessor functions:
 *
 *   const { deriveServiceCallerContext, getSubagentsService } = await import("@andornaut/pi-subagents");
 *   const svc = getSubagentsService();
 *   const caller = deriveServiceCallerContext(ctx.sessionManager);
 *   svc?.spawn(caller, "Explore", "Check for stale TODOs");
 */

import {
  isServiceCallerContext,
  sameServiceCaller,
  type ServiceCallerContext,
} from "#src/caller-context";
import type { ResumeRefusal, SubagentStatus } from "#src/lifecycle/subagent";
import type { ResumeRefusalReason } from "#src/lifecycle/subagent-manager";
import type { TurnBudget } from "#src/lifecycle/turn-limits";
import type { LifetimeUsage } from "#src/lifecycle/usage";
import type {
  Workspace,
  WorkspaceDisposeOutcome,
  WorkspaceDisposeResult,
  WorkspacePrepareContext,
  WorkspaceProvider,
} from "#src/lifecycle/workspace";

export type {
  ServiceCallerContext,
  ServiceSessionManager,
} from "#src/caller-context";
export { deriveServiceCallerContext } from "#src/caller-context";
// SubagentStatus is defined in the lifecycle layer (single home) and re-exported
// here for the public API surface: mirrors the LifetimeUsage / workspace pattern.
export type { SubagentStatus } from "#src/lifecycle/subagent";
export type { TurnBudget, TurnBudgetPhase } from "#src/lifecycle/turn-limits";
// The resume vocabulary is re-exported for the same reason: the record owns the
// reasons a resume is refused, and the manager adds the one that is not a fact
// about a record.
// Generative extension seam (ADR 0002, Phase 16 Step 2). The provider type
// and all four collaborator types it references are re-exported by name so
// consumers can import them directly rather than recovering them via
// indexed-access inference (e.g. `Parameters<WorkspaceProvider["prepare"]>[0]`).
export type {
  LifetimeUsage,
  ResumeRefusal,
  ResumeRefusalReason,
  Workspace,
  WorkspaceDisposeOutcome,
  WorkspaceDisposeResult,
  WorkspacePrepareContext,
  WorkspaceProvider,
};

/**
 * Serializable by-value snapshot of a subagent's state.
 *
 * Produced by this package and read by consumers — not a contract third
 * parties implement, so a new field is a minor release. What earns a field a
 * place here (and what the snapshot deliberately withholds) is decided in
 * `docs/decisions/0005-subagent-record-admission-policy.md`.
 */
export interface SubagentRecord {
  id: string;
  type: string;
  description: string;
  status: SubagentStatus;
  /**
   * Whether the subagent's current run is in the background: the run in flight, or
   * the last one to end, and the spawn's mode before the first run starts. A
   * resume chooses its own mode, so this can change after one.
   */
  isBackground: boolean;
  result?: string;
  /** The question the subagent ended its turn with, when it declared one. */
  pendingQuestion?: string;
  error?: string;
  toolUses: number;
  /**
   * The current run's turn budget: successful turns used, the ceiling (absent
   * when unlimited), and whether the harness has warned or stopped the run.
   * Live while the run is going; absent until its turn loop starts.
   */
  turnBudget?: TurnBudget;
  startedAt: number;
  completedAt?: number;
  lifetimeUsage: LifetimeUsage;
  compactionCount: number;
  /** Path to the subagent's session JSONL, once the session exists. */
  outputFile?: string;
  /**
   * Why `resume()` would refuse this subagent at snapshot time; absent when it
   * would start a run. `still-running` clears when the run settles,
   * `resume-queued` (a resume waiting for a concurrency slot) clears when that
   * resumed run settles, and a queued subagent's `no-session` clears once it
   * starts; the other reasons are final.
   */
  resumeRefusal?: ResumeRefusal;
}

/** Options for resuming a subagent via the service. */
export interface ResumeOptions {
  /**
   * Declare that the caller will deliver the resumed outcome to the parent,
   * suppressing the completion nudge for it. Omitted, the resumed outcome is
   * announced exactly as a background completion is.
   */
  claimOutcome?: boolean;
  /**
   * Cancels the resumed turn loop. It is wired through the record's own lever,
   * so it ends the resume exactly as `abort(id)` does — the record reads
   * `stopped`, and either cancel reaches the same run. A signal that has already
   * fired stops the resume before its first turn.
   */
  signal?: AbortSignal;
}

/**
 * What a resume attempt produced.
 *
 * A resumed run that *failed* is still `resumed` — the snapshot carries
 * `status: "error"` and the message. `refused` means no turn loop ran.
 */
export type ResumeResult =
  | { kind: "resumed"; record: SubagentRecord }
  | { kind: "refused"; reason: ResumeRefusalReason };

/** Options for spawning a subagent via the service. */
export interface SpawnOptions {
  description?: string;
  model?: string;
  /**
   * Turn ceiling for the run. Must be a finite integer; NaN, infinities, and
   * fractional values are rejected. A nonzero value below 2 runs with 2: the
   * result is the child's final response, so it needs one turn to work and one
   * to answer. Omit for the subagent's own limit, then the operator's default.
   * Explicit 0 means unlimited for an authenticated top-level cross-extension
   * caller, as the explicit exception to operator-only unlimited configuration.
   */
  maxTurns?: number;
  thinkingLevel?: string;
  inheritContext?: boolean;
  foreground?: boolean;
  bypassQueue?: boolean;
}

/** The public service contract for cross-extension subagent access. */
export interface SubagentsService {
  /**
   * Spawn a subagent. Returns the subagent ID immediately.
   *
   * The explicit `caller: ServiceCallerContext` parameter must identify the
   * active top-level session and match both the published owner and active
   * runtime. Derive it with `deriveServiceCallerContext` from that session's
   * manager. Missing, child, unknown, and mismatched identities are refused
   * before spawning.
   */
  spawn(
    caller: ServiceCallerContext,
    type: string,
    prompt: string,
    options?: SpawnOptions,
  ): string;

  /** Get a snapshot of a subagent's current state. */
  getRecord(id: string): SubagentRecord | undefined;

  /** List all tracked subagents, most recent first. */
  listAgents(): SubagentRecord[];

  /** Abort a running or queued subagent. Returns false if not found. */
  abort(id: string): boolean;

  /** Send a steering message to a running subagent. */
  steer(id: string, message: string): Promise<boolean>;

  /**
   * Resume a settled subagent with a new prompt, continuing its session.
   *
   * The explicit `caller: ServiceCallerContext` parameter has the same identity
   * requirements as `spawn()`.
   * The resume runs in the background, so like a background spawn it waits for
   * a concurrency slot when `maxConcurrent` background runs are live, reading
   * `queued` until one frees.
   *
   * Resolves when the resumed run reaches a terminal state, carrying the
   * terminal snapshot — a caller that does not need the outcome can ignore the
   * promise. A refusal resolves promptly instead: the checks are synchronous
   * and no turn loop is started. A record's `resumeRefusal` answers the same
   * question before the call.
   */
  resume(
    caller: ServiceCallerContext,
    id: string,
    prompt: string,
    options?: ResumeOptions,
  ): Promise<ResumeResult>;

  /** Wait for all running and queued subagents to complete. */
  waitForAll(): Promise<void>;

  /** Whether any subagents are running or queued. */
  hasRunning(): boolean;

  /**
   * Register the single workspace provider that supplies a child's working
   * directory plus bracketed setup/teardown. Throws if one is already
   * registered. Returns a disposer that unregisters the provider.
   */
  registerWorkspaceProvider(provider: WorkspaceProvider): () => void;
}

/** Event channel constants for pi.events subscriptions. */
export const SUBAGENT_EVENTS = {
  STARTED: "subagents:started",
  COMPLETED: "subagents:completed",
  FAILED: "subagents:failed",
  RESUMING: "subagents:resuming",
  RESUMED: "subagents:resumed",
  COMPACTED: "subagents:compacted",
  CREATED: "subagents:created",
  STEERED: "subagents:steered",
  UPDATE: "subagents:update",
  SETTINGS_LOADED: "subagents:settings_loaded",
  SETTINGS_CHANGED: "subagents:settings_changed",
} as const;

// ---- Accessor functions ----

const SERVICE_KEY = Symbol.for("@andornaut/pi-subagents:service");

interface PublishedSubagentsService {
  readonly service: SubagentsService;
  readonly owner: ServiceCallerContext;
}

/**
 * Publish a top-level session's service, or replace the same owner's service.
 * Child sessions and different owners leave the existing publication untouched.
 * Returns true when this instance is published, and false when refusal leaves it unpublished.
 */
export function publishSubagentsService(
  service: SubagentsService,
  owner: ServiceCallerContext,
): boolean {
  if (
    !isServiceValue(service) ||
    !isServiceCallerContext(owner) ||
    owner.parentSessionId !== undefined
  ) {
    return false;
  }
  const current = getPublication();
  if (current && !sameServiceCaller(current.owner, owner)) {
    return false;
  }
  (globalThis as Record<symbol, unknown>)[SERVICE_KEY] = {
    service,
    owner: { ...owner },
  } satisfies PublishedSubagentsService;
  return true;
}

/** Retrieve the published SubagentsService, or undefined if not yet published. */
export function getSubagentsService(): SubagentsService | undefined {
  return getPublication()?.service;
}

/**
 * Remove a publication only when both its service instance and owner match.
 * Missing or mismatched identity is a no-op.
 */
export function unpublishSubagentsService(
  service: SubagentsService,
  owner: ServiceCallerContext | undefined,
): void {
  if (!isServiceCallerContext(owner)) {
    return;
  }
  const current = getPublication();
  if (!current) {
    return;
  }
  if (current.service !== service || !sameServiceCaller(current.owner, owner)) {
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- The key is a symbol on globalThis.
  delete (globalThis as Record<symbol, unknown>)[SERVICE_KEY];
}

function getPublication(): PublishedSubagentsService | undefined {
  const value: unknown = (globalThis as Record<symbol, unknown>)[SERVICE_KEY];
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const publication = value as Partial<PublishedSubagentsService>;
  if (
    !isServiceValue(publication.service) ||
    !isServiceCallerContext(publication.owner)
  ) {
    return undefined;
  }
  return publication as PublishedSubagentsService;
}

function isServiceValue(value: unknown): value is SubagentsService {
  return (
    (typeof value === "object" && value !== null) || typeof value === "function"
  );
}
