import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { BrowserLink } from "./broker.ts";
import { offerLocalPair } from "./local-pair.ts";

const origin = "chrome-extension://eoiilhchjnbhafmfkgbejigahafenakd/";
function request(path: string, caller = origin) {
  return new Promise((resolve, reject) => {
    const child = execFile(path, [caller], { encoding: "buffer" }, (error, out) => {
      if (error) return reject(error);
      if (out.length < 4 || out.readUInt32LE() !== out.length - 4)
        return reject(new Error("invalid frame"));
      resolve(JSON.parse(out.subarray(4).toString()));
    });
    const body = Buffer.from(JSON.stringify({ action: "pair" }));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    child.stdin?.on("error", () => {}).end(Buffer.concat([header, body]));
  });
}

it.skipIf(process.platform === "win32")(
  "limits the native offer to one extension and one live pairing, preserving other registrations",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "cox' test-"));
    const file = join(
      home,
      "Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.cox.linked_browser.json",
    );
    const broker = new BrowserLink();
    const threadId = "test";
    const setup = await broker.start({ threadId });
    const input = {
      home,
      resources: home,
      temporary: tmpdir(),
      current: () => (broker.pending(threadId, setup) ? setup : null),
    };
    let close: (() => void) | undefined;
    try {
      mkdirSync(join(home, "runtime/bin"), { recursive: true });
      symlinkSync(process.execPath, join(home, "runtime/bin/node"));
      symlinkSync(
        join(import.meta.dirname, "../../chrome-pair.cjs"),
        join(home, "chrome-pair.cjs"),
      );
      close = await offerLocalPair(input);
      const raw = readFileSync(file, "utf8");
      const manifest = JSON.parse(raw);
      expect(manifest.allowed_origins).toEqual([origin]);
      expect(raw + readFileSync(manifest.path, "utf8")).not.toContain(setup.pairingCode);
      await expect(offerLocalPair(input)).rejects.toThrow();
      await expect(request(manifest.path, "chrome-extension://other/")).rejects.toThrow();
      expect(await request(manifest.path)).toEqual(setup);
      const pair = () =>
        fetch(setup.endpoint + "/pair", {
          method: "POST",
          headers: { Origin: origin.slice(0, -1), "Content-Type": "application/json" },
          body: JSON.stringify({ code: setup.pairingCode }),
        });
      expect((await pair()).status).toBe(200);
      expect(broker.status(threadId)).toMatchObject({ paired: true, origin: null });
      expect(await request(manifest.path)).toBeNull();
      expect((await pair()).status).toBe(403);
      close();
      expect(existsSync(file)).toBe(false);
      expect(existsSync(manifest.path)).toBe(false);
      const next = await broker.start({ threadId });
      close = await offerLocalPair({
        ...input,
        current: () => (broker.pending(threadId, next) ? next : null),
      });
      const launcher = JSON.parse(readFileSync(file, "utf8")).path;
      broker.revoke(threadId);
      expect(await request(launcher)).toBeNull();
      writeFileSync(file, "replacement");
      close();
      expect(readFileSync(file, "utf8")).toBe("replacement");
    } finally {
      close?.();
      broker.revoke();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it("rejects expired and superseded local offers", async () => {
  const broker = new BrowserLink();
  const threadId = "test";
  try {
    const old = await broker.start({ threadId });
    const next = await broker.start({ threadId });
    expect(broker.pending(threadId, old)).toBe(false);
    expect(broker.pending(threadId, next)).toBe(true);
    using _clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 301000);
    expect(broker.pending(threadId, next)).toBe(false);
  } finally {
    broker.revoke();
  }
});
