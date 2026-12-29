/**
 * pi-subagents: A pi extension providing focused, in-process autonomous subagents.
 *
 * Tools:
 *   subagent:             LLM-callable: spawn a subagent
 *   get_subagent_result:  LLM-callable: check background subagent status/result
 *   steer_subagent:       LLM-callable: send a steering message to a running subagent
 *
 * Commands:
 */

import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionAPI,
  getAgentDir,
  loadProjectContextFiles,
  ModelRegistry as SdkModelRegistry,
  ModelRuntime,
  type ResourceLoader,
  SessionManager,
  SettingsManager as SdkSettingsManager,
} from "@earendil-works/pi-coding-agent";

import { AgentTypeRegistry } from "#src/config/agent-types";
import { loadCustomAgents } from "#src/config/custom-agents";
import { debugLog } from "#src/debug";
import {
  InterruptHandler,
  SessionLifecycleHandler,
  WidgetEventsHandler,
} from "#src/handlers/index";
import { createChildLifecyclePublisher } from "#src/lifecycle/child-lifecycle";
import { ConcurrencyLimiter } from "#src/lifecycle/concurrency-limiter";
import {
  createSubagentSession,
  type SubagentSessionDeps,
} from "#src/lifecycle/create-subagent-session";
import { SubagentManager } from "#src/lifecycle/subagent-manager";
import { CompositeSubagentObserver } from "#src/observation/composite-subagent-observer";
import {
  type NotificationDetails,
  NotificationManager,
  type UpdateDetails,
  type WorkspaceNoticeDetails,
} from "#src/observation/notification";
import { SubagentEventsObserver } from "#src/observation/subagent-events-observer";
import { createSubagentRuntime } from "#src/runtime";
import {
  deriveServiceCallerContext,
  publishSubagentsService,
  type ServiceCallerContext,
  unpublishSubagentsService,
} from "#src/service/service";
import { SubagentsServiceAdapter } from "#src/service/service-adapter";
import { detectEnv } from "#src/session/env";
import { resolveModel } from "#src/session/model-resolver";
import { createExcludedPackagesStorage } from "#src/session/package-exclusions";
import { createProjectContextLoader } from "#src/session/project-context";
import { buildAgentPrompt } from "#src/session/prompts";
import { inheritRegisteredProviders } from "#src/session/provider-inheritance";
import { deriveSubagentSessionDir } from "#src/session/session-dir";
import { SettingsManager } from "#src/settings";
import { AgentTool } from "#src/tools/agent-tool";
import { GetResultTool } from "#src/tools/get-result-tool";
import { SteerTool } from "#src/tools/steer-tool";
import { AgentWidget } from "#src/ui/agent-widget";
import {
  createNotificationRenderer,
  createUpdateRenderer,
  createWorkspaceNoticeRenderer,
} from "#src/ui/notification-renderer";
import { SessionNavigatorHandler } from "#src/ui/session-navigator";
import { SubagentsSettingsHandler } from "#src/ui/subagents-settings";

