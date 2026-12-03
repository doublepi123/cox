import { expect, it, vi } from "vite-plus/test";

import { focusAfterComposerAttachmentPick } from "./composerAttachmentFocus";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

it("does not focus another or unmounted composer after a late file pick", async () => {
  const result = deferred<boolean>();
  const target = { current: "source" };
  const mounted = { current: true };
  const focus = vi.fn();
  focusAfterComposerAttachmentPick({
    add: () => result.promise,
    targetKey: "source",
    currentTargetKey: () => target.current,
    isMounted: () => mounted.current,
    focus,
  });
  target.current = "destination";
  result.resolve(false);
  await result.promise;
  await Promise.resolve();
  expect(focus).not.toHaveBeenCalled();

  const second = deferred<boolean>();
  target.current = "source";
  focusAfterComposerAttachmentPick({
    add: () => second.promise,
    targetKey: "source",
    currentTargetKey: () => target.current,
    isMounted: () => mounted.current,
    focus,
  });
  mounted.current = false;
  second.resolve(false);
  await second.promise;
  await Promise.resolve();
  expect(focus).not.toHaveBeenCalled();
});

it("refocuses the same mounted composer after a rejected file pick", async () => {
  const focus = vi.fn();
  focusAfterComposerAttachmentPick({
    add: async () => false,
    targetKey: "current",
    currentTargetKey: () => "current",
    isMounted: () => true,
    focus,
  });
  await Promise.resolve();
  expect(focus).toHaveBeenCalledOnce();
});
