import { captureImage } from "./executor.ts";
import type { ComputerOverlayState } from "./overlay-page.ts";

/** Send checkpoint screenshots in the existing image channel, not duplicated in result JSON. */
export function prepareComputerActionReply(kind: string, result: unknown) {
  let state: ComputerOverlayState["state"] = "waiting-model";
  let step = kind;
  if (
    (kind === "fillForm" || kind === "workflow") &&
    typeof result === "object" &&
    result !== null
  ) {
    const { capture, ...summary } = result as Record<string, unknown>;
    const code =
      typeof summary.failure === "object" && summary.failure !== null && "code" in summary.failure
        ? summary.failure.code
        : undefined;
    if (summary.status === "stopped" || code === "stopped" || code === "cancelled") {
      state = "stopped";
    } else if (code === "user-intervened") {
      state = "operating";
      step = "waiting-user";
    } else if (summary.status === "blocked" || summary.failure) {
      state = "failed";
      step = kind === "workflow" ? "workflow-blocked" : "form-blocked";
    }
    return {
      result: summary,
      image: kind === "fillForm" ? captureImage(capture) : undefined,
      state,
      step,
    };
  }
  const image =
    kind === "screenshot" || kind === "zoom" || kind === "native"
      ? captureImage(result)
      : undefined;
  return {
    result: image ? { frameId: image.frameId, width: image.width, height: image.height } : result,
    image,
    state,
    step,
  };
}
