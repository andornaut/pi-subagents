// Persistence for pi-subagents operational settings.
// - Global:  ~/.pi/agent/subagents.json (agentDir injected at construction) — operator defaults and project opt-in
// - Project: <cwd>/.pi/subagents.json — read only after global opt-in and Pi project trust; written by /subagents:settings

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type LayeredSettingsSource, loadGlobalSettings, loadProjectSettings } from "#src/layered-settings";
import { DEFAULT_MAX_TURNS, isBelowMinimumTurns, MIN_MAX_TURNS } from "#src/lifecycle/turn-limits";
import {
  DEFAULT_MAX_MODEL_TEXT_CHARS,
  DEFAULT_UPDATE_MESSAGE_MAX_LENGTH,
  MIN_MODEL_TEXT_CHARS,
  MODEL_TEXT_CHARS_CEILING,
  UPDATE_MESSAGE_CHARS_CEILING,
} from "#src/limits";
import type { PromptInheritance } from "#src/types";
export interface SubagentsSettings {
  maxConcurrent?: number;
  /**
   * 0 = unlimited — the extension's single source of truth for that convention:
   * `normalizeMaxTurns()` in turn-limits.ts treats 0 → `undefined`, and the
   * `/agents` → Settings input prompt explicitly says "0 = unlimited".
   */
  defaultMaxTurns?: number;
  /** Turns left when a subagent is warned about its budget. */
  wrapUpTurns?: number;
  /** Maximum UTF-16 code units in one model-facing tool result or notification. */
  maxModelTextChars?: number;
  /** Maximum UTF-16 code units in one child's notify_parent update. */
  maxUpdateMessageChars?: number;
  /**
   * Load-only marker: a settings file still names the removed `graceTurns`.
   * `load()` warns and strips it, so it is never applied, emitted, or saved.
   */
  legacyGraceTurns?: true;
  /** Minutes a consumed agent's session is retained after its last relevance event. */
  consumedSessionRetentionMinutes?: number;
  /** Minutes an unconsumed agent's session is retained (safety cap). */
  unconsumedSessionRetentionMinutes?: number;
  /**
   * When false, a parent interrupt (ESC) leaves background and queued subagents
   * running. Foreground agents hold the parent's run signal directly, so they
   * abort on ESC either way.
   */
  abortAllOnInterrupt?: boolean;
  /**
   * When false, a background child is not given the `notify_parent` tool, so it
   * cannot interrupt the parent with a mid-run finding. Ask-back is unaffected.
   */
  midRunUpdates?: boolean;
  /**
   * Pi package sources whose extensions child sessions must not load, matched
   * against Pi's configured source string exactly (e.g. `npm:@scope/pkg`).
   * The package's skills, prompts, and themes stay available to children.
   */
  excludedExtensionPackages?: string[];
  /**
   * Prompt-inheritance strategy per provider, keyed by the provider id of the
   * child's resolved model. Every provider not listed inherits `"full"`.
   * The key is the provider rather than the agent because re-homing is a
   * property of the transport, and a per-spawn `model` override moves a child
   * between transports (ADR 0009).
   */
  promptInheritance?: Record<string, PromptInheritance>;
}

/** Global-only policy. A project file cannot grant itself access to project resources. */
interface GlobalSubagentsSettings extends SubagentsSettings {
  allowProjectResources?: boolean;
}

export interface SettingsLoadOptions {
  /** Pi's decision for the active session; absent means untrusted. */
  projectTrusted?: boolean;
  /** Session directory that both the trust decision and file access belong to. */
  cwd?: string;
}

export interface LoadedSettings {
  settings: SubagentsSettings;
  allowProjectResources: boolean;
}

/**
 * The persisted form of the in-memory settings values.
 * `saveSettings` rewrites the whole project file from this shape, so every key
 * that must survive a `/subagents:settings` edit has to appear here.
 */
export interface SettingsSnapshot {
  maxConcurrent: number;
  defaultMaxTurns: number;
  wrapUpTurns: number;
  maxModelTextChars: number;
  maxUpdateMessageChars: number;
  consumedSessionRetentionMinutes: number;
  unconsumedSessionRetentionMinutes: number;
  abortAllOnInterrupt: boolean;
  midRunUpdates: boolean;
  /**
   * Present only when non-empty, so files that never set it gain no noise.
   * It must round-trip: the key has no `/subagents:settings` affordance, so a
   * hand-edited value would otherwise be erased by any unrelated setting change.
   */
  excludedExtensionPackages?: string[];
  /** Present only when non-empty, and round-tripped for the same reason. */
  promptInheritance?: Record<string, PromptInheritance>;
}


