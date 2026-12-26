import { translateCurrent, useTranslation } from "../../i18n";
import { contextMenuSourceOf } from "../../contextMenuSource";
import {
  formatFilePathForClipboard,
  type MediaActionId,
} from "@t3tools/client-runtime/media-actions";
import {
  mediaReferenceFileName,
  type MediaReference,
} from "@t3tools/client-runtime/media-reference";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  type AssetResource,
  type ContextMenuItem,
  type EnvironmentId,
  sessionGrantsScope,
  type SessionGrantInput,
  type ContextMenuSource,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useRef, useState, type ReactElement } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { assetEnvironment } from "../../state/assets";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession, readPreparedConnection } from "../../state/session";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { downloadMedia, readMediaBlob, readMediaPng } from "./mediaContent";
import { copyFileToClipboard } from "../files/useFileCopy";

const GENERIC_MIME_TYPES = new Set(["application/octet-stream", "binary/octet-stream"]);

export interface MediaActionSource {
  readonly kind: "image" | "video";
  readonly name: string;
  readonly src: string | null;
  readonly copyImageSrc?: string;
  readonly reference?: MediaReference;
  readonly asset?: { readonly environmentId: EnvironmentId; readonly resource: AssetResource };
  readonly onOpenFile?: () => void;
}

function mediaFileName(source: MediaActionSource): string {
  return (
    (source.reference && mediaReferenceFileName(source.reference)) || source.name || source.kind
  );
}

function allowsHostMedia(session: SessionGrantInput | null) {
  return session === null || sessionGrantsScope(session, AuthFilesystemReadScope);
}

function canReadHostMedia(environmentId: EnvironmentId | null): boolean {
  if (environmentId === null) return true;
  const result = appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId));
  return result._tag !== "Failure" && allowsHostMedia(AsyncResult.getOrElse(result, () => null));
}

export function useMediaActions(source: MediaActionSource) {
  const hostEnvironmentId =
    source.asset &&
    (source.asset.resource._tag === "workspace-file" || source.asset.resource._tag === "media-file")
      ? source.asset.environmentId
      : null;
  const fileSession = useEnvironmentQuery(
    hostEnvironmentId === null ? null : environmentSession.sessionStateAtom(hostEnvironmentId),
  );
  const canReadMedia =
    hostEnvironmentId === null ||
    (fileSession.error === null && fileSession.data !== null && allowsHostMedia(fileSession.data));
  const assertCanReadMedia = () => {
    if (!canReadHostMedia(hostEnvironmentId)) {
      throw new Error(translateCurrent("This connection cannot read host files."));
    }
  };
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const actionUrl = async () => {
    assertCanReadMedia();
    if (!source.asset) {
      if (!source.src)
        throw new Error(translateCurrent("This media is unavailable. Try reopening the preview."));
      return source.src;
    }
    const { environmentId, resource } = source.asset;
    const connection = readPreparedConnection(environmentId);
    if (!connection)
      throw new Error(translateCurrent("Reconnect to this environment and try again."));
    const result = await createAssetUrl({ environmentId, input: { resource } });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    assertCanReadMedia();
    const url = resolveAssetUrl(connection.httpBaseUrl, result.value.relativeUrl);
    if (!url) throw new Error(translateCurrent("The environment returned an invalid media URL."));
    return url;
  };
  const save = async () => {
    await downloadMedia(await actionUrl(), mediaFileName(source));
  };
  const copyImage = async () => {
    assertCanReadMedia();
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      throw new Error(
        translateCurrent(
          "Image copying is unavailable. Use a secure browser connection or save the image.",
        ),
      );
    }
    // Start the clipboard write in the user gesture; fetching/decoding may finish later.
    const png = source.copyImageSrc
      ? readMediaPng(source.copyImageSrc)
      : actionUrl().then(readMediaPng);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  };
  const readAttachmentFile = async () => {
    const blob = await readMediaBlob(await actionUrl());
    const reportedType = blob.type.split(";", 1)[0]?.trim() ?? "";
    const sniffedType =
      source.kind === "image" && (!reportedType || GENERIC_MIME_TYPES.has(reportedType))
        ? imageMimeTypeFromBytes(new Uint8Array(await blob.slice(0, 12).arrayBuffer()))
        : null;
    return new File([blob], mediaFileName(source), { type: sniffedType ?? reportedType });
  };
  const copyFile =
    source.asset && typeof window !== "undefined" && window.coxDesktop?.copyFile
      ? () => copyFileToClipboard(actionUrl)
      : null;
  return { save, copyImage, copyFile, readAttachmentFile, canReadMedia, assertCanReadMedia };
}

