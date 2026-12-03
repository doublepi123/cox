import { expect, it } from "vite-plus/test";
import stylesheet from "~/index.css?inline";
import { act, render } from "../../../test/render";
import { ChatCanvas } from "./ChatCanvas";
import { useChatCanvas } from "./ChatCanvasContext";
import { createChatCanvasStore } from "./canvasStore";

function InlineWidth() {
  const width = useChatCanvas()?.preferredDetailsCard?.width;
  return <output aria-label="Details card width">{width ?? "popover"}</output>;
}

it("measures the inline details card again when the interface font size increases", async () => {
  const styles = document.createElement("style");
  styles.textContent = stylesheet;
  document.head.append(styles);
  const root = document.documentElement;
  const previousSize = root.style.fontSize;
  root.style.fontSize = "16px";
  using _cleanup = {
    [Symbol.dispose]: () => {
      root.style.fontSize = previousSize;
      styles.remove();
    },
  };
  const store = createChatCanvasStore();
  await using screen = await render(
    <div style={{ display: "flex", width: 1600, height: 900 }}>
      <ChatCanvas
        store={store}
        rightPanelOpen={false}
        threadRef={null}
        preview={null}
        composerOverlayElement={null}
      >
        <InlineWidth />
      </ChatCanvas>
    </div>,
    { router: false },
  );
  const width = screen.getByRole("status", { name: "Details card width" });
  await expect.element(width).toHaveTextContent("280");
  await act(() => {
    root.style.fontSize = "20px";
  });
  await expect.element(width).toHaveTextContent("350");
});
