import { describe, expect, it } from "@effect/vitest";
import { extractStreamedToolField, mcpToolPresentation } from "./mcpToolPresentation.ts";

describe("mcpToolPresentation", () => {
  it.each([
    "javascript:alert(1)",
    "file:///tmp/logo.png",
    "not a URL",
    "https://example.com/" + "x".repeat(4096),
  ])("ignores an invalid logo %s", (iconUrl) => {
    expect(
      mcpToolPresentation({
        serverName: "weather",
        toolName: "get_weather",
        iconUrl,
        title: "x".repeat(161),
      }),
    ).toEqual({
      title: "get weather",
      toolSource: { key: "mcp:weather", name: "weather", kind: "integration" },
    });
  });
});

describe("extractStreamedToolField", () => {
  it("reads a top-level string field while a tool call is still arriving", () => {
    expect(extractStreamedToolField('{"file_path":"/repo/src/a.ts"')).toEqual({
      file_path: "/repo/src/a.ts",
    });
    expect(extractStreamedToolField('{"nested":{"file_path":"/other"}}')).toBeNull();
    expect(extractStreamedToolField('{"command":"echo \\')).toBeNull();
    expect(extractStreamedToolField('{"command":"echo hi"')).toEqual({ command: "echo hi" });
  });
});