export function MediaActions({
  source,
  children,
  showTooltip = true,
}: {
  source: MediaActionSource;
  children: ReactElement;
  showTooltip?: boolean;
}) {
  const { t, language } = useTranslation();
  const { save, copyImage, copyFile, canReadMedia, assertCanReadMedia } = useMediaActions(source);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const menuOpen = useRef(false);
  const reference = source.reference;
  const tooltip = reference?.kind === "file" ? reference.path : (reference?.url ?? source.name);

  const showMenu = async (position: { x: number; y: number }, menuSource: ContextMenuSource) => {
    const api = readLocalApi();
    if (!api || menuOpen.current) return;
    menuOpen.current = true;
    setTooltipOpen(false);
    let failureTitle = t("Could not open media menu");
    let progressToast: ReturnType<typeof toastManager.add> | undefined;
    const result = await settlePromise(async () => {
      const noun = source.kind === "image" ? t("image") : t("video");
      const unavailable = !canReadMedia || (source.src === null && source.asset === undefined);
      const canCopyImage =
        typeof navigator !== "undefined" &&
        Boolean(navigator.clipboard?.write) &&
        typeof ClipboardItem !== "undefined";
      const items: ContextMenuItem<MediaActionId | "copy-file">[] = [];
      if (reference?.kind === "file") {
        items.push({ id: "copy-full-path", label: t("Copy full path") });
        if (reference.relativePath)
          items.push({ id: "copy-relative-path", label: t("Copy relative path") });
      } else if (reference?.kind === "url") {
        items.push({ id: "copy-url", label: t("Copy URL") });
      }
      if (source.onOpenFile)
        items.push({
          id: "open-file",
          label: t("Open in file viewer"),
          disabled: !canReadMedia,
        });
      items.push({ id: "save", label: t("Save {noun}", { noun }), disabled: unavailable });
      if (source.kind === "image") {
        items.push({
          id: "copy-image",
          label: t("Copy image"),
          disabled: unavailable || !canCopyImage,
        });
      }

      if (copyFile) items.push({ id: "copy-file", label: t("Copy file"), disabled: unavailable });
      const action = await api.contextMenu.show(items, position, menuSource);
      if (!action) return;
      const actionLabel =
        items.find((item) => item.id === action)?.label ?? t("complete media action");
      failureTitle = t("Could not {action}", {
        action: language === "en" ? actionLabel.toLowerCase() : actionLabel,
      });
      const text =
        action === "copy-full-path" && reference?.kind === "file"
          ? reference.path
          : action === "copy-relative-path" && reference?.kind === "file"
            ? reference.relativePath
            : action === "copy-url" && reference?.kind === "url"
              ? reference.url
              : undefined;
      if (text !== undefined) {
        const clipboardText =
          reference?.kind === "file" ? formatFilePathForClipboard(text, reference.path) : text;
        await writeTextToClipboard(clipboardText, reference?.kind === "file" ? "file path" : "URL");
        toastManager.add({
          type: "success",
          title: action === "copy-url" ? t("URL copied") : t("Path copied"),
        });
      } else if (action === "open-file") {
        assertCanReadMedia();
        source.onOpenFile?.();
      } else if (action === "copy-file") {
        await copyFile?.();
      } else if (action === "save" || action === "copy-image") {
        progressToast = toastManager.add({
          type: "loading",
          title:
            action === "save" ? t("Preparing {noun} download…", { noun }) : t("Copying image…"),
        });
        await (action === "save" ? save() : copyImage());
        toastManager.update(progressToast, {
          type: "success",
          title: action === "save" ? t("Download started") : t("Image copied"),
        });
      }
    });
    if (AsyncResult.isFailure(result)) {
      const error = squashAtomCommandFailure(result);
      const toast = stackedThreadToast({
        type: "error",
        title: failureTitle,
        description: error instanceof Error ? error.message : t("The media action failed."),
      });
      if (progressToast) toastManager.update(progressToast, toast);
      else toastManager.add(toast);
    }
    menuOpen.current = false;
  };

  return (
    <Tooltip disabled={!showTooltip} open={tooltipOpen} onOpenChange={setTooltipOpen}>
      <TooltipTrigger
        render={children}
        tabIndex={0}
        onContextMenu={(event) => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          void showMenu(
            event.clientX === 0 && event.clientY === 0
              ? { x: bounds.left, y: bounds.bottom }
              : { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          void showMenu({ x: bounds.left, y: bounds.bottom }, "keyboard");
        }}
      />
      <TooltipPopup variant={reference?.kind === "file" ? "path" : "code"}>{tooltip}</TooltipPopup>
    </Tooltip>
  );
}
