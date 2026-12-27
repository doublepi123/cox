import { join } from "node:path";
import { app, BrowserWindow, dialog, shell, type IpcMain, type IpcMainInvokeEvent } from "electron";
import type { BrowserLink } from "./broker.ts";
import { offerLocalPair } from "./local-pair.ts";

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
  let local: { threadId: string; close: () => void } | undefined;
  app.on("will-quit", () => local?.close());
  ipcMain.handle("cox:browser-link:start", async (event, threadId: unknown, auto?: boolean) => {
    trusted(event, threadId);
    // Older local backends have only the Generate pairing code entry point.
    const canPairLocally = process.platform === "darwin" && app.isPackaged;
    const legacy = canPairLocally && auto === undefined;
    const automatic = canPairLocally && auto === true;
    if (!canStart())
      throw new Error("Turn on or resume Computer control in Cox before linking Chrome.");
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent || parent.isDestroyed() || !parent.isFocused())
      throw new Error("Open Linked Chrome from the active Cox thread.");
    const zh = canPairLocally && app.getLocale().startsWith("zh");
    const buttons = [zh ? "取消" : "Cancel"];
    if (!automatic) buttons.push(zh ? "生成配对码" : "Generate pairing code");
    if (automatic || legacy) buttons.push(zh ? "一键配对本机 Chrome" : "Pair locally");
    const { response } = await dialog.showMessageBox(parent, {
      title: zh ? "连接 Chrome" : "Link a Chrome tab",
      message: zh
        ? "将当前会话与 Chrome 配对？"
        : automatic
          ? "Pair this thread with local Chrome?"
          : "Allow this Cox thread to work in one Chrome tab?",
      detail: zh
        ? "请在 5 分钟内打开 Cox Linked Browser 插件。本机配对时选择「信任本机 Cox 并配对」，无需复制配对码。配对后请另选要共享的标签页。"
        : automatic || legacy
          ? "Open Cox Linked Browser within five minutes. For local pairing, choose Trust and pair with local Cox. No copying is needed. Choose a tab separately to share it."
          : "You still choose the tab in the Cox Linked Browser extension. The thread can read visible controls and fill ordinary text fields, but sees no cookies or password fields. Each click and file needs your approval. Navigation ends sharing.",
      type: "question",
      buttons,
      defaultId: 0,
      cancelId: 0,
    });
    const localSelected = (automatic && response === 1) || (legacy && response === 2);
    if ((!localSelected && response !== 1) || parent.isDestroyed() || event.sender.isDestroyed())
      return null;
    trusted(event, threadId);
    if (!canStart() || !parent.isFocused()) return null;
    if (localSelected || local?.threadId === threadId) local?.close();
    const setup = await browserLink.start({ threadId });
    if (!localSelected) return setup;
    try {
      const current = () => {
        try {
          if (!canStart() || !browserLink.pending(threadId, setup) || event.sender.isDestroyed())
            return null;
          trusted(event, threadId);
          return setup;
        } catch {
          return null;
        }
      };
      const closeHost = await offerLocalPair({
        home: app.getPath("home"),
        temporary: app.getPath("temp"),
        resources: process.resourcesPath,
        current,
      });
      const close = () => {
        clearInterval(timer);
        if (local?.close === close) local = undefined;
        closeHost();
      };
      const timer = setInterval(() => {
        if (!current()) close();
      }, 1000);
      timer.unref();
      local = { threadId, close };
      return { ...setup, localPair: true };
    } catch {
      return setup;
    }
  });
  ipcMain.handle("cox:browser-link:status", (event, threadId: unknown) => {
    trusted(event, threadId);
    return { ...browserLink.status(threadId), localPairPending: local?.threadId === threadId };
  });
  ipcMain.handle("cox:browser-link:revoke", (event, threadId: unknown) => {
    trusted(event, threadId);
    browserLink.revoke(threadId);
    if (local?.threadId === threadId) local.close();
  });
  ipcMain.handle("cox:browser-link:extension-folder", async (event, threadId: unknown) => {
    trusted(event, threadId);
    const base = app.isPackaged ? process.resourcesPath : app.getAppPath();
    const error = await shell.openPath(join(base, "browser-link-extension"));
    if (error) throw new Error("The bundled Cox browser extension folder could not be opened.");
  });
}
