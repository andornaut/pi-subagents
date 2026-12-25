import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = mkdtempSync(join(tmpdir(), "andornaut-pi-subagents-policy-"));
const agentDir = join(root, "agent");
const homeDir = join(root, "home");
const extensionPath = fileURLToPath(
  new URL("../src/index.ts", import.meta.url),
);
const originalHome = process.env.HOME;
const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
mkdirSync(agentDir, { recursive: true });
mkdirSync(homeDir, { recursive: true });
process.env.HOME = homeDir;
process.env.PI_CODING_AGENT_DIR = agentDir;

const {
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  createAgentSession,
} = await import("@earendil-works/pi-coding-agent");

const model = {
  id: "claude-opus-5-6",
  name: "Claude Opus 5.6 (inert verification fixture)",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "https://invalid.invalid",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200000,
  maxTokens: 8192,
};

function createVerificationContext(cwd, trusted) {
  const settingsManager = SettingsManager.create(cwd, agentDir, {
    projectTrusted: trusted,
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    additionalExtensionPaths: [extensionPath],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  return { settingsManager, resourceLoader };
}

async function verifyCase(
  name,
  { globalMaxConcurrent, globalOptIn, malformedProjectSettings, trusted },
) {
  const projectDir = join(root, name);
  const originalCwd = process.cwd();
  mkdirSync(projectDir, { recursive: true });
  process.chdir(projectDir);
  mkdirSync(join(projectDir, ".pi", "agents"), { recursive: true });
  writeFileSync(
    join(projectDir, ".pi", "agents", "project-only.md"),
    "---\ndescription: PROJECT-MARKER\n---\n\nProject prompt.",
  );
  writeFileSync(
    join(projectDir, ".pi", "subagents.json"),
    malformedProjectSettings
      ? "not valid JSON {"
      : JSON.stringify({ maxConcurrent: 2 }),
  );
  const globalSettingsPath = join(agentDir, "subagents.json");
  rmSync(globalSettingsPath, { force: true });
  const globalSettings = {};
  if (globalOptIn) {
    globalSettings.allowProjectResources = true;
  }
  if (globalMaxConcurrent !== undefined) {
    globalSettings.maxConcurrent = globalMaxConcurrent;
  }
  if (Object.keys(globalSettings).length > 0) {
    writeFileSync(globalSettingsPath, JSON.stringify(globalSettings));
  }

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map(String).join(" "));
  };
  let session;
  try {
    const { resourceLoader, settingsManager } = createVerificationContext(
      projectDir,
      trusted,
    );
    await resourceLoader.reload();
    ({ session } = await createAgentSession({
      cwd: projectDir,
      agentDir,
      settingsManager,
      resourceLoader,
      sessionManager: SessionManager.inMemory(projectDir),
      model,
      noTools: "builtin",
    }));
    await session.bindExtensions({ mode: "print" });
    const tool = session
      .getAllTools()
      .find((candidate) => candidate.name === "subagent");
    assert.ok(tool, `${name}: subagent tool did not load`);
    const description = tool.description ?? "";
    const policyWarnings = warnings.filter((warning) =>
      warning.includes("[pi-subagents]"),
    );
    return {
      name,
      toolLoaded: true,
      projectMarkerPresent: description.includes("PROJECT-MARKER"),
      malformedSettingsWarningPresent: policyWarnings.some((warning) =>
        warning.includes("Ignoring malformed settings"),
      ),
    };
  } finally {
    // eslint-disable-next-line require-atomic-updates -- This restores the saved function.
    console.warn = originalWarn;
    session?.dispose();
    process.chdir(originalCwd);
  }
}

