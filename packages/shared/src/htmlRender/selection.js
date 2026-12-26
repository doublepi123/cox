import { SELECTION_METHOD, SELECTION_TEXT_LIMIT } from "./protocol.ts";

if (window.parent !== window) {
  let pending;
  let shown = false;
  function send(text, rect) {
    shown = !!text;
    window.parent.postMessage(
      {
        jsonrpc: "2.0",
        method: SELECTION_METHOD,
        params: { text, left: rect?.left ?? 0, top: rect?.top ?? 0, bottom: rect?.bottom ?? 0 },
      },
      "*",
    );
  }
  function report() {
    pending = undefined;
    const selection = document.getSelection();
    const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    const text =
      range &&
      !document.activeElement?.matches("input,textarea") &&
      !document.activeElement?.isContentEditable
        ? selection.toString().trim().slice(0, SELECTION_TEXT_LIMIT)
        : "";
    send(text, text ? range.getBoundingClientRect() : null);
  }
  function dismiss() {
    if (pending !== undefined) cancelAnimationFrame(pending);
    pending = undefined;
    if (shown) send("", null);
  }
  window.addEventListener("blur", dismiss);
  document.addEventListener("scroll", dismiss, true);
  document.addEventListener("selectionchange", () => {
    pending ??= requestAnimationFrame(report);
  });
  window.addEventListener("keydown", (event) => {
    if (shown && event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
      event.preventDefault();
      dismiss();
    }
  });
}
