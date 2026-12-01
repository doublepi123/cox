export const OMO_MODEL_TIMING_EVENT = "cox.omo.model_timing";

export const OMO_MODEL_TIMING_SOURCE = `
function installOmoModelTiming(pi) {
  let requestAt;
  let hasResponse = false;
  let publishedFirst = false;
  const emit = (kind, firstTokenMs) => {
    try {
      pi.rpc.emit(${JSON.stringify(OMO_MODEL_TIMING_EVENT)}, {
        kind,
        ...(firstTokenMs === undefined ? {} : { firstTokenMs }),
      });
    } catch {}
  };
  pi.on("agent_start", () => {
    requestAt = undefined;
    hasResponse = false;
    publishedFirst = false;
  });
  pi.on("before_provider_request", () => {
    requestAt = performance.now();
    hasResponse = false;
    publishedFirst = false;
  });
  pi.on("after_provider_response", () => {
    if (requestAt === undefined) return;
    hasResponse = true;
    emit("response");
  });
  pi.on("message_update", ({ assistantMessageEvent: event }) => {
    if (publishedFirst || !hasResponse || requestAt === undefined ||
        !["text_delta", "thinking_delta", "toolcall_delta"].includes(event?.type) ||
        typeof event.delta !== "string" || event.delta.length === 0) return;
    publishedFirst = true;
    emit("first_token", Math.max(0, Math.round(performance.now() - requestAt)));
  });
}
`;
