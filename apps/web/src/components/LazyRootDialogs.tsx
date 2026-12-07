import { lazy, Suspense, useEffect } from "react";

import { useOmoHistoryDialogRequest } from "./chat/omoHistoryDialogStore";
import { finishCustomSnooze, useCustomSnoozeRequest } from "./customSnoozeDialogStore";

const LazyCustomSnoozeDialog = lazy(() =>
  import("./CustomSnoozeDialog").then((module) => ({ default: module.CustomSnoozeDialog })),
);
const LazyOmoHistoryDialog = lazy(() =>
  import("./chat/OmoHistoryDialog").then((module) => ({ default: module.OmoHistoryDialog })),
);

export function CustomSnoozeDialogHost() {
  const request = useCustomSnoozeRequest((state) => state.request);
  useEffect(() => () => finishCustomSnooze(null), []);
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <LazyCustomSnoozeDialog />
    </Suspense>
  );
}

export function OmoHistoryDialogHost() {
  const request = useOmoHistoryDialogRequest((state) => state.request);
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <LazyOmoHistoryDialog
        key={`${request.threadRef.environmentId}:${request.threadRef.threadId}:${request.editEntryId ?? ""}`}
        request={request}
      />
    </Suspense>
  );
}
