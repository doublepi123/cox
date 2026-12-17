import { describe, expect, it } from "vite-plus/test";

import {
  classifyToolActivity,
  commandNotificationLabel,
  dynamicToolSurface,
  fileChangeOperation,
  mergeToolActivityData,
  truncatedCommandNotificationPrefix,
} from "./toolActivity.ts";

describe("toolActivity", () => {
  it("splits a command notification into its command label and status suffix", () => {
    const command = (summary: string) => ({ source: { kind: "command" as const }, summary });
    expect(commandNotificationLabel(command('Command "pnpm test" failed (exit 1)'))).toEqual({
      label: 'Command "pnpm test',
      command: "pnpm test",
      suffix: '" failed (exit 1)',
    });
    expect(commandNotificationLabel(command("Task finished"))).toBeUndefined();
    expect(
      commandNotificationLabel({
        source: { kind: "task" } as never,
        summary: 'Command "a" finished',
      }),
    ).toBeUndefined();
    expect(truncatedCommandNotificationPrefix(command('Command "pnpm te…" finished'))).toBe(
      "pnpm te",
    );
    expect(
      truncatedCommandNotificationPrefix(command('Command "pnpm test" finished')),
    ).toBeUndefined();
  });
  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("classifies Claude search tools ahead of their broad file-read request kind", () => {
    for (const toolName of ["Glob", "Grep", "LS"]) {
      expect(classifyToolActivity({ requestKind: "file-read", data: { toolName } })).toBe("search");
    }
    expect(classifyToolActivity({ requestKind: "file-read", data: { toolName: "Read" } })).toBe(
      "read",
    );
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it("recognizes native computer tool calls before result metadata exists", () => {
    expect(dynamicToolSurface("computer", {})).toBe("computer");
    expect(dynamicToolSurface("computer_actions", {})).toBe("computer");
  });

  it("recognizes computer-use REPL calls before result metadata exists", () => {
    expect(dynamicToolSurface("cua_repl.js", {})).toBe("computer");
    for (const name of ["node_repl.js", "js"]) {
      expect(dynamicToolSurface(name, { code: "await sky.get_app_state(app);" })).toBe("computer");
      expect(dynamicToolSurface(name, { code: "const sky = await import('@oai/sky');" })).toBe(
        "computer",
      );
      expect(dynamicToolSurface(name, { code: "await fs.readFile(path);" })).toBeUndefined();
    }
    expect(dynamicToolSurface("github.js", { code: "await sky.click(app);" })).toBeUndefined();
  });
});

describe("fileChangeOperation", () => {
  const item = (fields: object) =>
    ({ type: "file_change", fileName: "a.ts", ...fields }) as Parameters<
      typeof fileChangeOperation
    >[0];

  it.each([
    [{ operation: "create" }, "create"],
    [{}, undefined],
    [{ changes: [{ operation: "add", path: "a.ts" }] }, "create"],
    [{ changes: [{ operation: "modify", path: "a.ts" }] }, "edit"],
    [{ changes: [{ operation: "update", path: "b.ts", oldPath: "a.ts" }] }, "move"],
    [{ changes: [{ operation: "delete", path: "a.ts" }] }, "delete"],
    [
      {
        operation: "edit",
        changes: [
          { operation: "add", path: "a.ts" },
          { operation: "modify", path: "b.ts" },
        ],
      },
      undefined,
    ],
  ])("reads %j as %s", (fields, expected) => {
    expect(fileChangeOperation(item(fields))).toBe(expected);
  });
});
