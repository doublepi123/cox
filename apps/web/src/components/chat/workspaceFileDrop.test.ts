import { describe, expect, it, vi } from "@effect/vitest";
import { makeWorkspaceFileDropHandlers, splitTransferredFiles } from "./workspaceFileDrop";

describe("splitTransferredFiles", () => {
  it("separates copied folders from files before attachment validation", () => {
    const folder = new File([], "photos.png");
    const emptyFile = new File([], "empty.txt");
    const image = new File(["image"], "photo.png", { type: "image/png" });

    expect(
      splitTransferredFiles({
        files: [folder, emptyFile, image],
        items: [
          {
            kind: "string",
            getAsFile: () => null,
            webkitGetAsEntry: () => null,
          },
          {
            kind: "file",
            getAsFile: () => folder,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
          {
            kind: "file",
            getAsFile: () => emptyFile,
            webkitGetAsEntry: () => ({ isDirectory: false }),
          },
          {
            kind: "file",
            getAsFile: () => image,
            webkitGetAsEntry: () => null,
          },
        ],
      }),
    ).toEqual({ files: [emptyFile, image], folders: [folder], unreadyImages: 0 });
  });

  it("ignores clipboard file items that cannot provide a file", () => {
    expect(
      splitTransferredFiles({
        files: [],
        items: [
          {
            kind: "file",
            getAsFile: () => null,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
          {
            kind: "file",
            type: "image/png",
            getAsFile: () => null,
            webkitGetAsEntry: () => null,
          },
        ],
      }),
    ).toEqual({ files: [], folders: [], unreadyImages: 1 });
  });
});

describe("makeWorkspaceFileDropHandlers", () => {
  it("reports dropped images whose file is not ready yet", () => {
    const onUnreadyImages = vi.fn();
    const addFiles = vi.fn();
    const handlers = makeWorkspaceFileDropHandlers({
      setDragActive: () => {},
      addFiles,
      addFolders: () => {},
      onUnreadyImages,
    });
    handlers.onDrop({
      dataTransfer: {
        types: ["Files"],
        files: [],
        items: [
          {
            kind: "file",
            type: "image/png",
            getAsFile: () => null,
            webkitGetAsEntry: () => null,
          },
        ],
        dropEffect: "none",
      },
      relatedTarget: null,
      currentTarget: { contains: () => false },
      preventDefault: () => {},
    });
    expect(onUnreadyImages).toHaveBeenCalledWith(1);
    expect(addFiles).not.toHaveBeenCalled();
  });
});
