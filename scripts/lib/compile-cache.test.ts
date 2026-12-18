// @effect-diagnostics globalDate:off globalTimers:off -- Tests wait on the filesystem cleanup started by the compile cache.
import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { enableRuntimeCompileCache } from "./compile-cache.ts";

const roots: Array<string> = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => NodeFS.rm(root, { recursive: true, force: true })),
  );
});

describe("compile cache maintenance", () => {
  it("removes stale engine directories and keeps recent ones", async () => {
    const root = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cox-compile-cache-"));
    roots.push(root);
    const stale = NodePath.join(root, "v22.0.0-x64-12345678-1");
    const recent = NodePath.join(root, "v24.0.0-x64-12345678");
    for (const directory of [stale, recent]) {
      await NodeFS.mkdir(directory, { recursive: true });
    }
    await NodeFS.utimes(stale, 1, 1);
    await NodeFS.utimes(recent, 4_102_444_800, 4_102_444_800);
    enableRuntimeCompileCache(root);
    await vi.waitFor(async () => {
      expect(
        await NodeFS.stat(stale)
          .then(() => true)
          .catch(() => false),
      ).toBe(false);
    });
    expect(await NodeFS.stat(recent).then(() => true)).toBe(true);
  });
});
