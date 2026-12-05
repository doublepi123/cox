import "~/index.css";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { AttachmentFilePreview } from "./AttachmentFilePreview";

it("does not overwrite the selected slide when a programmatic jump clamps at maximum scroll", async () => {
  const { OfficePages } = await import("./office/OfficePages");
  const scroll = createRef<(index: number, y?: number) => void>();
  const changed = vi.fn();
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:400px;height:500px";
  await using screen = await render(
    <OfficePages
      pages={Array.from({ length: 6 }, () => ({ width: 400, height: 240 }))}
      label="Slide"
      paint={async () => undefined}
      scrollRef={scroll}
      onPageChange={changed}
      onError={(error) => {
        throw error;
      }}
    />,
    { container },
  );
  const scroller = screen.container.querySelector<HTMLElement>("[data-office-pages]")!;
  await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight));

  const scrollToAndWait = async (index: number) => {
    const scrolled = new Promise<void>((resolve) =>
      scroller.addEventListener("scroll", () => resolve(), { once: true }),
    );
    await act(() => scroll.current?.(index));
    await act(async () => {
      await scrolled;
    });
  };

  await scrollToAndWait(3);
  expect(scroller.scrollTop + scroller.clientHeight).toBeLessThan(scroller.scrollHeight - 1);
  await scrollToAndWait(4);
  expect(scroller.scrollTop + scroller.clientHeight).toBeGreaterThanOrEqual(
    scroller.scrollHeight - 1,
  );
  expect(changed).not.toHaveBeenCalled();

  // Clamped jumps that do not move scrollTop emit no scroll event and must not swallow later user scrolls.
  await act(() => scroll.current?.(5));
  await act(() => scroll.current?.(4));
  await act(() => {
    scroller.scrollTop = 10;
  });
  await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(0));
  await act(() => {
    scroller.scrollTop = scroller.scrollHeight;
  });
  await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(5));
});

it("scrolls to a page requested before layout adds it once its row mounts", async () => {
  const { OfficePages } = await import("./office/OfficePages");
  const scroll = createRef<(index: number, y?: number) => void>();
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:400px;height:400px";
  const pages = (count: number) => (
    <OfficePages
      pages={Array.from({ length: count }, () => ({ width: 400, height: 240 }))}
      label="Page"
      paint={async () => undefined}
      scrollRef={scroll}
      onError={(error) => {
        throw error;
      }}
    />
  );
  await using screen = await render(pages(6), { container });
  const scroller = screen.container.querySelector<HTMLElement>("[data-office-pages]")!;
  await act(() => scroll.current?.(58));
  expect(scroller.scrollTop).toBe(0);
  await screen.rerender(pages(60));
  await vi.waitFor(() => {
    const row = screen.container.querySelector<HTMLElement>('[aria-label="Page 59"]');
    expect(row).not.toBeNull();
    expect(scroller.scrollTop).toBe(row!.offsetTop - 24);
  });
});

it.each([
  [
    new URL("../../../test/fixtures/file-passwords/locked.docx", import.meta.url),
    "docx",
    "Unlocked Word",
  ],
  [
    new URL("../../../test/fixtures/file-passwords/standard.docx", import.meta.url),
    "docx",
    "Unlocked Word",
  ],
  [
    new URL("../../../test/fixtures/file-passwords/locked.odt", import.meta.url),
    "odt",
    "Unlocked Writer",
  ],
  [
    new URL("../../../test/fixtures/file-passwords/locked.epub", import.meta.url),
    "epub",
    "Unlocked EPUB",
  ],
] as const)("opens the password-protected document at %s", async (src, kind, content) => {
  const blob = await fetch(src).then((response) => response.blob());
  const file = new File([blob], `locked.${kind}`, { type: "application/octet-stream" });
  await using screen = await render(
    <AttachmentFilePreview
      name={file.name}
      mimeType={file.type}
      file={file}
      sizeBytes={file.size}
    />,
  );
  const password = screen.getByLabelText("File password");
  await password.fill("wrong");
  await screen.getByRole("button", { name: "Unlock" }).click();
  await expect.element(screen.getByText("Incorrect password. Try again.")).toBeVisible();
  await expect.element(password).toHaveFocus();
  await password.fill("open me");
  await screen.getByRole("button", { name: "Unlock" }).click();
  if (kind === "docx") await expect.element(screen.getByText(content)).toBeVisible();
  else {
    await vi.waitFor(() => {
      const frame = screen.container.querySelector("iframe");
      expect(frame?.getAttribute("srcdoc")).toContain(content);
    });
  }
});