/** Emit callback — a subset of `pi.events.emit` to keep helpers testable. */
export type SettingsEmit = (event: string, payload: unknown) => void;

const DEFAULT_MAX_CONCURRENT = 4;
const DEFAULT_WRAP_UP_TURNS = 2;
const DEFAULT_CONSUMED_RETENTION_MINUTES = 10;
const DEFAULT_UNCONSUMED_RETENTION_MINUTES = 720;
const DEFAULT_ABORT_ALL_ON_INTERRUPT = true;
const DEFAULT_MID_RUN_UPDATES = true;

/**
 * Owns all three in-memory settings values and their load/save/persist cycle.
 * Replaces the scattered free-function + SettingsAppliers callback pattern.
 */
export class SettingsManager {
  private _defaultMaxTurns: number | undefined = DEFAULT_MAX_TURNS;
  private _allowProjectResources = false;
  private _projectTrusted = false;
  private _wrapUpTurns: number = DEFAULT_WRAP_UP_TURNS;
  private _maxModelTextChars: number = DEFAULT_MAX_MODEL_TEXT_CHARS;
  private _maxUpdateMessageChars: number = DEFAULT_UPDATE_MESSAGE_MAX_LENGTH;
  private _maxConcurrent: number = DEFAULT_MAX_CONCURRENT;
  private _consumedSessionRetentionMinutes: number = DEFAULT_CONSUMED_RETENTION_MINUTES;
  private _unconsumedSessionRetentionMinutes: number = DEFAULT_UNCONSUMED_RETENTION_MINUTES;
  private _abortAllOnInterrupt: boolean = DEFAULT_ABORT_ALL_ON_INTERRUPT;
  private _midRunUpdates: boolean = DEFAULT_MID_RUN_UPDATES;
  private _excludedExtensionPackages: string[] = [];
  private _promptInheritance: Record<string, PromptInheritance> = {};

  private readonly emit: SettingsEmit;
  private _cwd: string;
  private readonly agentDir: string;
  private readonly onMaxConcurrentChanged: (() => void) | undefined;

  constructor(deps: { emit: SettingsEmit; cwd: string; agentDir: string; onMaxConcurrentChanged?: () => void }) {
    this.emit = deps.emit;
    this._cwd = deps.cwd;
    this.agentDir = deps.agentDir;
    this.onMaxConcurrentChanged = deps.onMaxConcurrentChanged;
  }

  /** Directory bound to the active session's trust decision and file access. */
  get cwd(): string {
    return this._cwd;
  }

  /** Project files are read only after both independent permissions are present. */
  get projectResourcesEnabled(): boolean {
    return this._allowProjectResources && this._projectTrusted;
  }

  // ── defaultMaxTurns: 0 = unlimited; undefined resets to the bounded default ──

  get defaultMaxTurns(): number | undefined {
    return this._defaultMaxTurns;
  }

  set defaultMaxTurns(n: number | undefined) {
    if (n == null) {
      this._defaultMaxTurns = DEFAULT_MAX_TURNS;
    } else if (n === 0) {
      this._defaultMaxTurns = 0;
    } else {
      this._defaultMaxTurns = Math.max(MIN_MAX_TURNS, n);
    }
  }

  // ── wrapUpTurns: minimum 1 ──

  get wrapUpTurns(): number {
    return this._wrapUpTurns;
  }

  set wrapUpTurns(n: number) {
    this._wrapUpTurns = Math.max(1, n);
  }

  // ── Model-facing character bounds ──

  get maxModelTextChars(): number {
    return this._maxModelTextChars;
  }

  set maxModelTextChars(n: number) {
    this._maxModelTextChars = Math.min(
      MODEL_TEXT_CHARS_CEILING,
      Math.max(MIN_MODEL_TEXT_CHARS, n),
    );
  }

  get maxUpdateMessageChars(): number {
    return this._maxUpdateMessageChars;
  }

  set maxUpdateMessageChars(n: number) {
    this._maxUpdateMessageChars = Math.min(
      UPDATE_MESSAGE_CHARS_CEILING,
      Math.max(1, n),
    );
  }

  // ── maxConcurrent: minimum 1 ──

  get maxConcurrent(): number {
    return this._maxConcurrent;
  }

  set maxConcurrent(n: number) {
    this._maxConcurrent = Math.max(1, n);
  }

