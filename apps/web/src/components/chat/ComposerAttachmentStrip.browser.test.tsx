import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import type { ComposerFileAttachment } from "../../composerDraftStore";
import { ComposerAttachmentMediaRow } from "./ComposerAttachmentStrip";

it("renders a thumbnail for a restored draft video that only has its uploaded copy", async () => {
  const environmentId = EnvironmentId.make("environment");
  const video = {
    type: "file",
    id: "draft-video",
    name: "clip.mp4",
    mimeType: "video/mp4",
    sizeBytes: 1024,
    file: null,
    uploadedAttachmentId: "uploaded-video",
    uploadEnvironmentId: environmentId,
  } as ComposerFileAttachment;
  await using screen = await render(
    <ComposerAttachmentMediaRow
      images={[]}
      expandedImages={[]}
      preparingImages={[]}
      videos={[video]}
      nonPersistedImageIds={[]}
      supportsAttachmentUploads
      maxFileAttachmentBytes={null}
      environmentId={environmentId}
      attachmentDraftTarget={scopeThreadRef(environmentId, ThreadId.make("thread"))}
      canOperateThread
      onExpandImage={() => {}}
      onSaveImageEdit={async () => null}
      onFileOpen={() => {}}
      onRemoveImage={() => {}}
      onRemoveFile={() => {}}
    />,
    { router: false },
  );
  const play = screen.getByRole("button", { name: "Play clip.mp4" });
  await expect.element(play).toBeVisible();
  expect(play.element().querySelector("video")).not.toBeNull();
});
