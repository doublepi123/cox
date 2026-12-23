import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  formatDiagnosticsDuration,
  formatProcessName,
  formatShortProcessName,
} from "./DiagnosticsSettings.logic";

const runtime = vi.hoisted(() => ({ formattingLocale: "en" as string | undefined }));
vi.mock("../../i18n/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../i18n/runtime")>()),
  getFormattingLocale: () => runtime.formattingLocale,
}));

afterEach(() => {
  runtime.formattingLocale = "en";
});

describe("formatDiagnosticsDuration", () => {
  it("uses the app language's decimal separator", () => {
    runtime.formattingLocale = "de";
    expect(formatDiagnosticsDuration(1_500)).toBe("1,50 s");
    expect(formatDiagnosticsDuration(12_340)).toBe("12,3 s");
  });

  it("writes whole milliseconds in the locale's digits", () => {
    runtime.formattingLocale = "ar-EG";
    expect(formatDiagnosticsDuration(999.4)).toBe("٩٩٩ ms");
  });

  it("keeps rounding and drops an all-zero fraction", () => {
    expect(formatDiagnosticsDuration(999.4)).toBe("999 ms");
    expect(formatDiagnosticsDuration(1_999.6)).toBe("2 s");
    expect(formatDiagnosticsDuration(10_000)).toBe("10 s");
  });
});

describe("formatProcessName", () => {
  it("prefers the server display name with spaces", () => {
    expect(
      formatProcessName({
        command: "/usr/bin/python3 /tmp/my app.py",
        name: "python3 /tmp/my app.py",
      }),
    ).toBe("python3 /tmp/my app.py");
  });

  it("falls back to the command basename for older servers", () => {
    expect(formatProcessName({ command: "/usr/local/bin/node server.js" })).toBe("node");
  });
});

describe("formatShortProcessName", () => {
  it("keeps a character whole when a long process name is cut", () => {
    const name = formatShortProcessName({
      command: `/fake/${"n".repeat(38)}😀tail-of-a-long-name`,
    });
    expect(name).toBe(`${"n".repeat(38)}...`);

    const prefix = "n".repeat(37);
    expect(formatShortProcessName({ command: `/tmp/${prefix}🇨🇦-longer` })).toBe(`${prefix}...`);
  });

  it("keeps a server display name with spaces whole", () => {
    expect(
      formatShortProcessName({
        command: "/Applications/My App.app/Contents/MacOS/My App Helper --flag",
        name: "My App Helper --flag",
      }),
    ).toBe("My App Helper --flag");
  });
});
