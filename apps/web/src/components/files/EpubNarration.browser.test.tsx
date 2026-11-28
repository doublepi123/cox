import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { EpubNarration } from "./EpubNarration";

it("reports a decoding error after playback starts and allows narration to restart", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  await using screen = await render(
    <EpubNarration cues={[{ src: "/audio.wav", begin: 1 }]} frame={{ current: null }} />,
  );
  const player = screen.container.querySelector("audio")!;
  const read = screen.getByRole("button", { name: "Read aloud" });
  await read.click();
  expect(play).toHaveBeenCalledOnce();
  await expect.element(screen.getByRole("button", { name: "Pause narration" })).toBeVisible();
  await act(() => {
    Object.defineProperty(player, "error", {
      configurable: true,
      value: { code: 3, message: "Decoding failed" },
    });
    player.dispatchEvent(new Event("error"));
  });
  await expect.element(screen.getByText("Could not play narration.")).toBeVisible();
  await expect.element(read).toBeVisible();
  expect(player.hasAttribute("src")).toBe(false);
  await read.click();
  expect(play).toHaveBeenCalledTimes(2);
});
