import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import { stashEntrySnippet } from "./ComposerStashMenu";

const entry = (prompt: string) => ({
  id: "stash-1",
  createdAt: "2026-10-01T00:00:00.000Z",
  prompt,
  attachments: [],
  droppedImageNames: [],
});

describe("stashEntrySnippet", () => {
  it("cuts a long prompt on a whole character with no space before the ellipsis", () => {
    expect(stashEntrySnippet(entry(`${"a".repeat(89)}😀 and more`))).toEqual({
      text: `${"a".repeat(89)}…`,
      direction: "ltr",
    });
    expect(stashEntrySnippet(entry(`${"a".repeat(88)}😀 and more`))).toEqual({
      text: `${"a".repeat(88)}😀…`,
      direction: "ltr",
    });
    expect(stashEntrySnippet(entry(`${"a".repeat(89)} word`))).toEqual({
      text: `${"a".repeat(89)}…`,
      direction: "ltr",
    });
  });

  it("does not cut a combining mark off its letter", () => {
    expect(stashEntrySnippet(entry(`${"a".repeat(89)}कि and more`))).toEqual({
      text: `${"a".repeat(89)}…`,
      direction: "ltr",
    });
    expect(stashEntrySnippet(entry(`${"a".repeat(89)}e\u0301 and more`))).toEqual({
      text: `${"a".repeat(89)}…`,
      direction: "ltr",
    });
  });

  it.each([87, 88])("keeps a Brahmi vowel sign with its letter after %i characters", (length) => {
    const prefix = "a".repeat(length);
    expect(stashEntrySnippet(entry(`${prefix}\u{11013}\u{11038} and more`))).toEqual({
      text: `${prefix}…`,
      direction: "ltr",
    });
  });

  it("shows context chips by their label", () => {
    const file = formatComposerContextReference({
      kind: "file",
      contextId: toComposerContextId("readme"),
      label: "README.md",
    });
    expect(stashEntrySnippet(entry(`Summarize ${file} please`))).toEqual({
      text: "Summarize README.md please",
      direction: "ltr",
    });
  });

  it("counts unreadable and still-saving images in an image-only prompt", () => {
    expect(stashEntrySnippet({ ...entry(""), unreadableImageNames: ["shot.png"] })).toEqual({
      text: "(1 image)",
      direction: "ltr",
    });
    expect(
      stashEntrySnippet({
        ...entry(""),
        droppedImageNames: ["big.png"],
        unreadableImageNames: ["shot.png"],
      }),
    ).toEqual({
      text: "(2 images)",
      direction: "ltr",
    });
    expect(stashEntrySnippet({ ...entry(""), pendingImageCount: 1 })).toEqual({
      text: "(1 image)",
      direction: "ltr",
    });
  });
});
