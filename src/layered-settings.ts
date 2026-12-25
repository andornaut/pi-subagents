/**
 * Generic layered settings loader for Pi extensions.
 *
 * Extensions that store configuration in JSON files under a global agent
 * directory and a per-project `.pi/` folder share the same three-step idiom:
 *
 *   1. Read the global file (`<agentDir>/<filename>`).
 *   2. Read the project file (`<cwd>/.pi/<filename>`) only after explicit authorization.
 *   3. Merge them — project wins on conflicts — and return the result.
 *
 * Project access is denied by default. Both layers are optional: a missing file
 * is silent (`{}`), and an authorized file that cannot be parsed warns to stderr
 * and is treated as absent so startup proceeds normally. A denied project file
 * is not read and produces no warning.
 *
 * ## Usage
 *
 * ```typescript
 * import { loadLayeredSettings, type LayeredSettingsSource } from "@andornaut/pi-subagents/settings";
 *
 * interface MyConfig { enabled?: boolean; limit?: number }
 *
 * function sanitize(raw: unknown): Partial<MyConfig> {
 *   if (!raw || typeof raw !== "object") return {};
 *   const r = raw as Record<string, unknown>;
 *   const out: Partial<MyConfig> = {};
 *   if (typeof r.enabled === "boolean") out.enabled = r.enabled;
 *   if (typeof r.limit === "number") out.limit = r.limit;
 *   return out;
 * }
 *
 * // Only after your own trust and directory policy authorizes project access:
 * const config = loadLayeredSettings<MyConfig>({
 *   agentDir,     // e.g. from the Pi runtime env — the agent home directory
 *   cwd,          // project root — project file is at <cwd>/.pi/<filename>
 *   filename: "my-extension.json",
 *   sanitize,
 *   warnLabel: "my-extension",
 * }, true);
 * ```
 *
 * @public
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Parameters for one layered settings load: describes where the files live,
 * how to validate their contents, and what label to use in warnings.
 *
 * @public
 */
export interface LayeredSettingsSource<T> {
  /** Directory holding the global settings file (typically the Pi agent dir). */
  agentDir: string;
  /** Project root; the project file lives at `<cwd>/.pi/<filename>`. */
  cwd: string;
  /** Base filename for both layers, e.g. `"subagents.json"`. */
  filename: string;
  /**
   * Validate and coerce parsed JSON into a partial settings object.
   * Unknown or invalid fields should be silently dropped — return `{}` for
   * unrecognised shapes. Never throw.
   */
  sanitize: (raw: unknown) => Partial<T>;
  /**
   * Short label used in the malformed-file warning prefix,
   * e.g. `"pi-subagents"` → `"[pi-subagents] Ignoring malformed settings at …"`.
   */
  warnLabel: string;
}

/**
 * Load merged layered settings: global provides defaults, authorized project overrides.
 * The second argument defaults to `false`, so the project layer is denied unless
 * the caller explicitly authorizes it after its own trust and directory checks.
 *
 * - A missing file is silent — returns `{}` for that layer.
 * - An authorized file that cannot be parsed warns to stderr and returns `{}` for
 *   that layer, so startup proceeds normally. A denied project file is not read.
 * - The two layers are merged with a shallow spread; authorized project keys win.
 *
 * Throws nothing. Authorized error conditions produce a warning and fall back to `{}`.
 *
 * @public
 */
export function loadLayeredSettings<T>(
  source: LayeredSettingsSource<T>,
  projectAuthorized = false,
): Partial<T> {
  const global = loadGlobalSettings(source);
  const project = loadProjectSettings(source, projectAuthorized);
  return { ...global, ...project };
}

/**
 * Load only the operator-controlled global layer.
 *
 * Project policy must be decided from this layer before any project file is
 * read; a project cannot opt itself into its own configuration.
 *
 * @public
 */
export function loadGlobalSettings<T>(
  source: LayeredSettingsSource<T>,
): Partial<T> {
  const { agentDir, filename, sanitize, warnLabel } = source;
  return readLayer(join(agentDir, filename), sanitize, warnLabel);
}

/**
 * Load only the project layer after explicit authorization. The second argument
 * defaults to `false`; a denied call returns `{}` without reading or warning.
 *
 * @public
 */
export function loadProjectSettings<T>(
  source: LayeredSettingsSource<T>,
  projectAuthorized = false,
): Partial<T> {
  if (!projectAuthorized) {
    return {};
  }
  const { cwd, filename, sanitize, warnLabel } = source;
  return readLayer(join(cwd, ".pi", filename), sanitize, warnLabel);
}

// ── Private helpers ──────────────────────────────────────────────────────────

/**
 * Read one settings file. Missing → `{}` (silent). Malformed → `{}` + warn.
 */
function readLayer<T>(
  path: string,
  sanitize: (raw: unknown) => Partial<T>,
  warnLabel: string,
): Partial<T> {
  if (!existsSync(path)) {
    return {};
  }
  try {
    return sanitize(JSON.parse(readFileSync(path, "utf-8")));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(
      `[${warnLabel}] Ignoring malformed settings at ${path}: ${reason}`,
    );
    return {};
  }
}
