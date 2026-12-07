import { lazy, Suspense, useEffect } from "react";

import { finishCustomSnooze, useCustomSnoozeRequest } from "./customSnoozeDialogStore";

const LazyCustomSnoozeDialog = lazy(() =>
  import("./CustomSnoozeDialog").then((module) => ({ default: module.CustomSnoozeDialog })),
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