  // ── retention windows: clamped to [1, RETENTION_MINUTES_CEILING] minutes ──

  get consumedSessionRetentionMinutes(): number {
    return this._consumedSessionRetentionMinutes;
  }

  set consumedSessionRetentionMinutes(n: number) {
    this._consumedSessionRetentionMinutes = clampRetentionMinutes(n);
  }

  get unconsumedSessionRetentionMinutes(): number {
    return this._unconsumedSessionRetentionMinutes;
  }

  set unconsumedSessionRetentionMinutes(n: number) {
    this._unconsumedSessionRetentionMinutes = clampRetentionMinutes(n);
  }

  // ── abortAllOnInterrupt: flipped via toggleAbortAllOnInterrupt(); no normalization ──

  get abortAllOnInterrupt(): boolean {
    return this._abortAllOnInterrupt;
  }

  // ── excludedExtensionPackages: hand-edited only; no /subagents:settings affordance ──

  get excludedExtensionPackages(): readonly string[] {
    return this._excludedExtensionPackages;
  }

  // ── promptInheritance: hand-edited only; no /subagents:settings affordance ──

  /**
   * The prompt-inheritance strategy a child on `provider` adopts.
   *
   * Unlisted providers, and a child that resolved no model at all, inherit
   * `"full"` — the default, which changes no existing child's prompt.
   */
  promptInheritanceFor(provider: string | undefined): PromptInheritance {
    if (provider === undefined) return "full";
    return this._promptInheritance[provider] ?? "full";
  }

  // ── Lifecycle methods ──

  /**
   * Load operator settings and, only when separately allowed and trusted,
   * project overrides. Returns the raw loaded settings object.
   */
  load(options: SettingsLoadOptions = {}): SubagentsSettings {
    if (options.cwd !== undefined) this._cwd = options.cwd;
    const loaded = loadSettingsWithPolicy(this.agentDir, this.cwd, options);
    const { legacyGraceTurns, ...settings } = loaded.settings;
    const previousMaxConcurrent = this._maxConcurrent;
    this._allowProjectResources = loaded.allowProjectResources;
    this._projectTrusted = options.projectTrusted === true;
    this.resetToDefaults();
    warnAboutRetiredSettings(settings, legacyGraceTurns === true);
    if (typeof settings.maxConcurrent === "number") this.maxConcurrent = settings.maxConcurrent;
    if (typeof settings.defaultMaxTurns === "number") this.defaultMaxTurns = settings.defaultMaxTurns;
    if (typeof settings.wrapUpTurns === "number") this.wrapUpTurns = settings.wrapUpTurns;
    if (typeof settings.maxModelTextChars === "number") this.maxModelTextChars = settings.maxModelTextChars;
    if (typeof settings.maxUpdateMessageChars === "number")
      this.maxUpdateMessageChars = settings.maxUpdateMessageChars;
    if (typeof settings.consumedSessionRetentionMinutes === "number")
      this.consumedSessionRetentionMinutes = settings.consumedSessionRetentionMinutes;
    if (typeof settings.unconsumedSessionRetentionMinutes === "number")
      this.unconsumedSessionRetentionMinutes = settings.unconsumedSessionRetentionMinutes;
    if (typeof settings.abortAllOnInterrupt === "boolean")
      this._abortAllOnInterrupt = settings.abortAllOnInterrupt;
    if (typeof settings.midRunUpdates === "boolean") this._midRunUpdates = settings.midRunUpdates;
    // Assigned unconditionally: removing the key from disk must clear the value.
    this._excludedExtensionPackages = [...(settings.excludedExtensionPackages ?? [])];
    this._promptInheritance = { ...settings.promptInheritance };
    if (previousMaxConcurrent !== this._maxConcurrent) this.onMaxConcurrentChanged?.();
    this.emit("subagents:settings_loaded", { settings });
    return settings;
  }

  /** Remove values from a previously authorized directory before applying the current layer. */
  private resetToDefaults(): void {
    this._maxConcurrent = DEFAULT_MAX_CONCURRENT;
    this.defaultMaxTurns = undefined;
    this._wrapUpTurns = DEFAULT_WRAP_UP_TURNS;
    this._maxModelTextChars = DEFAULT_MAX_MODEL_TEXT_CHARS;
    this._maxUpdateMessageChars = DEFAULT_UPDATE_MESSAGE_MAX_LENGTH;
    this._consumedSessionRetentionMinutes = DEFAULT_CONSUMED_RETENTION_MINUTES;
    this._unconsumedSessionRetentionMinutes = DEFAULT_UNCONSUMED_RETENTION_MINUTES;
    this._abortAllOnInterrupt = DEFAULT_ABORT_ALL_ON_INTERRUPT;
    this._midRunUpdates = DEFAULT_MID_RUN_UPDATES;
    this._excludedExtensionPackages = [];
    this._promptInheritance = {};
  }

