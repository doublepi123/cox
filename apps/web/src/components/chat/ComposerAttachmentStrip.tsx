import { textDirection } from "../../textDirection";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { useTranslation } from "../../i18n";
import type {
  ChatAttachment,
  ChatFileAttachment,
  EnvironmentId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { addedOrderIndex, formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import {
  CircleAlertIcon,
  FileIcon,
  FolderIcon,
  ImageIcon,
  LockIcon,
  PaperclipIcon,
  PlayIcon,
  UsersRoundIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type Ref } from "react";

import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftId,
  composerFileNeedsReattach,
} from "../../composerDraftStore";
import { retryAttachmentUpload, useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";
import type { AttachmentUploadState } from "../../lib/attachmentUploadState";
import { useAttachmentUploadProgress } from "../../hooks/useAttachmentUploadProgress";
import { isHeicImageFile } from "../../lib/imageCompression";
import { cn } from "~/lib/utils";
import { getRestingComposerImagePreviewCounts } from "../composerFooterLayout";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { AttachmentFilePreview } from "../files/AttachmentFilePreview";
import { AttachmentImage } from "../media/AttachmentImage";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { filesystemEnvironment, useFilesystemReadAccess } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";

import { ComposerImageThumbnail } from "./ComposerImageThumbnail";
import { fileFitsUploadLimit } from "./composerAttachmentFiles";
import { composerFloatingLayerProps } from "./composerEventScope";
import type { PreparingComposerImage } from "./preparingComposerImages";
import {
  attachVideoThumbnail,
  buildAttachmentVideoAsset,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "./ExpandedImagePreview";
import type { EditedImage } from "./ImageAnnotationOverlay";
import { PierreEntryIcon } from "./PierreEntryIcon";
import {
  SNAP_SHOT_ATTACHMENT_FRAME_CLASS,
  SnapShotAttachmentDetails,
} from "./SnapShotAttachmentDetails";
import { prepareVideoFirstFrame } from "../../lib/videoFirstFrame";
import { useAssetUrlState } from "../../assets/assetUrls";

function ComposerAttachmentUploadProgress({
  id,
  upload,
  fallback,
}: {
  id: string;
  upload: AttachmentUploadState | undefined;
  fallback?: string;
}) {
  return useAttachmentUploadProgress(id, upload) ?? fallback ?? null;
}

function ComposerImageFallback() {
  const { t } = useTranslation();
  return (
    <span
      role="img"
      aria-label={t("Image attachment")}
      className="flex size-full items-center justify-center p-3 text-secondary-label"
    >
      <ImageIcon aria-hidden="true" className="size-4" />
    </span>
  );
}

function ComposerVideoThumbnail({ file }: { file: File }) {
  const setVideo = (video: HTMLVideoElement | null) => {
    if (!video) return;
    return attachVideoThumbnail(video, file);
  };

  return <ComposerVideoFrame ref={setVideo} />;
}

/** A draft restored after reload has no local bytes, only its uploaded copy. */
function ComposerUploadedVideoThumbnail({
  environmentId,
  attachmentId,
  name,
  mimeType,
}: {
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
  readonly name: string;
  readonly mimeType: string;
}) {
  const { resource } = buildAttachmentVideoAsset(environmentId, {
    id: attachmentId,
    name,
    mimeType,
  });
  const assetUrl = useAssetUrlState(environmentId, resource);
  return <ComposerVideoFrame src={assetUrl._tag === "Success" ? assetUrl.url : undefined} />;
}

function ComposerVideoFrame({
  ref,
  src,
}: {
  readonly ref?: Ref<HTMLVideoElement>;
  readonly src?: string | undefined;
}) {
  return (
    <video
      ref={ref}
      src={src}
      muted
      playsInline
      preload="metadata"
      aria-hidden="true"
      onLoadedMetadata={(event) => prepareVideoFirstFrame(event.currentTarget)}
      className="pointer-events-none absolute inset-0 size-full object-cover"
    />
  );
}

/** Image, SnapShot and video tiles above the composer editor. */
export function ComposerAttachmentMediaRow({
  images,
  expandedImages,
  preparingImages,
  videos,
  nonPersistedImageIds,
  supportsAttachmentUploads,
  maxFileAttachmentBytes,
  environmentId,
  attachmentDraftTarget,
  canOperateThread,
  onExpandImage,
  onSaveImageEdit,
  onFileOpen,
  onRemoveImage,
  onRemoveFile,
}: {
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly expandedImages: ReadonlyArray<ComposerImageAttachment>;
  readonly preparingImages: ReadonlyArray<PreparingComposerImage>;
  readonly videos: ReadonlyArray<ComposerFileAttachment>;
  readonly nonPersistedImageIds: ReadonlyArray<string>;
  readonly supportsAttachmentUploads: boolean;
  readonly maxFileAttachmentBytes: number | null;
  readonly environmentId: EnvironmentId;
  readonly attachmentDraftTarget: ScopedThreadRef | DraftId;
  readonly canOperateThread: boolean;
  readonly onSaveImageEdit: (imageId: string, file: File) => Promise<EditedImage | null>;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly onFileOpen: (attachment: ChatFileAttachment) => void;
  readonly onRemoveImage: (imageId: string) => void;
  readonly onRemoveFile: (fileId: string) => void;
}) {
  const { t: translateUi } = useTranslation();
  const uploadsByImageId = useAttachmentUploadStore((state) => state.uploadsByImageId);
  const nonPersistedImageIdSet = new Set(nonPersistedImageIds);
  const tiles: {
    id: string;
    image: ComposerImageAttachment | PreparingComposerImage;
    ready: ComposerImageAttachment | null;
  }[] = expandedImages.map((image) => ({ id: image.id, image, ready: image }));
  // A preparing image's tile sits where the image will join the draft, ahead of ones added later.
  for (const image of preparingImages) {
    tiles.splice(addedOrderIndex(tiles, image.addition), 0, { id: image.id, image, ready: null });
  }
  return (
    <div
      className={cn(
        "mb-3 flex max-w-full gap-2",
        expandedImages.some((image) => image.source?.kind === "snap-shot")
          ? "snap-x snap-proximity overflow-x-auto overscroll-x-contain pb-1 scrollbar-thumb-foreground/18 scrollbar-track-transparent [scrollbar-width:thin] [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-3 [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-foreground/18 [&::-webkit-scrollbar-thumb]:bg-clip-content [&::-webkit-scrollbar-thumb:hover]:bg-foreground/28 [&::-webkit-scrollbar-track]:mx-1 [&::-webkit-scrollbar-track]:bg-transparent"
          : "flex-wrap",
      )}
    >
      {/* A preparing image renders through the same tile, keyed by the id its compressed image
          takes, so the thumbnail element survives the swap. */}
      {tiles.map(({ image, ready }) => {
        const upload = ready && supportsAttachmentUploads ? uploadsByImageId[image.id] : undefined;
        const source = ready?.source;
        return (
          <div
            key={image.id}
            data-chat-composer-expanded-image="true"
            className={cn(
              "group/attachment shrink-0 snap-start bg-background",
              source?.kind === "snap-shot"
                ? SNAP_SHOT_ATTACHMENT_FRAME_CLASS
                : "relative h-16 w-16 overflow-hidden rounded-lg border border-border/80",
            )}
          >
            {!ready || ready.previewUrl ? (
              <button
                type="button"
                className={cn("h-full w-full", ready && "cursor-zoom-in")}
                aria-label={translateUi("Preview {name}", { name: image.name })}
                disabled={!ready}
                onClick={() => {
                  const preview = buildExpandedImagePreview(images, image.id, onSaveImageEdit);
                  if (!preview) return;
                  onExpandImage(preview);
                }}
              >
                <ComposerImageThumbnail
                  file={image.file}
                  alt={image.name}
                  className="h-full w-full object-cover"
                  fallback={
                    ready && isHeicImageFile({ name: ready.name, type: ready.mimeType }) ? (
                      <AttachmentImage
                        name={ready.name}
                        mimeType={ready.mimeType}
                        src={ready.previewUrl}
                        alt={image.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <ComposerImageFallback />
                    )
                  }
                />
              </button>
            ) : (
              <div className="flex h-full w-full items-center justify-center px-1 text-center text-3xs text-secondary-label">
                {image.name}
              </div>
            )}
            {source?.kind === "snap-shot" ? (
              <SnapShotAttachmentDetails
                source={source}
                className={cn(
                  upload?.status === "uploading" && "bottom-4",
                  upload?.status === "failed" && "bottom-8",
                )}
              />
            ) : null}
            {nonPersistedImageIdSet.has(image.id) && (
              <SharedTooltipTrigger
                render={
                  <span
                    role="img"
                    aria-label={translateUi("Draft attachment may not persist")}
                    className="absolute left-1 top-1 inline-flex items-center justify-center rounded bg-background/85 p-0.5 text-warning-foreground"
                  >
                    <CircleAlertIcon className="size-3" />
                  </span>
                }
                side="top"
                label={
                  <>
                    {translateUi(
                      "Draft attachment could not be saved locally and may be lost on navigation.",
                    )}
                  </>
                }
              />
            )}
            {(!ready || upload?.status === "uploading") && (
              <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-background/85 px-1 text-center text-3xs text-foreground">
                {upload?.status === "uploading" ? (
                  <ComposerAttachmentUploadProgress id={image.id} upload={upload} />
                ) : (
                  translateUi("Preparing")
                )}
              </span>
            )}
            {ready && upload?.status === "failed" && (
              <Tooltip>
                <span className="inline-flex min-w-0 absolute bottom-1 left-1">
                  <TooltipTrigger
                    render={
                      <Button
                        variant="overlay"
                        size="icon-xs"
                        onClick={() =>
                          retryAttachmentUpload({
                            environmentId,
                            image: ready,
                            draftTarget: attachmentDraftTarget,
                          })
                        }
                        disabled={!canOperateThread}
                        aria-label={translateUi("Retry upload for {name}", { name: image.name })}
                      />
                    }
                  >
                    <RefreshIcon />
                  </TooltipTrigger>
                </span>
                <TooltipPopup side="top">{upload.reason}</TooltipPopup>
              </Tooltip>
            )}
            <span
              className={cn(
                "absolute right-1 top-1 flex",
                source?.kind === "snap-shot" &&
                  "opacity-0 transition-opacity pointer-coarse:opacity-100 group-hover/attachment:opacity-100 group-focus-within/attachment:opacity-100",
              )}
            >
              <Button
                variant="media-close"
                size="icon-xs"
                onClick={() => onRemoveImage(image.id)}
                aria-label={translateUi("Remove {name}", { name: image.name })}
              >
                <XIcon />
              </Button>
            </span>
          </div>
        );
      })}
      {videos.map((file) => {
        const fileCanUpload =
          supportsAttachmentUploads &&
          fileFitsUploadLimit(file, maxFileAttachmentBytes, environmentId);
        const upload = fileCanUpload ? uploadsByImageId[file.id] : undefined;
        const thumbnail = file.file ? (
          <ComposerVideoThumbnail file={file.file} />
        ) : file.uploadedAttachmentId && file.uploadEnvironmentId ? (
          <ComposerUploadedVideoThumbnail
            environmentId={file.uploadEnvironmentId}
            attachmentId={file.uploadedAttachmentId}
            name={file.name}
            mimeType={file.mimeType}
          />
        ) : null;
        return (
          <div
            key={file.id}
            className="relative h-16 w-16 shrink-0 snap-start overflow-hidden rounded-lg border border-border/80 bg-black"
          >
            <button
              type="button"
              className="flex h-full w-full cursor-zoom-in flex-col items-center justify-center gap-1 px-1 text-white"
              aria-label={translateUi("Play {name}", { name: file.name })}
              onClick={() => {
                if (file.file !== null) {
                  const preview = buildExpandedImagePreview([file], file.id);
                  if (preview) onExpandImage(preview);
                  return;
                }
                if (!file.uploadedAttachmentId) return;
                onFileOpen({ ...file, id: file.uploadedAttachmentId });
              }}
            >
              {thumbnail && (
                <>
                  {thumbnail}
                  <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-black/10" />
                </>
              )}
              <PlayIcon className="relative z-10 size-4 fill-current drop-shadow-md" />
            </button>
            {upload?.status === "uploading" && (
              <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-background/85 px-1 text-center text-3xs text-foreground">
                <ComposerAttachmentUploadProgress id={file.id} upload={upload} />
              </span>
            )}
            {upload?.status === "failed" && (
              <Tooltip>
                <span className="inline-flex min-w-0 absolute bottom-1 left-1">
                  <TooltipTrigger
                    render={
                      <Button
                        variant="overlay"
                        size="icon-xs"
                        onClick={() =>
                          retryAttachmentUpload({
                            environmentId,
                            image: file,
                            draftTarget: attachmentDraftTarget,
                          })
                        }
                        disabled={!canOperateThread}
                        aria-label={translateUi("Retry upload for {name}", { name: file.name })}
                      />
                    }
                  >
                    <RefreshIcon />
                  </TooltipTrigger>
                </span>
                <TooltipPopup side="top">{upload.reason}</TooltipPopup>
              </Tooltip>
            )}
            <span className="inline-flex min-w-0 absolute right-1 top-1">
              <Button
                variant="media-close"
                size="icon-xs"
                onClick={() => onRemoveFile(file.id)}
                aria-label={translateUi("Remove {name}", { name: file.name })}
              >
                <XIcon />
              </Button>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Non-media file attachments, listed under the media row. */
export function ComposerAttachmentFileList({
  files,
  resolvedTheme,
  supportsAttachmentUploads,
  maxFileAttachmentBytes,
  fileStagingLimit,
  environmentId,
  attachmentDraftTarget,
  canOperateThread,
  onPreviewFile,
  onRemoveFile,
}: {
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly resolvedTheme: "light" | "dark";
  readonly supportsAttachmentUploads: boolean;
  readonly maxFileAttachmentBytes: number | null;
  readonly fileStagingLimit: number | null;
  readonly environmentId: EnvironmentId;
  readonly attachmentDraftTarget: ScopedThreadRef | DraftId;
  readonly canOperateThread: boolean;
  readonly onPreviewFile: (fileId: string) => void;
  readonly onRemoveFile: (fileId: string) => void;
}) {
  const { t } = useTranslation();
  const uploadsByImageId = useAttachmentUploadStore((state) => state.uploadsByImageId);
  return (
    <div className="mb-3 flex flex-col gap-1">
      {files.map((file) => {
        const fileCanUpload =
          supportsAttachmentUploads &&
          fileFitsUploadLimit(file, maxFileAttachmentBytes, environmentId);
        const upload = fileCanUpload ? uploadsByImageId[file.id] : undefined;
        const needsReattach = composerFileNeedsReattach(file);
        const canReattachFile = fileStagingLimit !== null && file.sizeBytes <= fileStagingLimit;
        return (
          <div
            key={file.id}
            className="flex min-w-0 items-center gap-2 py-1 text-sm text-foreground"
          >
            <PierreEntryIcon pathValue={file.name} kind="file" theme={resolvedTheme} />
            <button
              type="button"
              disabled={needsReattach}
              className="min-w-0 flex-1 truncate text-left hover:underline focus-visible:outline-2"
              dir={textDirection(file.name)}
              onClick={() => onPreviewFile(file.id)}
            >
              {file.name}
            </button>
            <span className="shrink-0 text-xs text-secondary-label">
              {needsReattach ? (
                canReattachFile ? (
                  t("Attach again")
                ) : (
                  t("Remove to send")
                )
              ) : upload?.status === "uploading" ? (
                <ComposerAttachmentUploadProgress
                  id={file.id}
                  upload={upload}
                  fallback={formatAttachmentSize(file.sizeBytes)}
                />
              ) : (
                formatAttachmentSize(file.sizeBytes)
              )}
            </span>
            {!needsReattach && upload?.status === "failed" ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() =>
                      retryAttachmentUpload({
                        environmentId,
                        image: file,
                        draftTarget: attachmentDraftTarget,
                      })
                    }
                    disabled={!canOperateThread}
                    aria-label={t("Retry upload for {name}", { name: file.name })}
                  />
                }
                side="top"
                label={upload.reason}
              >
                <RefreshIcon />
              </SharedTooltipTrigger>
            ) : null}
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onRemoveFile(file.id)}
              aria-label={t("Remove {name}", { name: file.name })}
            >
              <XIcon />
            </Button>
          </div>
        );
      })}
    </div>
  );
}

export function ComposerFilePreviewDialog({
  file,
  onRemove,
  onPreviewFileIdChange,
}: {
  readonly file: ComposerFileAttachment;
  readonly onRemove: (fileId: string) => void;
  readonly onPreviewFileIdChange: (fileId: string | null) => void;
}) {
  const { t } = useTranslation();
  const onClose = () => onPreviewFileIdChange(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup
        {...composerFloatingLayerProps}
        width="4xl"
        surface="attachment"
        showCloseButton={false}
      >
        <DialogTitle visuallyHidden>{file.name}</DialogTitle>
        <AttachmentFilePreview
          key={file.id}
          name={file.name}
          mimeType={file.mimeType}
          sizeBytes={file.sizeBytes}
          file={file.file}
          origin={t("Draft")}
          {...(file.uploadedAttachmentId && file.uploadEnvironmentId
            ? {
                asset: {
                  environmentId: file.uploadEnvironmentId,
                  attachmentId: file.uploadedAttachmentId,
                },
              }
            : {})}
          onRemove={() => {
            onRemove(file.id);
            onClose();
          }}
          onClose={onClose}
        />
      </DialogPopup>
    </Dialog>
  );
}

/** Thumbnails beside the single-line prompt while the composer rests. */
export function ComposerRestingImagePreviews({
  images,
  allImages,
  resolvedTheme,
  onExpandImage,
  onSaveImageEdit,
  onShowMore,
}: {
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly allImages: ReadonlyArray<ComposerImageAttachment>;
  readonly resolvedTheme: "light" | "dark";
  readonly onSaveImageEdit?: (imageId: string, file: File) => Promise<EditedImage | null>;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly onShowMore: () => void;
}) {
  const { t } = useTranslation();
  const counts = getRestingComposerImagePreviewCounts(images.length);
  const visibleImages = images.slice(0, counts.visibleCount);
  return (
    <div data-chat-composer-resting-images="true" className="flex shrink-0 items-center gap-1 ps-1">
      {visibleImages.map((image) => (
        <button
          key={image.id}
          type="button"
          className="relative size-7 shrink-0 cursor-zoom-in overflow-hidden rounded-md border border-border/70 bg-muted/60"
          aria-label={t("Preview {name}", { name: image.name })}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            const preview = buildExpandedImagePreview(allImages, image.id, onSaveImageEdit);
            if (preview) onExpandImage(preview);
          }}
        >
          {image.previewUrl ? (
            <ComposerImageThumbnail
              file={image.file}
              alt=""
              className="size-full object-cover"
              fallback={
                isHeicImageFile({ name: image.name, type: image.mimeType }) ? (
                  <AttachmentImage
                    name={image.name}
                    mimeType={image.mimeType}
                    src={image.previewUrl}
                    alt=""
                    className="size-full object-cover"
                  />
                ) : (
                  <PierreEntryIcon
                    pathValue={image.name}
                    kind="file"
                    theme={resolvedTheme}
                    className="m-auto size-3.5"
                  />
                )
              }
            />
          ) : (
            <PierreEntryIcon
              pathValue={image.name}
              kind="file"
              theme={resolvedTheme}
              className="m-auto size-3.5"
            />
          )}
        </button>
      ))}
      {counts.overflowCount > 0 ? (
        <button
          type="button"
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border/70 bg-muted/60 font-medium text-secondary-label text-xs tabular-nums outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
          aria-label={t(
            counts.overflowCount === 1
              ? "Show {count} more image attachment"
              : "Show {count} more image attachments",
            { count: counts.overflowCount },
          )}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onShowMore}
        >
          +{counts.overflowCount}
        </button>
      ) : null}
    </div>
  );
}

/** Attachments of the queued message being edited; they are already uploaded. */
export function ComposerQueuedAttachmentRow({
  attachments,
  onRemove,
}: {
  readonly attachments: ReadonlyArray<{
    readonly attachment: ChatAttachment;
    readonly url: string | null;
  }>;
  readonly onRemove: (attachmentId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="mb-3 flex flex-wrap gap-2">
      {attachments.map(({ attachment, url }) => (
        <div
          key={attachment.id}
          className="relative h-16 w-16 overflow-hidden rounded-lg border border-border/80 bg-background"
        >
          {attachment.type === "image" && url ? (
            <img src={url} alt={attachment.name} className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center px-1 text-center text-3xs text-secondary-label">
              {attachment.name}
            </div>
          )}
          <span className="inline-flex min-w-0 absolute right-1 top-1">
            <Button
              variant="media-close"
              size="icon-xs"
              onClick={() => onRemove(attachment.id)}
              aria-label={t("Remove {name}", { name: attachment.name })}
            >
              <XIcon />
            </Button>
          </span>
        </div>
      ))}
    </div>
  );
}

export function ComposerAttachButton({
  onAddSecret,
  onDispatchTeam,
  onPickFiles,
  onPickFolder,
  onPickWindow,
}: {
  readonly onPickFiles: (files: File[]) => void;
  readonly onAddSecret?: (() => void) | undefined;
  readonly onDispatchTeam?: (() => void) | undefined;
  readonly onPickFolder?: (() => void) | undefined;
  readonly onPickWindow?: (() => void) | undefined;
}) {
  const { t, language } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          onPickFiles(files);
        }}
      />
      {onPickFolder || onPickWindow || onAddSecret || onDispatchTeam ? (
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("Attach files or a folder")}
                  />
                }
              />
            }
            label={t("Attach files or a folder")}
          >
            <PaperclipIcon className="translate-y-px" />
          </SharedTooltipTrigger>
          <MenuPopup align="start" {...composerFloatingLayerProps}>
            <MenuItem onClick={() => inputRef.current?.click()}>
              <FileIcon />
              {t("Files…")}
            </MenuItem>
            {onDispatchTeam ? (
              <MenuItem onClick={onDispatchTeam}>
                <UsersRoundIcon />
                {language === "zh" ? "团队或成员…" : "Team or member…"}
              </MenuItem>
            ) : null}
            {onAddSecret ? (
              <MenuItem onClick={onAddSecret}>
                <LockIcon />
                {t("Add a secret")}
              </MenuItem>
            ) : null}
            {onPickFolder ? (
              <MenuItem onClick={onPickFolder}>
                <FolderIcon />
                {t("Folder…")}
              </MenuItem>
            ) : null}
            {onPickWindow ? (
              <MenuItem onClick={onPickWindow}>
                <ImageIcon />
                {t("Window screenshot…")}
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => inputRef.current?.click()}
              aria-label={t("Attach files")}
            />
          }
          label={t("Attach files")}
        >
          <PaperclipIcon className="translate-y-px" />
        </SharedTooltipTrigger>
      )}
    </>
  );
}

