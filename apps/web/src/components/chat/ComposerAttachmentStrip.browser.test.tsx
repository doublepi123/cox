import { type AssetResource, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import type { ComposerFileAttachment } from "../../composerDraftStore";
import { ComposerAttachmentMediaRow } from "./ComposerAttachmentStrip";

const requested = vi.hoisted(() => [] as Array<AssetResource | null>);
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: (_environmentId, resource) => {
    requested.push(resource);
    return resource
      ? { _tag: "Success", url: "https://assets.test/clip.mp4", expiresAt: Number.MAX_SAFE_INTEGER }
      : { _tag: "Loading" };
  },
}));

it("shows a thumbnail for a restored draft video from its uploaded copy", async () => {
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
  await expect
    .poll(() => screen.container.querySelector("video")?.getAttribute("src"))
    .toBe("https://assets.test/clip.mp4");
  expect(requested).toContainEqual(
    expect.objectContaining({ _tag: "attachment", attachmentId: "uploaded-video" }),
  );
});