  /**
   * Snapshot current in-memory values for persistence.
   * `defaultMaxTurns` uses 0 as the on-disk marker for unlimited (undefined).
   */
  snapshot(): SettingsSnapshot {
    const snapshot: SettingsSnapshot = {
      maxConcurrent: this._maxConcurrent,
      defaultMaxTurns: this._defaultMaxTurns ?? 0,
      wrapUpTurns: this._wrapUpTurns,
      maxModelTextChars: this._maxModelTextChars,
      maxUpdateMessageChars: this._maxUpdateMessageChars,
      consumedSessionRetentionMinutes: this._consumedSessionRetentionMinutes,
      unconsumedSessionRetentionMinutes: this._unconsumedSessionRetentionMinutes,
      abortAllOnInterrupt: this._abortAllOnInterrupt,
      midRunUpdates: this._midRunUpdates,
    };
    if (this._excludedExtensionPackages.length > 0) {
      snapshot.excludedExtensionPackages = [...this._excludedExtensionPackages];
    }
    if (Object.keys(this._promptInheritance).length > 0) {
      snapshot.promptInheritance = { ...this._promptInheritance };
    }
    return snapshot;
  }

  /**
   * Set maxConcurrent, notify interested parties, persist, and return the toast.
   * Owns the full consequence chain so callers just say what they want.
   */
  applyMaxConcurrent(n: number): { message: string; level: "info" | "warning" } {
    this.maxConcurrent = n; // setter normalizes: max(1, n)
    this.onMaxConcurrentChanged?.();
    return this.saveAndNotify(`Max concurrency set to ${this.maxConcurrent}`);
  }

  /** Set defaultMaxTurns, persist when project resources are enabled, and return the toast. */
  applyDefaultMaxTurns(n: number): { message: string; level: "info" | "warning" } {
    this.defaultMaxTurns = n;
    const label = this.defaultMaxTurns === 0 ? "unlimited" : String(this.defaultMaxTurns);
    return this.saveAndNotify(`Default max turns set to ${label}`);
  }

  /**
   * Set wrapUpTurns, persist, and return the toast.
   */
  applyWrapUpTurns(n: number): { message: string; level: "info" | "warning" } {
    this.wrapUpTurns = n; // setter normalizes: max(1, n)
    return this.saveAndNotify(`Wrap-up turns set to ${this.wrapUpTurns}`);
  }

  /** Set the per-message model-text cap, persist, and return the toast. */
  applyMaxModelTextChars(n: number): { message: string; level: "info" | "warning" } {
    this.maxModelTextChars = n;
    return this.saveAndNotify(`Model message cap set to ${this.maxModelTextChars} characters`);
  }

  /** Set the notify_parent message cap, persist, and return the toast. */
  applyMaxUpdateMessageChars(n: number): { message: string; level: "info" | "warning" } {
    this.maxUpdateMessageChars = n;
    return this.saveAndNotify(`Mid-run update cap set to ${this.maxUpdateMessageChars} characters`);
  }

  /** Set the consumed-session retention window (minutes), persist, and return the toast. */
  applyConsumedSessionRetentionMinutes(n: number): { message: string; level: "info" | "warning" } {
    this.consumedSessionRetentionMinutes = n; // setter normalizes: clamp [1, ceiling]
    return this.saveAndNotify(`Consumed-session retention set to ${this.consumedSessionRetentionMinutes} min`);
  }

  /** Set the unconsumed-session retention window (minutes), persist, and return the toast. */
  applyUnconsumedSessionRetentionMinutes(n: number): { message: string; level: "info" | "warning" } {
    this.unconsumedSessionRetentionMinutes = n; // setter normalizes: clamp [1, ceiling]
    return this.saveAndNotify(`Unconsumed-session retention set to ${this.unconsumedSessionRetentionMinutes} min`);
  }

  /**
   * Flip whether a parent interrupt (ESC) aborts every subagent, persist, and
   * return the toast. The manager owns the negation so callers just say "flip it".
   */
  toggleAbortAllOnInterrupt(): { message: string; level: "info" | "warning" } {
    this._abortAllOnInterrupt = !this._abortAllOnInterrupt;
    return this.saveAndNotify(
      `Abort all subagents on ESC: ${this._abortAllOnInterrupt ? "on" : "off"}`,
    );
  }

