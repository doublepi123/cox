import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import WorkflowPane from "./WorkflowPane";

vi.mock("./WorkflowThreadPane", () => ({
  default: () => null,
  WorkflowThreadTabLabel: () => "Agent",
  useOpenThreadPage: () => vi.fn(),
}));

it("keeps the workflow pane controls clear of the Windows title bar buttons", async () => {
  const root = document.documentElement;
  root.classList.add("wco");
  root.setAttribute("data-cox-desktop", "windows");
  root.style.setProperty("--workspace-native-controls-inset", "140px");
  try {
    await using screen = await render(
      <WorkflowPane
        environmentId={EnvironmentId.make("local")}
        runId={null}
        state={{ pane: [{ thread: "thread-2" }] }}
        onChange={vi.fn()}
      />,
    );
    const tabs = screen.getByRole("tablist").element();
    const header = tabs.parentElement!;
    const close = screen.getByRole("button", { name: "Close the pane" }).element();
    expect(close.getBoundingClientRect().right).toBeLessThanOrEqual(
      header.getBoundingClientRect().right - 140,
    );
    expect(getComputedStyle(header).getPropertyValue("app-region")).toBe("drag");
    expect(getComputedStyle(tabs).getPropertyValue("app-region")).toBe("no-drag");
  } finally {
    root.classList.remove("wco");
    root.removeAttribute("data-cox-desktop");
    root.style.removeProperty("--workspace-native-controls-inset");
  }
});
