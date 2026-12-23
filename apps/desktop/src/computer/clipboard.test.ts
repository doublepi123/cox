import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { NativeContext } from "./native.ts";
import { executeClipboard, type ClipboardDependency, type ClipboardImage } from "./clipboard.ts";

type Data = { text?: string; html?: string; image?: ClipboardImage };

const state = {
  formats: [] as string[],
  text: "",
  html: "",
  png: undefined as Buffer | undefined,
  emptyImage: false,
};

const imageFor = (png: Buffer): ClipboardImage => ({
  isEmpty: () => state.emptyImage || png.length === 0,
  toPNG: () => Buffer.from(png),
});

const clipboard = {
  availableFormats: () => [...state.formats],
  read: () => ({
    text: state.text,
    html: state.html,
    image: state.png ? imageFor(state.png) : imageFor(Buffer.alloc(0)),
  }),
  write: (data: Data) => {
    state.text = data.text ?? "";
    state.html = data.html ?? "";
    state.png = data.image ? data.image.toPNG() : undefined;
    state.formats = [
      ...(data.text !== undefined ? ["text/plain"] : []),
      ...(data.html !== undefined ? ["text/html"] : []),
      ...(data.image !== undefined ? ["image/png"] : []),
    ];
  },
  writeText: (text: string) => {
    state.text = text;
    state.html = "";
    state.png = undefined;
    state.formats = ["text/plain"];
  },
  writeImage: (image: ClipboardImage) => {
    state.text = "";
    state.html = "";
    state.png = image.toPNG();
    state.formats = ["image/png"];
  },
  clear: () => {
    state.formats = [];
    state.text = "";
    state.html = "";
    state.png = undefined;
  },
};

const dependency: ClipboardDependency = {
  clipboard,
  createImage: (pngBase64: string) => imageFor(Buffer.from(pngBase64, "base64")),
};

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("fixture-png"),
]);
const pngBase64 = png.toString("base64");

const useState = {
  supported: true,
  enabled: true,
  engine: "ready" as const,
  engineMessage: null,
  permissions: {
    screenRecording: "granted" as const,
    accessibility: "granted" as const,
    input: "granted" as const,
  },
  appName: "Cox",
  appPath: null,
  macosVersion: null,
  restartRequired: false,
  stopped: false,
  ready: true,
};

type ContextOptions = {
  confirm?: (detail: string) => Promise<boolean>;
  guard?: () => void;
  verify?: () => Promise<void>;
  requireForeground?: () => Promise<void>;
  rpc?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  windows?: () => Promise<unknown[]>;
  pngBase64?: string;
  platform?: NodeJS.Platform;
};

function context(options: ContextOptions = {}) {
  const calls = {
    confirm: vi.fn(options.confirm ?? (async () => true)),
    guard: vi.fn(options.guard ?? (() => {})),
    verify: vi.fn(options.verify ?? (async () => {})),
    requireForeground: vi.fn(options.requireForeground ?? (async () => {})),
    rpc: vi.fn(options.rpc ?? (async () => null)),
    windows: vi.fn(options.windows ?? (async () => [{ id: "window:one", focused: true }])),
  };
  const value: NativeContext = {
    threadId: "thread:one",
    pngBase64: options.pngBase64,
    platform: options.platform ?? "linux",
    guard: calls.guard,
    verify: calls.verify,
    requireForeground: calls.requireForeground,
    rpc: calls.rpc,
    confirm: calls.confirm,
    state: () => useState,
    windows: calls.windows,
  };
  return { value, calls };
}

const run = (command: Parameters<typeof executeClipboard>[0], options: ContextOptions = {}) => {
  const { value, calls } = context(options);
  return { result: executeClipboard(command, value, dependency), calls };
};

beforeEach(() => {
  state.formats = [];
  state.text = "";
  state.html = "";
  state.png = undefined;
  state.emptyImage = false;
});

