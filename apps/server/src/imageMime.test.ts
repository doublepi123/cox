import { describe, expect, it } from "vite-plus/test";

import { inferImageExtension, parseBase64DataUrl } from "./imageMime.ts";

describe("imageMime", () => {
  it("parses base64 data URL with mime parameters", () => {
    expect(parseBase64DataUrl("data:image/png;charset=utf-8;base64,SGVsbG8=")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8=",
    });
  });

  it("parses base64 data URL with spaces in payload", () => {
    expect(parseBase64DataUrl("data:image/png;base64,SGVs bG8=\n")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8=",
    });
  });

  it("rejects payload with characters outside the base64 alphabet", () => {
    expect(parseBase64DataUrl("data:image/png;base64,SGVs!bG8=")).toBeNull();
    expect(parseBase64DataUrl("data:image/png;base64,SGVs,bG8=")).toBeNull();
  });

  // regression: #3952 image upload crashed dispatchCommand with a stack overflow
  it("rejects structurally malformed base64", () => {
    expect(parseBase64DataUrl("data:image/png;base64,AB=CD===")).toBeNull();
    expect(parseBase64DataUrl("data:image/png;base64,SGV=bG8=")).toBeNull();
    expect(parseBase64DataUrl("data:image/png;base64,SGVsbG8=====AAA")).toBeNull();
    expect(parseBase64DataUrl("data:image/png;base64,SGVsbG8")).toBeNull();
  });

  it("accepts base64 with one or two trailing padding characters", () => {
    expect(parseBase64DataUrl("data:image/png;base64,SGVsbA==")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbA==",
    });
    expect(parseBase64DataUrl("data:image/png;base64,SGVsbG8h")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8h",
    });
  });

  it("rejects empty or parameter-only media types", () => {
    expect(parseBase64DataUrl("data:;charset=utf-8;base64,SGVsbG8=")).toBeNull();
    expect(parseBase64DataUrl("data:charset=utf-8;base64,SGVsbG8=")).toBeNull();
  });

  it("accepts contiguous base64 without scanning character by character", () => {
    const chunked = `${"A".repeat(65_538)}==`;
    expect(parseBase64DataUrl(`data:image/png;base64,${chunked}`)).toEqual({
      mimeType: "image/png",
      base64: chunked,
    });
    expect(parseBase64DataUrl(`data:image/png;base64,${"A".repeat(65_532)}=AAAAAAA`)).toBeNull();
    expect(parseBase64DataUrl(`data:image/png;base64,${"A".repeat(65_535)}!AAAA`)).toBeNull();
    expect(parseBase64DataUrl(`data:image/png;base64,${"A".repeat(65_532)}    AAAA`)).toEqual({
      mimeType: "image/png",
      base64: "A".repeat(65_536),
    });
  });

  it("rejects empty and whitespace-only payloads", () => {
    expect(parseBase64DataUrl("data:image/png;base64,")).toBeNull();
    expect(parseBase64DataUrl("data:image/png;base64, \r\n")).toBeNull();
  });

  it("parses a case-insensitive scheme and mime type", () => {
    expect(parseBase64DataUrl("DATA:IMAGE/PNG;BASE64,SGVsbG8=")).toEqual({
      mimeType: "image/png",
      base64: "SGVsbG8=",
    });
  });

  it("does not read inherited keys from mime extension map", () => {
    expect(inferImageExtension({ mimeType: "constructor" })).toBe(".bin");
  });
});
