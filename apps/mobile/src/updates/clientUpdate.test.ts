import { describe, expect, it } from "vite-plus/test";
import {
  checkClientUpdate,
  snoozeClientRelease,
  type InstalledClient,
  type UpdateStorage,
} from "./clientUpdate";

const installed: InstalledClient = { channel: "android", version: "1.9", build: "12.4" };
const manifest = {
  schema: 1,
  channels: {
    android: { version: "1.10", build: "13.2", notes: { en: "Release", "zh-CN": "发布" } },
  },
};

function storage(): UpdateStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

describe("launcher client updates", () => {
  it("compares dotted version and build components numerically", async () => {
    const result = await checkClientUpdate({
      installed,
      fetchManifest: async () => manifest,
      storage: storage(),
      now: 100,
    });
    expect(result.release).toMatchObject({ version: "1.10", build: "13.2" });
  });

  it("reuses a successful no-update check for 24 hours", async () => {
    const saved = storage();
    let calls = 0;
    const fetchManifest = async () => {
      calls++;
      return {
        schema: 1,
        channels: {
          android: {
            version: "1.9",
            build: "12.4",
            notes: { en: "", "zh-CN": "" },
          },
        },
      };
    };
    expect(await checkClientUpdate({ installed, fetchManifest, storage: saved, now: 100 })).toEqual(
      { release: null, checked: true },
    );
    expect(
      await checkClientUpdate({
        installed,
        fetchManifest,
        storage: saved,
        now: 100 + 23 * 60 * 60 * 1000,
      }),
    ).toEqual({ release: null, checked: false });
    expect(calls).toBe(1);
  });

  it("persists per-release snoozes for seven days and exposes it afterward", async () => {
    const saved = storage();
    const now = 1_000_000;
    let calls = 0;
    const fetchManifest = async () => {
      calls++;
      return manifest;
    };
    const first = await checkClientUpdate({ installed, fetchManifest, storage: saved, now });
    expect(first.release).not.toBeNull();
    snoozeClientRelease(saved, first.release!, now);
    expect(
      (await checkClientUpdate({ installed, fetchManifest, storage: saved, now: now + 1 })).release,
    ).toBeNull();
    expect(
      (
        await checkClientUpdate({
          installed,
          fetchManifest,
          storage: saved,
          now: now + 2,
          manual: true,
        })
      ).release,
    ).not.toBeNull();
    expect(calls).toBe(2);
    expect(
      (
        await checkClientUpdate({
          installed,
          fetchManifest,
          storage: saved,
          now: now + 7 * 24 * 60 * 60 * 1000,
        })
      ).release,
    ).not.toBeNull();
  });

  it("backs off failed checks but lets a manual check bypass the backoff", async () => {
    const saved = storage();
    let calls = 0;
    const fetchManifest = async () => {
      calls++;
      throw new Error("offline");
    };
    await checkClientUpdate({ installed, fetchManifest, storage: saved, now: 10_000 });
    expect(
      await checkClientUpdate({ installed, fetchManifest, storage: saved, now: 10_001 }),
    ).toEqual({ release: null, checked: false });
    expect(
      await checkClientUpdate({
        installed,
        fetchManifest,
        storage: saved,
        now: 10_002,
        manual: true,
      }),
    ).toEqual({ release: null, checked: true, error: true });
    expect(calls).toBe(2);
  });

  it("does not treat an invalid manifest as an up-to-date result", async () => {
    const result = await checkClientUpdate({
      installed,
      fetchManifest: async () => ({
        schema: 1,
        channels: {
          android: {
            version: "latest",
            build: "x",
            notes: { en: "", "zh-CN": "" },
          },
        },
      }),
      storage: storage(),
      now: 100,
      manual: true,
    });
    expect(result).toEqual({ release: null, checked: true, error: true });
  });

  it("rejects nonnumeric versions and builds", async () => {
    const result = await checkClientUpdate({
      installed,
      fetchManifest: async () => ({
        schema: 1,
        channels: {
          android: {
            ...manifest.channels.android,
            build: "13.beta",
          },
        },
      }),
      storage: storage(),
      now: 100,
      manual: true,
    });
    expect(result).toEqual({ release: null, checked: true, error: true });
  });
});
