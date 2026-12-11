import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import type { ProviderInstanceEnvironment, ProviderSessionId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { expandHomePath } from "./pathExpansion.ts";

export function scopeModelServiceEnvironment(
  environment: NodeJS.ProcessEnv,
  sessionId: ProviderSessionId,
): NodeJS.ProcessEnv {
  const key = environment.COX_MODEL_SERVICE_KEY;
  if (!key) return environment;
  const scoped = `${key}.${sessionId}`;
  const next: NodeJS.ProcessEnv = { ...environment, COX_MODEL_SERVICE_KEY: scoped };
  for (const name of ["COX_CODEX_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
    if (next[name] === key) next[name] = scoped;
  }
  if (next.OPENCODE_CONFIG_CONTENT) {
    const content: unknown = JSON.parse(next.OPENCODE_CONFIG_CONTENT);
    if (typeof content === "object" && content !== null) {
      const provider: unknown = Reflect.get(content, "provider");
      const cox: unknown =
        typeof provider === "object" && provider !== null
          ? Reflect.get(provider, "cox")
          : undefined;
      const options: unknown =
        typeof cox === "object" && cox !== null ? Reflect.get(cox, "options") : undefined;
      if (
        typeof options === "object" &&
        options !== null &&
        Reflect.get(options, "apiKey") === key
      ) {
        Reflect.set(options, "apiKey", scoped);
        next.OPENCODE_CONFIG_CONTENT = JSON.stringify(content);
      }
    }
  }
  return next;
}

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
) {
  const inherited = stripAppImageRuntimeEnv(baseEnv);
  if (!environment || environment.length === 0) {
    return inherited;
  }

  const home = yield* HostProcess.HomeDirectory;
  const windows = (yield* HostProcess.Platform) === "win32";
  const next: NodeJS.ProcessEnv = { ...inherited };
  for (const variable of environment) {
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    // An unresolved secret reference carries no value (the registry resolves it for the
    // provider), and an inherited value of the same name must not stand in for it.
    if (typeof variable.value !== "string") delete next[name];
    else {
      next[name] = ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "GROK_HOME"].includes(name)
        ? expandHomePath(variable.value, home)
        : variable.value;
    }
  }
  return next;
});
