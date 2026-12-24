import { describe, expect, it } from "vite-plus/test";

import {
  classifyToolActivity,
  commandNotificationLabel,
  dynamicToolSurface,
  fileChangeOperation,
  formatSearchToolLabel,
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

describe("toolActivity shared upstream fixes", () => {
  it("shows the search term and glob when no target directory is present", () => {
    expect(formatSearchToolLabel({ input: { query: "needle", glob: "*.ts" } })).toBe(
      "Searched needle in *.ts",
    );
    expect(formatSearchToolLabel({ input: { pattern: "needle", glob: "src/**/*.ts" } })).toBe(
      "Searched needle in src/**/*.ts",
    );
  });

  it("parses only single-command notifications and rejects multi-command summaries", () => {
    const command = (summary: string) => ({ source: { kind: "command" as const }, summary });

    for (const summary of [
      'Command "npm test" and command "npm run lint" finished',
      'Command "npm test" failed (exit 1) and command "npm run lint" finished',
      'Command "a" failed (exit 1), command was stopped (exit -15) and command "c" finished',
    ]) {
      expect(commandNotificationLabel(command(summary))).toBeUndefined();
      expect(truncatedCommandNotificationPrefix(command(summary))).toBeUndefined();
    }

    expect(commandNotificationLabel(command('Command "echo "a" and command" finished'))).toEqual({
      label: 'Command "echo "a" and command',
      command: 'echo "a" and command',
      suffix: '" finished',
    });
    expect(
      truncatedCommandNotificationPrefix(command('Command "pnpm test --filter…" failed (exit -1)')),
    ).toBe("pnpm test --filter");

    const counted = (commandCount: number) => ({
      source: { kind: "command" as const, commandCount },
      summary: 'Command "alpha" and command "beta…" finished',
    });
    expect(commandNotificationLabel(counted(1))?.suffix).toBe('" finished');
    expect(truncatedCommandNotificationPrefix(counted(1))).toBe('alpha" and command "beta');
    expect(commandNotificationLabel(counted(2))).toBeUndefined();
  });

  it("maps OpenCode 2 single-file patch statuses and leaves multi-file changes undefined", () => {
    const fileChange = (extra: object) =>
      ({ type: "file_change", fileName: "sample.txt", ...extra }) as Parameters<
        typeof fileChangeOperation
      >[0];
    expect(
      fileChangeOperation(
        fileChange({ operation: "create", changes: [{ operation: "added", path: "sample.txt" }] }),
      ),
    ).toBe("create");
    expect(
      fileChangeOperation(
        fileChange({ operation: "edit", changes: [{ operation: "modified", path: "sample.txt" }] }),
      ),
    ).toBe("edit");
    expect(
      fileChangeOperation(
        fileChange({
          operation: "delete",
          changes: [{ operation: "deleted", path: "sample.txt" }],
        }),
      ),
    ).toBe("delete");
    expect(
      fileChangeOperation(
        fileChange({
          changes: [{ operation: "modified", path: "new.txt", oldPath: "old.txt" }],
        }),
      ),
    ).toBe("move");
    expect(
      fileChangeOperation(
        fileChange({
          operation: "edit",
          changes: [
            { operation: "modified", path: "a.ts" },
            { operation: "added", path: "b.ts" },
          ],
        }),
      ),
    ).toBeUndefined();
  });
});
