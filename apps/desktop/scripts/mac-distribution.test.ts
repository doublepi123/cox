import { appendFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vite-plus/test";
import {
  finalizeMacDiskImage,
  macDistributionRequired,
  macNotaryArguments,
  rebuildMacDiskImageBlockMap,
  verifyMacDiskImage,
} from "./mac-distribution.ts";

const credentials = ["--key", "/tmp/test.p8", "--key-id", "TESTKEY", "--issuer", "TESTISSUER"];

it("requires notarization credentials for signed disk images", () => {
  expect(macDistributionRequired({})).toBe(false);
  expect(macDistributionRequired({ COX_REQUIRE_MAC_DISTRIBUTION: "true" })).toBe(true);
  expect(() => macNotaryArguments({ APPLE_API_KEY: "/tmp/test.p8" })).toThrow(/credentials/);
  expect(
    macNotaryArguments({
      APPLE_API_KEY: "/tmp/test.p8",
      APPLE_API_KEY_ID: "TESTKEY",
      APPLE_API_ISSUER: "TESTISSUER",
    }),
  ).toEqual(credentials);
});

it("verifies the signed DMG, notarizes and staples it before regenerating the blockmap", async () => {
  const calls: string[] = [];
  await finalizeMacDiskImage(
    "/tmp/Cox.dmg",
    credentials,
    async (dmg) => {
      calls.push("blockmap " + dmg);
    },
    (command, args) => {
      calls.push([command, ...args].join(" "));
      return JSON.stringify({ status: "Accepted", id: "test" });
    },
  );
  expect(calls).toEqual([
    expect.stringMatching(/^codesign --verify --strict/),
    expect.stringMatching(/^xcrun notarytool submit \/tmp\/Cox\.dmg /),
    "xcrun stapler staple /tmp/Cox.dmg",
    expect.stringMatching(/^codesign --verify --strict/),
    "xcrun stapler validate /tmp/Cox.dmg",
    "spctl --assess --type open --context context:primary-signature --verbose=4 /tmp/Cox.dmg",
    "blockmap /tmp/Cox.dmg",
  ]);
});

it.each(["Invalid", "In Progress", undefined])(
  "refuses to staple or publish %s notarization",
  async (status) => {
    const calls: string[] = [];
    await expect(
      finalizeMacDiskImage(
        "Cox.dmg",
        credentials,
        async () => {
          calls.push("blockmap");
        },
        (command, args) => {
          calls.push(command + " " + args[0]);
          return JSON.stringify({ status, id: "test" });
        },
      ),
    ).rejects.toThrow(/did not accept/);
    expect(calls).toEqual(["codesign --verify", "xcrun notarytool"]);
  },
);

it("checks the disk image against the application signing team", () => {
  const calls: string[][] = [];
  verifyMacDiskImage("Cox.dmg", "TEAM123456", (command, args) => {
    calls.push([command, ...args]);
    return "";
  });
  expect(calls[0]).toContainEqual(
    expect.stringContaining('certificate leaf[subject.OU] = "TEAM123456"'),
  );
});

it("regenerates the real updater blockmap from the stapled bytes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cox-dmg-blockmap-test-"));
  try {
    const dmg = join(directory, "Cox.dmg");
    await writeFile(dmg, Buffer.alloc(2048, 1));
    await rebuildMacDiskImageBlockMap(dmg);
    const original = await readFile(dmg + ".blockmap");
    await finalizeMacDiskImage(dmg, credentials, rebuildMacDiskImageBlockMap, (command, args) => {
      if (command === "xcrun" && args[0] === "stapler" && args[1] === "staple")
        appendFileSync(dmg, Buffer.alloc(1024, 2));
      return JSON.stringify({ status: "Accepted", id: "test" });
    });
    const final = await readFile(dmg + ".blockmap");
    expect(final).not.toEqual(original);
    const blockmap = JSON.parse(gunzipSync(final).toString()) as {
      version: string;
      files: { sizes: number[] }[];
    };
    expect(blockmap.version).toBe("2");
    expect(blockmap.files[0]?.sizes.reduce((sum, size) => sum + size, 0)).toBe(3072);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
