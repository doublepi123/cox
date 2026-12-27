import { createServer } from "node:net";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { DesktopBrowserLinkSetup } from "@t3tools/contracts";

const host = "dev.cox.linked_browser";
const origin = "chrome-extension://eoiilhchjnbhafmfkgbejigahafenakd/";
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

// Chrome starts this bridge only while the user has an active pairing offer.
// Neither the one-time code nor a browser token is written to the filesystem.
export async function offerLocalPair(input: {
  home: string;
  resources: string;
  temporary: string;
  current: () => DesktopBrowserLinkSetup | null;
}) {
  const folder = join(input.home, "Library/Application Support/Google/Chrome/NativeMessagingHosts");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, host + ".json");
  const directory = mkdtempSync(join(input.temporary, "cox-link-"));
  const launcher = join(directory, "host");
  const socket = join(directory, "s");
  const manifest = JSON.stringify({
    name: host,
    description: "Cox local pairing",
    path: launcher,
    type: "stdio",
    allowed_origins: [origin],
  });
  let closed = false;
  const server = createServer((client) => {
    client.on("error", () => client.destroy());
    const setup = closed ? null : input.current();
    client.end(JSON.stringify(setup));
  });
  const close = () => {
    if (closed) return;
    closed = true;
    server.close();
    try {
      if (readFileSync(file, "utf8") === manifest) rmSync(file);
    } catch {
      // The user may have removed the registration.
    }
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      /* Already disconnected. */
    }
  };
  try {
    const node = join(input.resources, "runtime/bin/node");
    const helper = join(input.resources, "chrome-pair.cjs");
    writeFileSync(
      launcher,
      `#!/bin/sh\nexec ${quote(node)} ${quote(helper)} ${quote(socket)} "$@"\n`,
      { mode: 0o700 },
    );
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, () => resolve());
    });
    if (!input.current()) throw new Error("Pairing cancelled.");
    writeFileSync(file, manifest, { flag: "wx", mode: 0o600 });
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
