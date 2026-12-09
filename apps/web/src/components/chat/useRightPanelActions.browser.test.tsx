import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "../../previewMiniPlayerStore";
import { readThreadPreviewState } from "../../previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { useRightPanelActions } from "./useRightPanelActions";

const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("dock-preview"));

function TogglePanel() {
  const { toggleRightPanelStable } = useRightPanelActions({
    activeThreadRef: thread,
    activeProject: null,
    activeRightPanelSurface: null,
    activePreviewState: readThreadPreviewState(thread),
    pullRequestPanelTarget: null,
    threadPanelPresentation: "inline",
    isServerThread: true,
    embedded: false,
    diffAvailable: false,
    browserAvailable: true,
    canOperatePreview: true,
    diffOpen: false,
    previewPanelOpen: false,
    rightPanelOpen: false,
    canMaximizeRightPanel: false,
    rightPanelMaximized: false,
    supportsPullRequests: false,
    pullRequestsSurfaceAvailable: false,
    subagentsSurfaceAvailable: false,
    gitCwd: null,
    activeProjectCwd: null,
    explicitDiffOpenRef: { current: null },
    onDiffPanelOpen: undefined,
  });
  return (
    <button type="button" onClick={toggleRightPanelStable}>
      Show workspace panel
    </button>
  );
}

it.each(["docked", "other"])(
  "preserves only an unrelated floating preview (%s)",
  async (floating) => {
    const panels = useRightPanelStore.getState();
    const miniPlayer = usePreviewMiniPlayerStore.getState();
    using _restore = {
      [Symbol.dispose]: () => {
        useRightPanelStore.setState(panels, true);
        usePreviewMiniPlayerStore.setState(miniPlayer, true);
      },
    };
    panels.openBrowser(thread, "docked");
    panels.close(thread);
    const source = browserMiniPlayerSource(floating);
    miniPlayer.open(thread, source);
    await using screen = await render(<TogglePanel />);

    await screen.getByRole("button", { name: "Show workspace panel" }).click();

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread).isOpen,
    ).toBe(true);
    expect(
      Object.values(usePreviewMiniPlayerStore.getState().byThreadKey).map((entry) => entry.source),
    ).toEqual(floating === "docked" ? [] : [source]);
  },
);
