import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

type Run = (command: string, args: string[]) => string;
const runCommand: Run = (command, args) =>
  execFileSync(command, args, { encoding: "utf8", timeout: 45 * 60_000 });

export function macDistributionRequired(env: NodeJS.ProcessEnv): boolean {
  return env.COX_REQUIRE_MAC_DISTRIBUTION === "true";
}

export function macNotaryArguments(env: NodeJS.ProcessEnv): string[] {
  const { APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER } = env;
  if (!APPLE_API_KEY || !APPLE_API_KEY_ID || !APPLE_API_ISSUER)
    throw new Error("Signed macOS distribution requires Apple notarization credentials.");
  return ["--key", APPLE_API_KEY, "--key-id", APPLE_API_KEY_ID, "--issuer", APPLE_API_ISSUER];
}

function verifyDiskImageSignature(dmg: string, team: string | undefined, run: Run): void {
  const requirement =
    "anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" +
    (team ? ' and certificate leaf[subject.OU] = "' + team + '"' : "");
  run("codesign", ["--verify", "--strict", "-R", "=" + requirement, dmg]);
}

export function verifyMacDiskImage(dmg: string, team?: string, run: Run = runCommand): void {
  verifyDiskImageSignature(dmg, team, run);
  run("xcrun", ["stapler", "validate", dmg]);
  run("spctl", [
    "--assess",
    "--type",
    "open",
    "--context",
    "context:primary-signature",
    "--verbose=4",
    dmg,
  ]);
}

export async function finalizeMacDiskImage(
  dmg: string,
  credentials: string[],
  rebuildBlockMap: (dmg: string) => Promise<void>,
  run: Run = runCommand,
): Promise<void> {
  verifyDiskImageSignature(dmg, undefined, run);
  const result = JSON.parse(
    run("xcrun", [
      "notarytool",
      "submit",
      dmg,
      ...credentials,
      "--wait",
      "--timeout",
      "40m",
      "--output-format",
      "json",
    ]),
  ) as { status?: string; id?: string };
  assert.equal(
    result.status,
    "Accepted",
    "Apple did not accept DMG notarization: " + (result.id ?? "unknown submission"),
  );
  run("xcrun", ["stapler", "staple", dmg]);
  verifyMacDiskImage(dmg, undefined, run);
  await rebuildBlockMap(dmg);
}

export async function rebuildMacDiskImageBlockMap(dmg: string): Promise<void> {
  const require = createRequire(import.meta.url);
  const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
  assert.equal(builderRequire("app-builder-lib/package.json").version, "26.18.0");
  const { buildBlockMap } = builderRequire("app-builder-lib/out/targets/blockmap/blockmap.js") as {
    buildBlockMap: (input: string, compression: "gzip", output: string) => Promise<unknown>;
  };
  await buildBlockMap(dmg, "gzip", dmg + ".blockmap");
}