describe("native clipboard", () => {
  it("requires confirmation before reading text, rich text, or images", async () => {
    state.formats = ["text/plain"];
    state.text = "plain";
    const first = run({ op: "clipboard_read" });
    await expect(first.result).resolves.toEqual({ text: "plain" });
    expect(first.calls.confirm).toHaveBeenCalledOnce();
    expect(first.calls.verify).toHaveBeenCalled();
    expect(first.calls.guard).toHaveBeenCalled();

    state.formats = ["text/plain", "text/html;charset=utf-8"];
    state.text = "rich";
    state.html = "<b>rich</b>";
    await expect(run({ op: "clipboard_read" }).result).resolves.toEqual({
      text: "rich",
      html: "<b>rich</b>",
    });

    state.formats = ["image/png"];
    state.text = "";
    state.html = "";
    state.png = png;
    await expect(run({ op: "clipboard_read" }).result).resolves.toEqual({
      pngBase64,
    });
  });

  it("fails closed on unsupported clipboard formats and on declined reads", async () => {
    state.formats = ["text/plain", "application/x-secret"];
    state.text = "plain";
    await expect(run({ op: "clipboard_read" }).result).rejects.toMatchObject({
      code: "invalid",
    });

    const declined = run({ op: "clipboard_read" }, { confirm: async () => false });
    await expect(declined.result).rejects.toMatchObject({ code: "declined" });
    expect(declined.calls.verify).not.toHaveBeenCalled();
  });

  it("propagates cancellation during confirmation without side effects", async () => {
    state.formats = ["text/plain"];
    state.text = "keep";
    const cancelled = { code: "cancelled", message: "Cancelled." };
    const read = run({ op: "clipboard_read" }, { confirm: async () => Promise.reject(cancelled) });
    await expect(read.result).rejects.toBe(cancelled);
    expect(read.calls.verify).not.toHaveBeenCalled();

    const paste = run(
      { op: "paste", windowId: "window:one", text: "temporary" },
      { confirm: async () => Promise.reject(cancelled) },
    );
    await expect(paste.result).rejects.toBe(cancelled);
    expect(paste.calls.requireForeground).not.toHaveBeenCalled();
    expect(paste.calls.rpc).not.toHaveBeenCalled();
    expect(state.text).toBe("keep");
  });

  it("writes confirmed text, rich text, and PNG images", async () => {
    const textWrite = run({ op: "clipboard_write", text: "hello" });
    await expect(textWrite.result).resolves.toEqual({ text: true });
    expect(state.formats).toEqual(["text/plain"]);
    expect(state.text).toBe("hello");
    expect(textWrite.calls.confirm).toHaveBeenCalledOnce();

    const richWrite = run({ op: "clipboard_write", text: "hello", html: "<b>hello</b>" });
    await expect(richWrite.result).resolves.toEqual({ text: true, html: true });
    expect(state.formats).toEqual(["text/plain", "text/html"]);
    expect(state.html).toBe("<b>hello</b>");

    const imageWrite = run({ op: "clipboard_write", artifactId: "artifact:one" }, { pngBase64 });
    await expect(imageWrite.result).resolves.toEqual({ image: true });
    expect(state.formats).toEqual(["image/png"]);
    expect(state.png?.equals(png)).toBe(true);
  });

  it("rejects empty, non-PNG, and undecodable image content before writing", async () => {
    await expect(run({ op: "clipboard_write" }).result).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(
      run(
        { op: "clipboard_write", artifactId: "a" },
        { pngBase64: Buffer.from("nope").toString("base64") },
      ).result,
    ).rejects.toMatchObject({ code: "invalid" });
    state.emptyImage = true;
    await expect(
      run({ op: "clipboard_write", artifactId: "a" }, { pngBase64 }).result,
    ).rejects.toMatchObject({ code: "invalid" });
    expect(state.formats).toEqual([]);
  });

  it("does not write when confirmation is declined or reverification fails", async () => {
    const declined = run({ op: "clipboard_write", text: "secret" }, { confirm: async () => false });
    await expect(declined.result).rejects.toMatchObject({ code: "declined" });
    expect(declined.calls.verify).not.toHaveBeenCalled();
    expect(state.formats).toEqual([]);

    const stale = { code: "stale-frame", message: "Target changed." };
    const failed = run(
      { op: "clipboard_write", text: "secret" },
      { verify: async () => Promise.reject(stale) },
    );
    await expect(failed.result).rejects.toBe(stale);
    expect(state.formats).toEqual([]);
  });

  it("pastes only after approval, foreground verification, and focus check", async () => {
    state.formats = ["text/plain"];
    state.text = "previous";
    const paste = run({ op: "paste", windowId: "window:one", text: "temporary" });
    await expect(paste.result).resolves.toEqual({
      windowId: "window:one",
      keys: ["ctrl", "v"],
    });
    expect(paste.calls.confirm).toHaveBeenCalledOnce();
    expect(paste.calls.requireForeground).toHaveBeenCalledOnce();
    expect(paste.calls.windows).toHaveBeenCalledOnce();
    expect(paste.calls.rpc).toHaveBeenCalledWith("keyChord", {
      target: "window:one",
      keys: ["ctrl", "v"],
      opts: { deliveryMode: "foreground" },
    });
    expect(state.text).toBe("previous");
  });

  it("uses the platform paste chord", async () => {
    state.formats = ["text/plain"];
    state.text = "previous";
    const paste = run(
      { op: "paste", windowId: "window:one", html: "<i>rich</i>" },
      { platform: "darwin" },
    );
    await expect(paste.result).resolves.toMatchObject({ keys: ["cmd", "v"] });
    expect(paste.calls.rpc).toHaveBeenCalledWith("keyChord", {
      target: "window:one",
      keys: ["cmd", "v"],
      opts: { deliveryMode: "foreground" },
    });
    expect(state.formats).toEqual(["text/plain"]);
    expect(state.html).toBe("");
  });

  it("refuses to paste when foreground control or focused window is missing", async () => {
    state.formats = ["text/plain"];
    state.text = "previous";
    const refused = { code: "control-required", message: "Foreground required." };
    const noGrant = run(
      { op: "paste", windowId: "window:one", text: "temporary" },
      { requireForeground: async () => Promise.reject(refused) },
    );
    await expect(noGrant.result).rejects.toBe(refused);
    expect(noGrant.calls.rpc).not.toHaveBeenCalled();
    expect(state.text).toBe("previous");

    const wrongFocus = run(
      { op: "paste", windowId: "window:one", text: "temporary" },
      { windows: async () => [{ id: "window:two", focused: true }] },
    );
    await expect(wrongFocus.result).rejects.toMatchObject({ code: "control-required" });
    expect(wrongFocus.calls.rpc).not.toHaveBeenCalled();
    expect(state.text).toBe("previous");
  });

  it("does not overwrite clipboard content the user changed during a paste", async () => {
    state.formats = ["text/plain"];
    state.text = "previous";
    const paste = run(
      { op: "paste", windowId: "window:one", text: "temporary" },
      {
        rpc: async () => {
          state.formats = ["text/plain"];
          state.text = "user changed";
          return null;
        },
      },
    );
    await expect(paste.result).resolves.toMatchObject({ windowId: "window:one" });
    expect(state.text).toBe("user changed");
  });

  it("restores the previous clipboard when paste fails and leaves unsupported state alone", async () => {
    state.formats = ["text/plain"];
    state.text = "previous";
    const failure = { code: "input-failed", message: "Paste failed." };
    const paste = run(
      { op: "paste", windowId: "window:one", text: "temporary" },
      { rpc: async () => Promise.reject(failure) },
    );
    await expect(paste.result).rejects.toBe(failure);
    expect(state.formats).toEqual(["text/plain"]);
    expect(state.text).toBe("previous");

    state.formats = ["text/rtf"];
    state.text = "unsupported";
    const blocked = run({ op: "paste", windowId: "window:one", text: "temporary" });
    await expect(blocked.result).rejects.toMatchObject({ code: "invalid" });
    expect(blocked.calls.requireForeground).not.toHaveBeenCalled();
    expect(state.text).toBe("unsupported");
  });

  it("restores a previous image after a successful paste", async () => {
    state.formats = ["image/png"];
    state.png = png;
    const paste = run({ op: "paste", windowId: "window:one", text: "temporary" });
    await expect(paste.result).resolves.toMatchObject({ windowId: "window:one" });
    expect(state.formats).toEqual(["image/png"]);
    expect(state.png?.equals(png)).toBe(true);
  });
});