  get midRunUpdates(): boolean {
    return this._midRunUpdates;
  }

  /**
   * Flip whether a background child may interrupt the parent with a mid-run
   * update, persist, and return the toast.
   */
  toggleMidRunUpdates(): { message: string; level: "info" | "warning" } {
    this._midRunUpdates = !this._midRunUpdates;
    return this.saveAndNotify(
      `Mid-run updates from background subagents: ${this._midRunUpdates ? "on" : "off"}`,
    );
  }

  /**
   * Persist the current snapshot, emit `subagents:settings_changed`,
   * and return the toast the UI should display.
   */
  saveAndNotify(successMsg: string): { message: string; level: "info" | "warning" } {
    const snap = this.snapshot();
    if (!this.projectResourcesEnabled) {
      this.emit("subagents:settings_changed", { settings: snap, persisted: false });
      return {
        message: `${successMsg} (session only; project resources are disabled)`,
        level: "warning",
      };
    }
    const persisted = saveSettings(snap, this.cwd);
    this.emit("subagents:settings_changed", { settings: snap, persisted });
    return persistToastFor(successMsg, persisted);
  }
}

// Sanity ceilings — prevent hand-edited configs from asking for values that
// make no operational sense (e.g. 1e6 concurrent subagents). Permissive enough
// that any realistic power-user setting passes through.
const MAX_CONCURRENT_CEILING = 1024;
const MAX_TURNS_CEILING = 10_000;
const WRAP_UP_TURNS_CEILING = 1_000;
// Retention windows: 1 minute floor, two-week ceiling (60 * 24 * 14).
const RETENTION_MINUTES_CEILING = 20_160;

/** Clamp a retention window to [1, RETENTION_MINUTES_CEILING] minutes. */
function clampRetentionMinutes(n: number): number {
  return Math.min(RETENTION_MINUTES_CEILING, Math.max(1, n));
}

/** True when a value is an integer minute count within the accepted retention range. */
function isRetentionMinutes(n: unknown): n is number {
  return Number.isInteger(n) && (n as number) >= 1 && (n as number) <= RETENTION_MINUTES_CEILING;
}

/**
 * Tell the operator about settings this version reads differently, so a value
 * that stopped meaning what they wrote does not change behavior silently.
 */
function warnAboutRetiredSettings(settings: SubagentsSettings, hasGraceTurns: boolean): void {
  if (hasGraceTurns) {
    console.warn(
      `[pi-subagents] graceTurns was removed; set wrapUpTurns (turns left when a subagent is warned, default ${DEFAULT_WRAP_UP_TURNS}) instead.`,
    );
  }
  if (isBelowMinimumTurns(settings.defaultMaxTurns)) {
    console.warn(
      `[pi-subagents] defaultMaxTurns ${settings.defaultMaxTurns} is below the minimum of ${MIN_MAX_TURNS}; using ${MIN_MAX_TURNS}.`,
    );
  }
}

