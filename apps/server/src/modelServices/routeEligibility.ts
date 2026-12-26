import type { ModelServiceProtocol } from "@t3tools/contracts";
import {
  isModelServiceTargetAvailable,
  modelServiceCandidateProtocols,
  type ModelServiceTarget,
} from "@t3tools/shared/modelServices";
import { modelServiceHasReasoning } from "./responseProgress.ts";

type RequestBody = Readonly<Record<string, unknown>>;

const field = (value: unknown, key: string): unknown =>
  value && typeof value === "object" && Object.hasOwn(value, key)
    ? Reflect.get(value, key)
    : undefined;

export function hasUpstreamTools(body: RequestBody) {
  return (
    Array.isArray(body.tools) &&
    body.tools.some((tool: unknown) => {
      const type = field(tool, "type");
      return (
        (typeof type === "string" && !["function", "custom", "computer"].includes(type)) ||
        Boolean(
          field(tool, "googleSearch") || field(tool, "codeExecution") || field(tool, "urlContext"),
        )
      );
    })
  );
}

function includesImage(body: RequestBody) {
  const stack: unknown[] = [body.messages, body.input, body.contents];
  while (stack.length) {
    const item = stack.pop();
    if (!item || typeof item !== "object") continue;
    if (
      ["input_image", "image", "image_url"].includes(String(field(item, "type"))) ||
      ["inlineData", "fileData", "inline_data", "file_data"].some((key) => {
        const data = field(item, key);
        return String(field(data, "mimeType") ?? field(data, "mime_type")).startsWith("image/");
      })
    )
      return true;
    for (const value of Object.values(item))
      if (value && typeof value === "object") stack.push(value);
  }
  return false;
}

export function compatibleRoutes(
  candidates: ReadonlyArray<ModelServiceTarget>,
  incoming: ModelServiceProtocol,
  body: RequestBody,
) {
  const output =
    body.max_tokens ??
    body.max_completion_tokens ??
    body.max_output_tokens ??
    field(body.generationConfig, "maxOutputTokens");
  const effort =
    body.reasoning_effort ??
    field(body.reasoning, "effort") ??
    field(body.output_config, "effort") ??
    field(field(body.generationConfig, "thinkingConfig"), "thinkingLevel");
  const image = includesImage(body);
  const reasoning =
    modelServiceHasReasoning(body) ||
    (typeof effort === "string" && !["none", "off"].includes(effort.toLowerCase()));
  const primaryWindow = candidates[0]?.model.capabilities?.contextWindow;
  let upperBound: number | undefined;
  return candidates.filter((target) => {
    const { service, model } = target;
    if (
      !isModelServiceTargetAvailable(target) ||
      modelServiceCandidateProtocols(service, model, incoming).length === 0
    )
      return false;
    if (
      typeof output === "number" &&
      model.maxOutputTokens !== undefined &&
      output > model.maxOutputTokens
    )
      return false;
    if (
      image &&
      (model.capabilities?.supportsImages === false ||
        (model.inputModalities && !model.inputModalities.includes("image")))
    )
      return false;
    if (reasoning && model.supportsReasoning === false) return false;
    const descriptor = model.capabilities?.optionDescriptors?.find(
      (option) =>
        option.type === "select" &&
        (option.role === "reasoning" ||
          ["reasoningEffort", "reasoning_effort", "effort", "thinking"].includes(option.id)),
    );
    if (
      typeof effort === "string" &&
      descriptor?.type === "select" &&
      !descriptor.options.some((option) => option.id.toLowerCase() === effort.toLowerCase())
    )
      return false;
    const window = model.capabilities?.contextWindow;
    if (window && (!primaryWindow || window < primaryWindow)) {
      upperBound ??= new TextEncoder().encode(JSON.stringify(body)).length;
      if (upperBound + (typeof output === "number" ? output : 0) > window) return false;
    }
    return true;
  });
}