async function verifyCrossDirectoryCase() {
  const processDir = join(root, "cross-process-a");
  const sessionDir = join(root, "cross-session-b");
  for (const [dir, agent, marker, settings] of [
    [processDir, "process-only", "PROCESS-MARKER", "not valid JSON {"],
    [
      sessionDir,
      "session-only",
      "SESSION-MARKER",
      JSON.stringify({ maxConcurrent: 2 }),
    ],
  ]) {
    mkdirSync(join(dir, ".pi", "agents"), { recursive: true });
    writeFileSync(
      join(dir, ".pi", "agents", `${agent}.md`),
      `---\ndescription: ${marker}\n---\n\nProject prompt.`,
    );
    writeFileSync(join(dir, ".pi", "subagents.json"), settings);
  }
  writeFileSync(
    join(agentDir, "subagents.json"),
    JSON.stringify({ allowProjectResources: true }),
  );

  const originalCwd = process.cwd();
  const originalWarn = console.warn;
  const warnings = [];
  let session;
  try {
    process.chdir(processDir);
    console.warn = (...args) => {
      warnings.push(args.map(String).join(" "));
    };
    const { resourceLoader, settingsManager } = createVerificationContext(
      sessionDir,
      true,
    );
    await resourceLoader.reload();
    ({ session } = await createAgentSession({
      cwd: sessionDir,
      agentDir,
      settingsManager,
      resourceLoader,
      sessionManager: SessionManager.inMemory(sessionDir),
      model,
      noTools: "builtin",
    }));
    await session.bindExtensions({ mode: "print" });
    const tool = session
      .getAllTools()
      .find((candidate) => candidate.name === "subagent");
    assert.ok(tool, "cross-directory: subagent tool did not load");
    const description = tool.description ?? "";
    return {
      name: "cross-directory-trusted-session",
      toolLoaded: true,
      sessionMarkerPresent: description.includes("SESSION-MARKER"),
      processMarkerPresent: description.includes("PROCESS-MARKER"),
      malformedSettingsWarningPresent: warnings.some(
        (warning) =>
          warning.includes("[pi-subagents]") &&
          warning.includes("Ignoring malformed settings"),
      ),
    };
  } finally {
    // eslint-disable-next-line require-atomic-updates -- This restores the saved function.
    console.warn = originalWarn;
    session?.dispose();
    process.chdir(originalCwd);
  }
}

try {
  const results = [];
  results.push(
    await verifyCase("default-denied", {
      trusted: true,
      globalOptIn: false,
      malformedProjectSettings: true,
    }),
  );
  results.push(
    await verifyCase("opt-in-untrusted", {
      trusted: false,
      globalOptIn: true,
      malformedProjectSettings: true,
    }),
  );
  results.push(
    await verifyCase("opt-in-trusted", {
      trusted: true,
      globalOptIn: true,
      malformedProjectSettings: false,
    }),
  );
  results.push(
    await verifyCase("global-concurrency-16", {
      trusted: true,
      globalOptIn: false,
      globalMaxConcurrent: 16,
      malformedProjectSettings: true,
    }),
  );

  assert.equal(
    results[0].projectMarkerPresent,
    false,
    "default case read a project agent",
  );
  assert.equal(
    results[0].malformedSettingsWarningPresent,
    false,
    "default case read project settings",
  );
  assert.equal(
    results[1].projectMarkerPresent,
    false,
    "untrusted case read a project agent",
  );
  assert.equal(
    results[1].malformedSettingsWarningPresent,
    false,
    "untrusted case read project settings",
  );
  assert.equal(
    results[2].projectMarkerPresent,
    true,
    "authorized case did not load the project agent",
  );
  assert.equal(
    results[2].malformedSettingsWarningPresent,
    false,
    "valid authorized settings warned",
  );
  assert.equal(
    results[3].projectMarkerPresent,
    false,
    "global concurrency case read a project agent",
  );
  assert.equal(
    results[3].malformedSettingsWarningPresent,
    false,
    "global concurrency case read project settings",
  );

  const crossDirectory = await verifyCrossDirectoryCase();
  results.push(crossDirectory);
  assert.equal(
    crossDirectory.sessionMarkerPresent,
    true,
    "trusted session directory was ignored",
  );
  assert.equal(
    crossDirectory.processMarkerPresent,
    false,
    "process directory supplied an agent",
  );
  assert.equal(
    crossDirectory.malformedSettingsWarningPresent,
    false,
    "process directory settings were read",
  );

  console.log(JSON.stringify({ ok: true, results }, null, 2));
} finally {
  if (originalHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = originalHome;
  }
  if (originalAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  }
  rmSync(root, { recursive: true, force: true });
}
