import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { buildPiRpcLaunch, materializePiT3McpExtension } from "@t3tools/provider-pi/server";
import { OMO_TODO_BRIDGE_SOURCE } from "./todo.ts";
import { OMO_SCHEDULE_BRIDGE_SOURCE } from "./schedule.ts";
import { OMO_CODE_ORCHESTRATION_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import { omoPermissionPreset } from "./permissions.ts";
import { OMO_SUBAGENT_TRANSCRIPT_SOURCE } from "./subagents.ts";
import { OMO_RUNTIME_ASSETS_SOURCE } from "./runtimeAssets.ts";
import { OMO_MEMORY_SOURCE } from "./memory.ts";
import { OMO_MODEL_TIMING_SOURCE } from "./modelTiming.ts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import type { ModelSelection } from "@t3tools/contracts";
import {
  OMO_MODEL_PROFILE_CANDIDATES,
  OMO_MODEL_PROFILE_LABELS,
  resolveOmoModelProfile,
} from "../modelProfiles.ts";

export function omoSessionSelection(selection: ModelSelection) {
  return {
    model: selection.model,
    thinking: getModelSelectionStringOptionValue(selection, "thinking"),
  };
}

export const OMO_CHILD_COMPLETION_CONTRACT =
  "\n\n<cox_one_shot_child>\nYou run as a one-shot child task: after your final reply nothing wakes you again, so monitors, background commands and scheduled wake-ups cannot continue your work, and their results are lost. Wait for every command you depend on in the foreground with a bounded timeout, and finish verification, reports and cleanup before your final reply. If work must outlive your reply, say exactly what remains unfinished so your parent can take it over.\n</cox_one_shot_child>";

export const OMO_EXTENSION_SOURCE = `
import { pathToFileURL } from "node:url";
import { Type } from "typebox";
import coxBridge from "./pi-t3-mcp-extension.ts";

${OMO_RUNTIME_ASSETS_SOURCE}
${OMO_MEMORY_SOURCE}
${OMO_MODEL_TIMING_SOURCE}

const profiles = ${JSON.stringify(OMO_MODEL_PROFILE_CANDIDATES)};
const profileLabels = ${JSON.stringify(OMO_MODEL_PROFILE_LABELS)};
const resolveModelProfile = ${resolveOmoModelProfile.toString()};

const excluded = new Set([
  "config-startup", "config-watch", "model-profile", "onboarding", "onboarding-scan",
  "side-panel", "telemetry", "device-service", "feedback", "thread",
  "desktop-toolkit", "computer-use",
]);

export default async function coxOmo(pi) {
  const runtime = await loadCoxOmoRuntimeAssets();
  installOmoModelTiming(pi);
  const { entry, tasks } = runtime;
  pi.on("session_start", (_event, ctx) => runtime.assertNativeSession(ctx));
  const config = JSON.parse(process.env.COX_OMO_TASK_CONFIG || "{}");
  const fixed = JSON.parse(process.env.COX_OMO_FIXED_ROLES || "{}");
  const managed = process.env.COX_OMO_MANAGED_MODELS === "1";
  const allowed = new Set(JSON.parse(process.env.COX_OMO_ALLOWED_MODELS || "[]"));
  let selectionError;
  let selectionBaseline;
  let profileContext;
  let activeProfile;
  const clearProfile = () => { profileContext = undefined; activeProfile = undefined; };
  pi.on("session_before_switch", clearProfile);
  pi.on("session_shutdown", clearProfile);
  pi.rpc.handle("cox.omo.apply-profile", async data => {
    const ctx = profileContext;
    const profile = data?.profile;
    if (!ctx || !Object.hasOwn(profiles, profile) ||
        (await ctx.sessionManager.getEntries()).some(entry => entry.type === "message"))
      return { applied: false, message: "OmO profiles can only select a model for a fresh chat." };
    const selected = resolveModelProfile(profiles[profile], await ctx.modelRegistry.getAvailable(),
      managed ? allowed : undefined, JSON.parse(process.env.COX_OMO_PROFILE_UPSTREAM_IDS || "{}"));
    if (!selected)
      return { applied: false, message: "No available model in this OmO instance matches " + profileLabels[profile] + ". Choose a specific model, or connect a matching model in this instance." };
    if (!(await pi.setSessionModel(selected.model)))
      return { applied: false, message: "OmO could not select the profile model. Choose a specific model to continue." };
    pi.setSessionThinkingLevel(selected.thinking);
    const thinking = pi.getThinkingLevel?.();
    if (thinking !== selected.thinking)
      return { applied: false, message: "OmO did not apply the profile's thinking level. Choose a specific model to continue." };
    activeProfile = { profile, model: selected.model, thinking };
    return { applied: true };
  });
  pi.rpc.handle("cox.omo.prepare", async data => {
    process.env.COX_OMO_SESSION_SELECTION = JSON.stringify(data);
    return { prepared: true };
  });
  pi.on("session_start", async (event, ctx) => {
    if (event.reason === "reload") return;
    selectionError = undefined;
    activeProfile = undefined;
    profileContext = ctx;
    selectionBaseline = { model: ctx.model, thinkingLevel: pi.getThinkingLevel?.() };
    try {
      const selection = JSON.parse(process.env.COX_OMO_SESSION_SELECTION || "{}");
      if (selection.model && selection.model !== "default") {
        if (managed && !allowed.has(selection.model)) throw new Error("The selected model is outside this Cox binding.");
        const model = ctx.modelRegistry.getAvailable().find(model => model.provider + "/" + model.id === selection.model);
        if (!model || !(await pi.setSessionModel(model))) throw new Error("OMO Native could not restore the selected Cox model.");
      }
      if (selection.thinking) pi.setSessionThinkingLevel(selection.thinking);
    } catch (error) {
      selectionError = error instanceof Error ? error.message : String(error);
      ctx.abort("system");
    }
  });
  if (runtime.permissions.parentBinding === "installed-engine") {
    if (!runtime.permissions.decisionModulePath) throw new Error("The selected OMO npm engine has no child permission module.");
    const childPermissions = await import(pathToFileURL(runtime.permissions.decisionModulePath).href);
    if (typeof childPermissions.bindDecisionPreset !== "function" || typeof childPermissions.releaseDecisionPreset !== "function")
      throw new Error("The selected OMO npm engine cannot synchronize native child permissions.");
    let permissionParent;
    const detach = () => {
      if (permissionParent) childPermissions.releaseDecisionPreset(permissionParent);
      permissionParent = undefined;
    };
    const bind = (_event, ctx) => {
      detach();
      if (!ctx?.sessionManager) return;
      permissionParent = ctx.sessionManager;
      childPermissions.bindDecisionPreset({ sessionManager: permissionParent,
        namedPreset: () => pi.getPermissionPreset?.() ?? "ask", launchFlagNamed: () => false,
        recordedPreset: () => undefined });
    };
    pi.on("session_start", bind);
    pi.on("before_agent_start", bind);
    pi.on("session_before_switch", detach);
    pi.on("session_shutdown", detach);
  }
  const registries = new WeakMap();
  const childContract = ${JSON.stringify(OMO_CHILD_COMPLETION_CONTRACT)};
  let nativeTaskRegistered = false;
  const permit = model => model && allowed.has(model.provider + "/" + model.id);
  const scopedRegistry = registry => {
    if (!managed || !registry) return registry;
    let scoped = registries.get(registry);
    if (scoped) return scoped;
    scoped = new Proxy(registry, {
      get(target, key) {
        if (key === "getAvailable" || key === "getAll") return (...args) => target[key](...args).filter(permit);
        if (key === "find" || key === "getModelOfType") return (...args) => {
          const model = target[key](...args);
          return permit(model) ? model : undefined;
        };
        if (["stream", "streamSimple", "complete", "getApiKeyAndHeaders"].includes(key)) return (model, ...args) => {
          if (!permit(model)) throw new Error("The requested model is outside this Cox binding.");
          return target[key](model, ...args);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    registries.set(registry, scoped);
    return scoped;
  };
  let memoryWarning;
  const memory = process.env.COX_OMO_EPHEMERAL === "1" || process.env.COX_OMO_AUTOMATIC_MEMORY === "0"
    ? { name: "memory", register() {} }
    : await createCoxOmoMemoryComponent({ root: runtime.packageRoot, config, env: process.env,
      resolveModule: runtime.resolveModule, resolveImport: runtime.resolveImport, loadModules: runtime.loadModules }).catch(error => {
        memoryWarning = error instanceof Error ? error.message : String(error);
        return { name: "memory", register() {}, diagnostics: [memoryWarning] };
      });
  if (!memoryWarning && Array.isArray(memory.diagnostics) && memory.diagnostics.length)
    memoryWarning = memory.diagnostics.join(" ");
  const components = entry.omoSenpiComponents.filter(c => !excluded.has(c.name) &&
    (c.name !== "task" || process.env.COX_OMO_TOOLS_REQUIRED !== "0")).map(c =>
    c.name === "task" ? tasks.createTaskComponent({ loadConfig: () => ({ config, diagnostics: [], layers: [], sources: [] }) }) :
    c.name === "memory" ? memory : c);
  let bridge;
  const owned = new Proxy(pi, {
    get(target, key) {
      if (key === "registerTool") {
        const register = target.registerTool.bind(target);
        return tool => {
          register(tool.name !== "task" ? tool : { ...tool, execute: (id, params, ...rest) =>
            tool.execute(id, typeof params?.prompt === "string" && !params.prompt.includes(childContract)
              ? { ...params, prompt: params.prompt + childContract } : params, ...rest) });
          if (tool.name === "task") nativeTaskRegistered = true;
        };
      }
      if (key === "registerCommand") {
        const register = target.registerCommand.bind(target);
        return (name, command) => register(name, name !== "btw" ? command : {
          ...command,
          handler: (args, ctx) => {
            if (ctx.mode === "tui") return command.handler(args, ctx);
            const question = args.trim();
            if (!question) {
              ctx.ui.setWidget("btw", undefined);
              const ui = new Proxy(ctx.ui, {
                get(targetUi, property) {
                  if (property === "notify") return () => undefined;
                  const value = Reflect.get(targetUi, property, targetUi);
                  return typeof value === "function" ? value.bind(targetUi) : value;
                },
              });
              return command.handler(args, new Proxy(ctx, {
                get(targetContext, property) {
                  if (property === "ui") return ui;
                  const value = Reflect.get(targetContext, property, targetContext);
                  return typeof value === "function" ? value.bind(targetContext) : value;
                },
              }));
            }
            const ui = new Proxy(ctx.ui, {
              get(targetUi, property) {
                if (property === "notify") return (message, level) => {
                  if (level === "info")
                    ctx.ui.setWidget("btw", ["/btw: " + question, ...String(message).split("\\n")], { placement: "aboveEditor" });
                  else ctx.ui.notify(message, level);
                };
                const value = Reflect.get(targetUi, property, targetUi);
                return typeof value === "function" ? value.bind(targetUi) : value;
              },
            });
            const rpcContext = new Proxy(ctx, {
              get(targetContext, property) {
                if (property === "ui") return ui;
                const value = Reflect.get(targetContext, property, targetContext);
                return typeof value === "function" ? value.bind(targetContext) : value;
              },
            });
            return command.handler(args, rpcContext);
          },
        });
      }
      if (key === "on") return (name, handler, options) => target.on(name, (event, ctx) => {
        const scoped = !managed || !ctx ? ctx : new Proxy(ctx, {
          get(context, property) {
            if (property === "modelRegistry") return scopedRegistry(context.modelRegistry);
            const value = Reflect.get(context, property, context);
            return typeof value === "function" ? value.bind(context) : value;
          },
        });
        return handler(event, scoped);
      }, options);
      if (key === "getFlag") return name => name === "omo-senpi-disabled" ? false : target.getFlag(name);
      if (key === "registerFlag") return (name, options) => {
        if (name === "omo-senpi-disabled" || entry.omoSenpiComponents.some(c => name === "omo-senpi-" + c.name + "-disabled")) return;
        target.registerFlag(name, options);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await entry.composeOmoSenpiExtension(components, { env: { ...process.env, OMO_SENPI_DISABLED: "0" } })(owned);
  bridge = await coxBridge(pi, {
    appendSystemPrompt: true,
    orchestrationInstructions: ${JSON.stringify(OMO_CODE_ORCHESTRATION_INSTRUCTIONS.trim())},
    bridgeInstructions: "Cox tools use their full mcp__cox__<name> names. Only when Cox delegation is explicitly requested or OMO native task cannot provide the required capability, use mcp__cox__orchestrator_capabilities then mcp__cox__delegate_task with the task field, not prompt. Discover optional Cox tools with tool_search using their full names. Generic subagent or parallel requests use OMO native task instead. Never change between native and Cox delegation silently after an error, denial, or exclusion.",
  });
  ${OMO_SCHEDULE_BRIDGE_SOURCE}
  ${OMO_TODO_BRIDGE_SOURCE}
  ${OMO_SUBAGENT_TRANSCRIPT_SOURCE}
  const bindHtmlRoute = () => {
    if (typeof bridge?.callTool !== "function") return;
    pi.events?.emit("senpi:host-tool-route", {
      name: "show_html_page",
      async execute(_id, params, signal) {
        if (typeof bridge?.callTool !== "function") {
          const unavailable = new Error("Host unavailable");
          unavailable.name = "HostToolRouteUnavailable";
          throw unavailable;
        }
        const result = await bridge.callTool("html_render", {
          html: params.html,
          title: params.title,
          ...(params.height === undefined ? {} : { height: params.height }),
        }, signal);
        if (result.isError) return { isError: true, content: result.content, details: {} };
        const structured = result.structuredContent?.structuredContent ?? result.structuredContent;
        return { content: result.content, details: {}, ...(structured === undefined ? {} : { structuredContent: structured }) };
      },
    });
  };
  bindHtmlRoute();
  pi.on("session_start", bindHtmlRoute);
  pi.on("before_agent_start", async (_event, ctx) => {
    if (selectionError) {
      ctx.abort("system");
      throw new Error(selectionError);
    }
    if (!pi.getPermissionPreset?.()) throw new Error("OMO Native's permission system is not active.");
    await pi.session.persistHeaderNow();
    if (activeProfile) {
      const { profile, model, thinking } = activeProfile;
      const current = ctx.model?.provider === model.provider && ctx.model?.id === model.id &&
        pi.getThinkingLevel?.() === thinking;
      ctx.ui.setStatus("cox-omo-model-profile", current ?
        profileLabels[profile] + ": " + (model.name || model.id) + " · " + thinking : undefined);
    }
    if (process.env.COX_OMO_MANAGED_MODELS === "1" && ctx.model?.provider !== "cox")
      throw new Error("This OMO Native instance must use a model from its Cox model service binding.");
    if (ctx.model?.provider && ctx.model?.id) {
      const selected = ctx.model.provider + "/" + ctx.model.id;
      for (const group of ["agents", "categories"]) {
        const explicit = new Set(fixed[group] || []);
        for (const [name, role] of Object.entries(config[group] || {})) {
          if (!explicit.has(name) && Array.isArray(role.models)) role.models.splice(0, role.models.length, selected);
        }
      }
    }
  });
  pi.rpc.handle("cox.omo.ready", async () => {
    if (selectionError) throw new Error(selectionError);
    await bridge.ensureReady().catch(() => undefined);
    const coxOrchestration = bridge.getHealth();
    const tool = pi.getAllTools().find(tool => tool.name === "task");
    const required = process.env.COX_OMO_TOOLS_REQUIRED === "1";
    const nativeTaskStatus = !nativeTaskRegistered ? (pi.getFlag("omo-task") === false ? "disabled" : "unregistered") : !tool || tool.exposure === "hidden" ? "excluded" :
      pi.getActiveTools().includes("task") ? "active" :
      coxOrchestration.searchReady && tool.allowLazyActivation !== false && ["search", "deferred"].includes(tool.exposure) ? "searchable" : "inactive";
    const nativeTaskReady = ["active", "searchable"].includes(nativeTaskStatus);
    const nativeTaskAvailable = !required || nativeTaskReady || ["excluded", "disabled"].includes(nativeTaskStatus);
    const coxRequired = !!process.env.T3_MCP_URL || !!process.env.T3_MCP_BEARER_TOKEN;
    const coxAvailable = !coxRequired || coxOrchestration.available;
    return {
      selectionBaseline,
      ready: (!required || nativeTaskReady) && (!coxRequired || coxOrchestration.coxOrchestrationReady),
      available: nativeTaskAvailable && coxAvailable,
      nativeTaskReady,
      coxOrchestrationReady: coxOrchestration.coxOrchestrationReady,
      nativeTask: { required, registered: nativeTaskRegistered, status: nativeTaskStatus },
      coxOrchestration: { ...coxOrchestration, required: coxRequired },
      ...(memoryWarning ? { memory: { warning: memoryWarning } } : {}),
    };
  });
}
`;

export const materializeOmoExtension: typeof materializePiT3McpExtension = Effect.fn(
  "materializeOmoExtension",
)(function* (cacheDir: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* materializePiT3McpExtension(cacheDir);
  const dest = `${cacheDir.replace(/\\/g, "/")}/cox-omo-extension.ts`;
  const existing = yield* fs.readFileString(dest).pipe(Effect.orElseSucceed(() => ""));
  if (existing !== OMO_EXTENSION_SOURCE) {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const directory = yield* fs.makeTempDirectoryScoped({ directory: cacheDir });
        const temporary = `${directory.replace(/\\/g, "/")}/cox-omo-extension.ts`;
        yield* fs.writeFileString(temporary, OMO_EXTENSION_SOURCE, { mode: 0o600 });
        yield* fs.rename(temporary, dest).pipe(Effect.retry({ times: 3 }));
      }),
    );
  }
  return dest;
});

export const buildOmoLaunch: typeof buildPiRpcLaunch = (input) => {
  const launch = buildPiRpcLaunch(input);
  const preset = omoPermissionPreset(input.runtimeMode ?? "approval-required");
  return {
    args: [...launch.args, "--permission-preset", preset],
    env: {
      ...launch.env,
      ...(input.modelSelection === undefined
        ? {}
        : {
            COX_OMO_SESSION_SELECTION: JSON.stringify(omoSessionSelection(input.modelSelection)),
          }),
      COX_NATIVE_PERMISSIONS: "1",
      SENPI_PROMPT_SURFACE:
        launch.env.SENPI_PROMPT_SURFACE ?? input.environment.SENPI_PROMPT_SURFACE ?? "app",
      OMO_SENPI_DISABLED: "1",
      COX_OMO_EXTENSION_REQUIRED:
        input.extensionPath !== undefined && !input.disableExtensions ? "1" : "0",
      COX_OMO_TOOLS_REQUIRED: input.disableTools ? "0" : "1",
      COX_OMO_EPHEMERAL: input.ephemeral ? "1" : "0",
    },
  };
};