export function ComposerFolderPicker({
  environmentId,
  cwd,
  onClose,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly onClose: () => void;
  readonly onPick: (path: string) => void;
}) {
  const { t } = useTranslation();
  const { canReadFiles, isPending, error } = useFilesystemReadAccess(environmentId);
  const [path, setPath] = useState(cwd ?? "~");
  const folderPath = path.trim();
  const partialPath =
    folderPath === "~" || /[\\/]$/.test(folderPath) ? folderPath : folderPath + "/";
  const browse = useEnvironmentQuery(
    canReadFiles && folderPath
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath, ...(cwd ? { cwd } : {}) },
        })
      : null,
  );
  const folder = browse.data;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup {...composerFloatingLayerProps}>
        <DialogTitle>{t("Attach folder")}</DialogTitle>
        <Input
          aria-label={t("Folder path")}
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        {isPending || browse.isPending ? <p>{t("Loading folders…")}</p> : null}
        {error || browse.error ? <p role="alert">{t("Could not open this folder.")}</p> : null}
        {folder ? (
          <div className="flex max-h-52 flex-col overflow-y-auto">
            {folder.entries.map((entry) => (
              <Button
                key={entry.fullPath}
                type="button"
                variant="ghost"
                onClick={() => setPath(entry.fullPath)}
              >
                <FolderIcon /> {entry.name}
              </Button>
            ))}
          </div>
        ) : null}
        <Button
          type="button"
          disabled={!folder || browse.isPending}
          onClick={() => {
            if (folder) onPick(folder.parentPath);
          }}
        >
          {t("Attach folder")}
        </Button>
      </DialogPopup>
    </Dialog>
  );
}
