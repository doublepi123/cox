import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { composerTargetKey, useComposerDraftStore } from "../../composerDraftStore";
import {
  addPreparingComposerImages,
  cancelPreparingComposerImages,
  holdComposerSend,
  removePreparingComposerImages,
  useCancelHeldComposerSendOnRevisionChange,
} from "./preparingComposerImages";

function RevisionProbe({ targetKey, revision }: { targetKey: string; revision: string }) {
  useCancelHeldComposerSendOnRevisionChange(targetKey, revision);
  return null;
}

it("cancels a held answer send when its text or selected options change", async () => {
  const draftTarget = scopeThreadRef(EnvironmentId.make("answer-send"), ThreadId.make("answer"));
  const targetKey = composerTargetKey(draftTarget);
  const store = useComposerDraftStore.getState();
  using _draft = {
    [Symbol.dispose]: () => {
      cancelPreparingComposerImages(targetKey);
      store.clearComposerContent(draftTarget);
    },
  };
  store.setPrompt(draftTarget, "draft");
  addPreparingComposerImages(targetKey, [
    { id: "first", name: "first.png", file: new File(["first"], "first.png") },
  ]);
  let held = holdComposerSend(draftTarget);
  if (!held) throw new Error("The preparing image did not hold the send");
  await using screen = await render(
    <RevisionProbe targetKey={targetKey} revision={JSON.stringify(["before", []])} />,
    { router: false },
  );

  await screen.rerender(
    <RevisionProbe targetKey={targetKey} revision={JSON.stringify(["after", []])} />,
  );
  await expect(held).resolves.toEqual({ status: "cancelled" });
  removePreparingComposerImages(targetKey, new Set(["first"]));

  addPreparingComposerImages(targetKey, [
    { id: "second", name: "second.png", file: new File(["second"], "second.png") },
  ]);
  held = holdComposerSend(draftTarget);
  if (!held) throw new Error("The second preparing image did not hold the send");
  await act(() =>
    screen.rerender(
      <RevisionProbe targetKey={targetKey} revision={JSON.stringify(["after", ["option"]])} />,
    ),
  );
  await expect(held).resolves.toEqual({ status: "cancelled" });
});
