import type { OrchestrationV2Run, OrchestrationV2ThreadProjection } from "@t3tools/contracts";

import { isBufferedProviderNotification } from "./NotificationMailbox.ts";

export function isAutomaticCompletionRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  return projection.messages.some(
    (message) =>
      message.id === run.userMessageId &&
      (message.delegatedCompletion !== undefined || message.notification !== undefined),
  );
}

export function queuedRunsInDeliveryOrder(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
): ReadonlyArray<OrchestrationV2Run> {
  const queued = projection.runs.filter((run) => run.status === "queued");
  if (queued.length < 2) return queued;
  const automaticCompletionMessageIds = new Set(
    projection.messages
      .filter(
        (message) =>
          message.delegatedCompletion !== undefined ||
          (message.notification !== undefined && !isBufferedProviderNotification(message)),
      )
      .map((message) => message.id),
  );
  return queued.sort((left, right) => {
    const deliveryPriority =
      Number(automaticCompletionMessageIds.has(right.userMessageId)) -
      Number(automaticCompletionMessageIds.has(left.userMessageId));
    return (
      deliveryPriority ||
      (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
      left.ordinal - right.ordinal
    );
  });
}
