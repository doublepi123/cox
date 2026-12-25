import { formatModelSlugName } from "@t3tools/shared/model";
import { modelServiceSlugFallbackName } from "@t3tools/shared/modelServices";

export function workflowModelName(model: string | null | undefined): string | null {
  const value = model?.trim() ?? "";
  return value === "" ? null : (modelServiceSlugFallbackName(value) ?? formatModelSlugName(value));
}
