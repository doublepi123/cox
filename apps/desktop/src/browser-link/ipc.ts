import { join } from "node:path";
import { app, BrowserWindow, dialog, shell, type IpcMain, type IpcMainInvokeEvent } from "electron";
import type { BrowserLink } from "./broker.ts";

export function installBrowserLink({
  ipcMain,
  isTrustedLocalSender,
  browserLink,
  canStart = () => true,
}: {
  ipcMain: IpcMain;
  isTrustedLocalSender(event: IpcMainInvokeEvent): boolean;
  browserLink: BrowserLink;
  canStart?(): boolean;
}) {
  function trusted(event: IpcMainInvokeEvent, threadId: unknown): asserts threadId is string {
    if (
      !isTrustedLocalSender(event) ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof threadId !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(threadId)
    )
      throw new Error("Untrusted linked browser request.");
  }
  ipcMain.handle("cox:browser-link:start", async (event, threadId: unknown) => {
    trusted(event, threadId);
    if (!canStart())
      throw new Error("Turn on or resume Computer control in Cox before linking Chrome.");
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent || parent.isDestroyed() || !parent.isFocused())
      throw new Error("Open Linked Chrome from the active Cox thread.");
    const { response } = await dialog.showMessageBox(parent, {
      title: "Link a Chrome tab",
      message: "Allow this Cox thread to work in one Chrome tab?",
      detail:
        "You still choose the tab in the Cox Linked Browser extension. The thread can read visible controls and fill ordinary text fields, but sees no cookies or password fields. Each click and file needs your approval. Navigation ends sharing.",
      type: "question",
      buttons: ["Cancel", "Generate pairing code"],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1 || parent.isDestroyed() || event.sender.isDestroyed()) return null;
    trusted(event, threadId);
    if (!canStart()) return null;
    return browserLink.start({ threadId });
  });
  ipcMain.handle("cox:browser-link:status", (event, threadId: unknown) => {
    trusted(event, threadId);
    return browserLink.status(threadId);
  });
  ipcMain.handle("cox:browser-link:revoke", (event, threadId: unknown) => {
    trusted(event, threadId);
    browserLink.revoke(threadId);
  });
  ipcMain.handle("cox:browser-link:extension-folder", async (event, threadId: unknown) => {
    trusted(event, threadId);
    const base = app.isPackaged ? process.resourcesPath : app.getAppPath();
    const error = await shell.openPath(join(base, "browser-link-extension"));
    if (error) throw new Error("The bundled Cox browser extension folder could not be opened.");
  });
}