/** Drop fields that don't match the expected shape. Silent — garbage becomes absent. */
function sanitize(raw: unknown): GlobalSubagentsSettings {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: GlobalSubagentsSettings = {};
  if (typeof r.allowProjectResources === "boolean") {
    out.allowProjectResources = r.allowProjectResources;
  }
  if (
    Number.isInteger(r.maxConcurrent) &&
    (r.maxConcurrent as number) >= 1 &&
    (r.maxConcurrent as number) <= MAX_CONCURRENT_CEILING
  ) {
    out.maxConcurrent = r.maxConcurrent as number;
  }
  if (
    Number.isInteger(r.defaultMaxTurns) &&
    (r.defaultMaxTurns as number) >= 0 &&
    (r.defaultMaxTurns as number) <= MAX_TURNS_CEILING
  ) {
    out.defaultMaxTurns = r.defaultMaxTurns as number;
  }
  if (
    Number.isInteger(r.wrapUpTurns) &&
    (r.wrapUpTurns as number) >= 1 &&
    (r.wrapUpTurns as number) <= WRAP_UP_TURNS_CEILING
  ) {
    out.wrapUpTurns = r.wrapUpTurns as number;
  }
  if (
    Number.isInteger(r.maxModelTextChars) &&
    (r.maxModelTextChars as number) >= MIN_MODEL_TEXT_CHARS &&
    (r.maxModelTextChars as number) <= MODEL_TEXT_CHARS_CEILING
  ) {
    out.maxModelTextChars = r.maxModelTextChars as number;
  }
  if (
    Number.isInteger(r.maxUpdateMessageChars) &&
    (r.maxUpdateMessageChars as number) >= 1 &&
    (r.maxUpdateMessageChars as number) <= UPDATE_MESSAGE_CHARS_CEILING
  ) {
    out.maxUpdateMessageChars = r.maxUpdateMessageChars as number;
  }
  if ("graceTurns" in r) {
    out.legacyGraceTurns = true;
  }
  if (isRetentionMinutes(r.consumedSessionRetentionMinutes)) {
    out.consumedSessionRetentionMinutes = r.consumedSessionRetentionMinutes;
  }
  if (isRetentionMinutes(r.unconsumedSessionRetentionMinutes)) {
    out.unconsumedSessionRetentionMinutes = r.unconsumedSessionRetentionMinutes;
  }
  if (typeof r.abortAllOnInterrupt === "boolean") {
    out.abortAllOnInterrupt = r.abortAllOnInterrupt;
  }
  if (typeof r.midRunUpdates === "boolean") {
    out.midRunUpdates = r.midRunUpdates;
  }
  if (Array.isArray(r.excludedExtensionPackages)) {
    const sources = r.excludedExtensionPackages
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim())
      .filter(Boolean);
    out.excludedExtensionPackages = [...new Set(sources)];
  }
  const promptInheritance = sanitizePromptInheritance(r.promptInheritance);
  if (promptInheritance) {
    out.promptInheritance = promptInheritance;
  }
  return out;
}

/**
 * Keep only provider entries naming a known strategy, absent when none survive.
 *
 * Settings arrive from JSON, where the declared types are aspirations, so the
 * strategy is checked at run time rather than trusted.
 */
function sanitizePromptInheritance(
  raw: unknown,
): Record<string, PromptInheritance> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rules: Record<string, PromptInheritance> = {};
  for (const [provider, strategy] of Object.entries(raw as Record<string, unknown>)) {
    if (strategy === "full" || strategy === "portable") {
      rules[provider] = strategy;
    }
  }
  return Object.keys(rules).length > 0 ? rules : undefined;
}

function projectPath(cwd: string): string {
  return join(cwd, ".pi", "subagents.json");
}

function settingsSource(agentDir: string, cwd: string): LayeredSettingsSource<GlobalSubagentsSettings> {
  return {
    agentDir,
    cwd,
    filename: "subagents.json",
    sanitize,
    warnLabel: "pi-subagents",
  };
}

/**
 * Load settings without ever letting a project grant itself access.
 * The global opt-in and Pi's trust decision are independent requirements.
 */
export function loadSettingsWithPolicy(
  agentDir: string,
  cwd: string,
  options: SettingsLoadOptions = {},
): LoadedSettings {
  const source = settingsSource(agentDir, cwd);
  const global = loadGlobalSettings(source);
  const allowProjectResources = global.allowProjectResources === true;
  const project = loadProjectSettings(
    source,
    allowProjectResources && options.projectTrusted === true,
  );
  const settings: GlobalSubagentsSettings = { ...global, ...project };
  delete settings.allowProjectResources;
  return { settings, allowProjectResources };
}

/** Load settings with project resources denied unless both policy checks pass. */
export function loadSettings(
  agentDir: string,
  cwd: string,
  options: SettingsLoadOptions = {},
): SubagentsSettings {
  return loadSettingsWithPolicy(agentDir, cwd, options).settings;
}

/**
 * Write project-local settings. Global is never touched from code.
 * Returns `true` on success, `false` if the write (or mkdir) failed so the
 * caller can surface a warning — persistence isn't fatal but isn't silent.
 */
export function saveSettings(s: SubagentsSettings, cwd: string): boolean {
  const path = projectPath(cwd);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(s, null, 2), "utf-8");
    return true;
  } catch {
    return false;
  }
}

/**
 * Format the user-facing toast for a settings mutation. Pure function —
 * routes the success/failure of `saveSettings` into the right message + level
 * so the UI layer (index.ts) stays a thin wire between input and notification.
 */
export function persistToastFor(
  successMsg: string,
  persisted: boolean,
): { message: string; level: "info" | "warning" } {
  return persisted
    ? { message: successMsg, level: "info" }
    : { message: `${successMsg} (session only; failed to persist)`, level: "warning" };
}
