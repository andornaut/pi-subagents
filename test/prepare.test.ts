import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = join(import.meta.dirname, "../scripts/prepare.mjs");

describe("prepare", () => {
  let dir: string;
  let marker: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pi-subagents-prepare-"));
    marker = join(dir, "husky-called");
    const husky = join(dir, "husky");
    writeFileSync(husky, `#!/bin/sh\nprintf called > "${marker}"\n`);
    chmodSync(husky, 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const prepare = (omit: string | undefined) =>
    spawnSync(process.execPath, [SCRIPT], {
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`,
        npm_config_omit: omit,
      },
    });

  it("runs husky when dev dependencies are installed", () => {
    expect(prepare(undefined).status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  });

  it("skips husky when npm omits dev dependencies", () => {
    expect(prepare("dev").status).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });
});
