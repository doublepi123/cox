import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { PanelRightIcon } from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, Suspense, useState } from "react";
import type { FilePreviewPanelProps } from "./FilePreviewPanel";

import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { getClientSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { lazyPanel } from "../../lib/lazyPanel";
import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import { FILE_PREVIEW_DIALOG_ID } from "../../lib/previewFocus";
import { resolveShortcutCommand } from "../../keybindings";
import { isMacPlatform } from "../../lib/utils";
import {
  nextFileRevealRequestId,
  rightPanelHostRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  closeThreadOverlay,
  makeThreadOverlayAtom,
  useThreadOverlay,
} from "../chat/ChatOverlayHosts";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { FileLinkOpenerContext } from "./fileLinkOpener";
import {
  isMarkdownPreviewFile,
  RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY,
  RENDER_MARKDOWN_STORAGE_KEY,
} from "./filePreviewMode";

const FilePreviewPanel = lazyPanel(() => import("./FilePreviewPanel"));
const preview = makeThreadOverlayAtom<{
  readonly relativePath: string;
  readonly line: number | undefined;
  readonly revealRequestId: number;
}>("file-preview-dialog");

function passFindToCode(
  { target, currentTarget, nativeEvent }: ReactKeyboardEvent<HTMLElement>,
  keybindings: FilePreviewPanelProps["keybindings"],
) {
  const viewer = currentTarget.querySelector("diffs-container");
  const code = viewer?.shadowRoot?.querySelector("[data-content]");
  if (!viewer || !code || !isElementOfAnyWindow(target) || !currentTarget.contains(target)) return;
  if (viewer.contains(target) || nativeEvent.defaultPrevented) return;
  if (
    resolveShortcutCommand(nativeEvent, keybindings, { context: { previewFocus: true } }) !==
    "preview.find"
  )
    return;
  const mod = isMacPlatform(navigator.platform) ? "metaKey" : "ctrlKey";
  viewer.setAttribute("data-keybinding-capture", "");
  const key = new KeyboardEvent("keydown", {
    key: "f",
    [mod]: true,
    cancelable: true,
    composed: true,
  });
  if (!code.dispatchEvent(key)) nativeEvent.preventDefault();
  viewer.removeAttribute("data-keybinding-capture");
}

export function openFileLinkFromChat(
  threadRef: ScopedThreadRef,
  relativePath: string,
  line?: number,
) {
  const panels = useRightPanelStore.getState();
  if (
    getClientSettings().fileLinkOpenTarget === "panel" ||
    relativePath === "." ||
    /[\\/]$/.test(relativePath)
  ) {
    panels.openFile(threadRef, relativePath, line);
    return;
  }
  const host = rightPanelHostRef(threadRef);
  panels.markUserAction(host);
  appAtomRegistry.set(preview, {
    threadKey: scopedThreadKey(host),
    value: { relativePath, line, revealRequestId: nextFileRevealRequestId() },
  });
}

useRightPanelStore.subscribe((state, previous) => {
  const key = appAtomRegistry.get(preview)?.threadKey;
  if (
    key !== undefined &&
    state.byThreadKey[key]?.isOpen &&
    state.byThreadKey[key] !== previous.byThreadKey[key] &&
    state.userActionRevisionByThreadKey[key] !== previous.userActionRevisionByThreadKey[key] &&
    state.closeRevisionByThreadKey[key] === previous.closeRevisionByThreadKey[key]
  ) {
    closeThreadOverlay(preview);
  }
});

type FileDialogProps = Pick<
  FilePreviewPanelProps,
  | "threadRef"
  | "cwd"
  | "projectName"
  | "composerDraftTarget"
  | "keybindings"
  | "availableEditors"
  | "onPendingChange"
  | "workspaceMutationId"
> & { readonly pendingSurfaceIds: ReadonlySet<string> };

export function FilePreviewDialogHost({ pendingSurfaceIds, ...panel }: FileDialogProps) {
  const { t } = useTranslation();
  const { threadRef } = panel;
  const file = useThreadOverlay(preview, scopedThreadKey(threadRef));
  const doc = useOwnerWindow().document;
  const [opener, setOpener] = useState<Element | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  const open = file !== null;
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpener(doc.activeElement);
  }
  const openInPanel = (path: string, line?: number) => {
    if (line === undefined && isMarkdownPreviewFile(path)) {
      writeLocalStorageValue(
        RENDER_MARKDOWN_STORAGE_KEY,
        readLocalStorageValue(RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY, true, Schema.Boolean),
        false,
        Schema.Boolean,
      );
    }
    useRightPanelStore.getState().openFile(threadRef, path, line);
    closeThreadOverlay(preview);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (next || !file || appAtomRegistry.get(preview)?.value !== file) return;
        const [source = null] = details.event.composedPath();
        if (
          details.reason === "escape-key" &&
          details.event.defaultPrevented &&
          isElementOfAnyWindow(source) &&
          source.closest("[data-search-panel]")
        )
          return details.cancel();
        useRightPanelStore.getState().markUserAction(threadRef);
        closeThreadOverlay(preview);
      }}
    >
      <DialogPopup
        id={open ? FILE_PREVIEW_DIALOG_ID : undefined}
        onKeyDown={(event) => passFindToCode(event, panel.keybindings)}
        width="4xl"
        surface="attachment"
        finalFocus={() =>
          opener instanceof HTMLElement &&
          opener.isConnected &&
          doc.activeElement?.matches("body, [data-slot=dialog-popup], [data-slot=dialog-popup] *")
            ? opener
            : false
        }
      >
        {file && (
          <>
            <DialogTitle visuallyHidden dir="ltr">
              {file.relativePath}
            </DialogTitle>
            <div className="flex shrink-0 justify-end py-2 pe-12">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => openInPanel(file.relativePath, file.line)}
              >
                <PanelRightIcon />
                {t("Open in panel")}
              </Button>
            </div>
            <FileLinkOpenerContext value={openFileLinkFromChat}>
              <Suspense fallback={null}>
                <FilePreviewPanel
                  {...panel}
                  dialog
                  environmentId={threadRef.environmentId}
                  openInShortcutEnabled
                  relativePath={file.relativePath}
                  revealLine={file.line ?? null}
                  revealRequestId={file.revealRequestId}
                  onSettleReveal={(path, requestId) => {
                    const entry = appAtomRegistry.get(preview);
                    if (
                      entry?.value !== file ||
                      file.relativePath !== path ||
                      file.revealRequestId !== requestId ||
                      file.line === undefined
                    )
                      return;
                    appAtomRegistry.set(preview, { ...entry, value: { ...file, line: undefined } });
                  }}
                  onOpenFile={(path) => openFileLinkFromChat(threadRef, path)}
                  onNavigateFolder={(path) => openInPanel(path || ".")}
                  folderTrail={undefined}
                  selectedFilePending={pendingSurfaceIds.has(`file:${file.relativePath}`)}
                />
              </Suspense>
            </FileLinkOpenerContext>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