export default function (pi: ExtensionAPI) {
  // ---- Register custom notification renderer ----
  pi.registerMessageRenderer<NotificationDetails>(
    "subagent-notification",
    createNotificationRenderer(),
  );
  pi.registerMessageRenderer<UpdateDetails>(
    "subagent-update",
    createUpdateRenderer(),
  );
  pi.registerMessageRenderer<WorkspaceNoticeDetails>(
    "subagent-workspace-notice",
    createWorkspaceNoticeRenderer(),
  );

  // ---- Runtime: session context and parent prompt state ----
  const runtime = createSubagentRuntime();

  // Settings callbacks are immediate except while a session transition is being assembled.
  let settingsCallbackBatch: Array<() => void> | undefined;
  const dispatchSettingsCallback = (callback: () => void): void => {
    if (settingsCallbackBatch) {
      settingsCallbackBatch.push(callback);
    } else {
      callback();
    }
  };

  // Settings: owns the operational values and handles load/save/emit.
  const settings = new SettingsManager({
    emit: (event, payload) =>
      dispatchSettingsCallback(() => pi.events.emit(event, payload)),
    cwd: process.cwd(),
    agentDir: getAgentDir(),
    onMaxConcurrentChanged: () => limiter.recheck(),
  });

  // ---- Notification system ----
  // Owns completion nudges and live-activity cleanup. The widget detects finished
  // agents itself (AgentWidget.update self-seeds), so NotificationManager has no
  // widget dependency — keeping the construction graph a cycle-free DAG.
  const notifications = new NotificationManager(
    (msg, opts) => pi.sendMessage(msg, opts),
    settings,
  );

  // Gate nudge delivery on the parent's agent run. agent_settled fires exactly
  // once per run (from a finally block, so it also covers error and abort),
  // whereas agent_end fires once per run segment — retries, auto-compaction and
  // followUp continuations each emit one.
  pi.on("agent_start", () => notifications.onParentAgentStart());
  pi.on("agent_settled", () => notifications.onParentAgentSettled());

  // Construct the limiter before the initial load: a non-default global limit
  // notifies it during resetToDefaults, so the callback must be safe to run then.
  // The predicate holds every recheck while a session callback batch is active.
  const limiter = new ConcurrencyLimiter(
    () => settings.maxConcurrent,
    () => settingsCallbackBatch !== undefined,
  );
  settings.load();
  const registry = new AgentTypeRegistry(() =>
    loadCustomAgents(settings.cwd, {
      project: settings.projectResourcesEnabled,
    }),
  );

  // Observer: receives agent lifecycle notifications and dispatches events/notifications.
  const eventsObserver = new SubagentEventsObserver({
    emit: (channel, data) => pi.events.emit(channel, data),
    appendEntry: (customType, data) => pi.appendEntry(customType, data),
    notifications,
  });

  // Fan-out observer: lets the widget subscribe as a second lifecycle consumer
  // while the manager keeps its single-observer contract. The widget is added
  // after construction (it needs the manager); the manager consults the observer
  // only at spawn time, so registering late is safe.
  const observer = new CompositeSubagentObserver([eventsObserver]);

  const subagentSessionDeps: SubagentSessionDeps = {
    io: {
      detectEnv,
      getAgentDir,
      createResourceLoader: (opts) => new DefaultResourceLoader(opts),
      deriveSessionDir: deriveSubagentSessionDir,
      createSessionManager: (cwd, dir) => {
        const sessionManager = SessionManager.create(cwd, dir);
        // The SDK creates the directory with its default mode, and only with the first transcript.
        // Keep the package-owned tasks directory private, including temp fallbacks.
        mkdirSync(dir, { recursive: true });
        chmodSync(dir, 0o700);
        return sessionManager;
      },
      // Pi treats an unstated project as trusted, so the child's decision is
      // always forwarded: an untrusted parent's child loads no project
      // settings, extensions, or skills.
      createSettingsManager: (cwd, dir, options) =>
        SdkSettingsManager.create(cwd, dir, options),
      // The exclusion policy is resolved here, at the composition root, so the
      // assembly factory stays free of it and gets a ready-made settings view.
      createLoaderSettingsManager: (parent) => {
        const excluded = new Set(settings.excludedExtensionPackages);
        if (excluded.size === 0) {
          return parent;
        }
        return SdkSettingsManager.fromStorage(
          createExcludedPackagesStorage(parent, excluded),
          {
            projectTrusted: parent.isProjectTrusted(),
          },
        );
      },
      // The factory states its collaborators as narrow structural contracts so
      // it can be tested with plain stubs. Here at the composition root the
      // values really are the SDK objects, so widen those three and let every
      // other option type-check against the SDK signature.
      createSession: async ({
        modelRegistry,
        resourceLoader,
        sessionManager,
        ...rest
      }) => {
        // Pi builds the child a fresh ModelRuntime whenever it is not given
        // one, and runtime registrations live on the instance rather than in
        // models.json or auth.json — so the child would lose every provider the
        // parent registered via pi.registerProvider. Build the runtime here
        // instead and replay those registrations onto it. The child keeps its
        // own pool, so a child-loaded extension cannot mutate the parent's
        // (Refs #812). The path derivation mirrors the SDK's own.
        const childRuntime = await ModelRuntime.create({
          authPath: join(rest.agentDir, "auth.json"),
          modelsPath: join(rest.agentDir, "models.json"),
        });
        const childRegistry = new SdkModelRegistry(childRuntime);
        inheritRegisteredProviders(modelRegistry as SdkModelRegistry, {
          registerNative: (provider) => {
            childRegistry.registerProvider(provider);
          },
          registerConfigured: (id, config) => {
            childRegistry.registerProvider(id, config);
          },
        });
        return createAgentSession({
          ...rest,
          sessionManager: sessionManager as SessionManager,
          resourceLoader: resourceLoader as ResourceLoader,
          modelRuntime: childRuntime,
        });
      },
      assemblerIO: {
        buildAgentPrompt,
        // Pi's own discovery, pointed at whichever directory the child runs in.
        loadProjectContext: createProjectContextLoader(
          loadProjectContextFiles,
          getAgentDir(),
        ),
      },
    },
    exec: (cmd, args, opts) => pi.exec(cmd, args, opts),
    registry,
    lifecycle: createChildLifecyclePublisher((channel, data) =>
      pi.events.emit(channel, data),
    ),
    // Resolved here, at the composition root, so the assembly factory stays
    // free of the policy and gets a ready-made settings view — the same shape
    // the extension-exclusion policy reaches it in. It is a resolver rather
    // than a value because only the assembler knows the child's provider.
    resolvePromptInheritance: (provider) =>
      settings.promptInheritanceFor(provider),
    // Read per child rather than once: an MCP server connects in the
    // background, so its tools register after this extension loads.
    listParentToolNames: () => pi.getAllTools().map((tool) => tool.name),
    getMaxUpdateMessageChars: () => settings.maxUpdateMessageChars,
  };

  const manager = new SubagentManager({
    createSubagentSession: (params) =>
      createSubagentSession(params, subagentSessionDeps),
    baseCwd: process.cwd(),
    observer,
    limiter,
    getRunConfig: () => settings,
    getRetentionPolicy: () => settings,
    registry,
  });

  // Typed service published via Symbol.for() only after session lineage is known.
  // Consumers: const { getSubagentsService } = await import("@andornaut/pi-subagents");
  let service: SubagentsServiceAdapter | undefined;
  let serviceOwner: ServiceCallerContext | undefined;

  const lifecycle = new SessionLifecycleHandler(
    runtime,
    manager,
    () => notifications.dispose(),
    () => {
      const publishedService = service;
      const owner = serviceOwner;
      service = undefined;
      serviceOwner = undefined;
      if (publishedService && owner) {
        unpublishSubagentsService(publishedService, owner);
      }
    },
    (message, options) => pi.sendMessage(message, options),
    settings,
  );

  // Live widget: constructed after the manager (it polls listAgents()) and
  // registered as a lifecycle observer so it self-drives its update timer.
  const widget = new AgentWidget(manager, registry);
  observer.add(widget);

  // Give the widget its UI context and its turn ticks. Pi fans an event out to
  // every handler an extension registers for it, so these take their own
  // registrations rather than sharing a lambda with an unrelated concern.
  const widgetEvents = new WidgetEventsHandler(widget);

  // Project trust does not exist during extension loading. Resolve policy,
  // directory, registry, runtime, and tool before releasing settings callbacks.
  pi.on("session_start", async (event, ctx) => {
    const batch: Array<() => void> = [];
    const previousBatch = settingsCallbackBatch;
    settingsCallbackBatch = batch;
    let transitionFailed = false;
    let transitionError: unknown;
    let transitionReady = false;
    try {
      settings.load({ cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted() });
      manager.setBaseCwd(ctx.cwd);
      try {
        registry.reload();
      } finally {
        // A bad agent file leaves fail-closed defaults. Refresh the catalog and
        // advance the runtime even when reload throws.
        registerAgentTool();
        const owner = deriveServiceCallerContext(ctx.sessionManager);
        const candidate = new SubagentsServiceAdapter(
          manager,
          resolveModel,
          runtime,
          pi.events,
          owner,
        );
        if (publishSubagentsService(candidate, owner)) {
          service = candidate;
          serviceOwner = owner;
        }
        // Lifecycle installs the runtime context synchronously before clearCompleted() can yield.
        transitionReady = true;
        await lifecycle.handleSessionStart(event, ctx);
      }
    } catch (err) {
      transitionFailed = true;
      transitionError = err;
    }
    // eslint-disable-next-line require-atomic-updates -- This restores the batch saved above.
    settingsCallbackBatch = previousBatch;

    const callbackErrors: unknown[] = [];
    const deliver = (callback: () => void): void => {
      try {
        callback();
      } catch (err) {
        callbackErrors.push(err);
      }
    };
    // Release admissions after the state handoff and before notifications that can reenter.
    if (transitionReady && !previousBatch) {
      deliver(() => limiter.recheck());
    }
    if (transitionReady) {
      if (previousBatch) {
        previousBatch.push(...batch);
      } else {
        for (const callback of batch) {
          deliver(callback);
        }
      }
    }
    if (transitionFailed) {
      for (const error of callbackErrors) {
        debugLog("session transition callback", error);
      }
      throw transitionError;
    }
    if (callbackErrors.length > 0) {
      for (const error of callbackErrors.slice(1)) {
        debugLog("session transition callback", error);
      }
      throw callbackErrors[0];
    }
  });
  pi.on("session_start", (event, ctx) =>
    widgetEvents.handleSessionStart(event, ctx),
  );
  pi.on("session_before_switch", () => lifecycle.handleSessionBeforeSwitch());
  pi.on("session_shutdown", (event) => lifecycle.handleSessionShutdown(event));
  // Registered after the lifecycle handler on purpose. Pi awaits an extension's
  // handlers for an event in registration order, so the widget is torn down once
  // `abortAll()` and the awaited `manager.dispose()` have finished — no terminal
  // transition is left to drive an `update()` at a half-disposed widget.
  pi.on("session_shutdown", () => widgetEvents.handleSessionShutdown());

  // Capture the prompt parts Pi assembled for the parent's turn. This is the
  // only event carrying them — `getSystemPromptOptions()` is attached to a
  // command context, not to the session context the runtime holds — and a spawn
  // renders the parent's portable identity from the latest capture.
  pi.on("before_agent_start", (event) => {
    runtime.setSystemPromptOptions(event.systemPromptOptions);
  });

  // Abort all subagents when the parent agent loop is interrupted (ESC), unless
  // the user has turned that policy off. The predicate is read at abort time.
  const interrupt = new InterruptHandler(
    manager,
    () => settings.abortAllOnInterrupt,
  );
  pi.on("turn_start", (_event, ctx) => interrupt.handleTurnStart(ctx));
  pi.on("turn_start", () => widgetEvents.handleTurnStart());

  // ---- Subagent tool ----

  const registerAgentTool = () => {
    pi.registerTool(
      new AgentTool(
        manager,
        runtime,
        settings,
        registry,
        getAgentDir(),
      ).toToolDefinition(),
    );
  };
  registerAgentTool();
  // Settings changes can alter the configured default max turns and subagent
  // wording. Re-register immediately so the schema never advertises a stale value.
  pi.events.on("subagents:settings_changed", registerAgentTool);

  // ---- get_subagent_result tool ----

  pi.registerTool(
    new GetResultTool(manager, registry, settings).toToolDefinition(),
  );

  // ---- steer_subagent tool ----

  pi.registerTool(
    new SteerTool(manager, pi.events, settings).toToolDefinition(),
  );

  // ---- /subagents:settings command ----

  const subagentsSettings = new SubagentsSettingsHandler(settings);

  pi.registerCommand("subagents:settings", {
    description:
      "Configure subagent settings (concurrency, turn and message limits, retention, interrupt policy)",
    handler: async (_args, ctx) => {
      await subagentsSettings.handle({ ui: ctx.ui });
    },
  });

  // ---- /subagents:sessions command ----

  const sessionNavigator = new SessionNavigatorHandler();

  pi.registerCommand("subagents:sessions", {
    description: "View a subagent's session transcript (read-only)",
    handler: async (_args, ctx) => {
      await sessionNavigator.handle({
        ui: ctx.ui,
        agents: manager.listAgents(),
        registry,
        cwd: ctx.cwd,
        readFile: (path) => readFileSync(path, "utf8"),
        sessionEntries: ctx.sessionManager.getEntries(),
      });
    },
  });
}
