import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import { BrowserLink } from "./broker.ts";

const extension = "chrome-extension://eoiilhchjnbhafmfkgbejigahafenakd";

function request(endpoint: string, route: string, value: unknown, origin = extension) {
  return fetch(`${endpoint}/${route}`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
}

describe("Linked Chrome loopback broker", () => {
  it("accepts only its extension and one-time code, scopes commands to one thread and grant, then revokes", async () => {
    const broker = new BrowserLink();
    try {
      const { endpoint, pairingCode } = await broker.start({ threadId: "owner" });
      const wrongOrigin = await request(
        endpoint,
        "pair",
        { code: pairingCode },
        "https://bad.test",
      );
      expect(wrongOrigin.status).toBe(403);
      expect(wrongOrigin.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect((await request(endpoint, "pair", { code: "bad" })).status).toBe(403);
      const paired = await request(endpoint, "pair", { code: pairingCode });
      expect(paired.status).toBe(200);
      const { token } = (await paired.json()) as { token: string };
      expect((await request(endpoint, "pair", { code: pairingCode })).status).toBe(403);
      const grant = randomUUID();
      const post = (route: string, extra?: Record<string, unknown>) =>
        request(endpoint, route, { token, grant, ...extra });
      expect((await post("share", { origin: "http://bad.test" })).status).toBe(400);
      expect((await post("share", { origin: "https://documents.test" })).status).toBe(200);
      expect(broker.status("owner")).toEqual({
        paired: true,
        origin: "https://documents.test",
      });
      await expect(broker.execute("other", { operation: "inspect" })).rejects.toThrow(
        /No Chrome tab shared/,
      );
      const pending = broker.execute("owner", { operation: "upload", ref: "sample" });
      const rejected = expect(pending).rejects.toThrow(/unshared or navigated/);
      const next = await post("next");
      const { command } = (await next.json()) as { command: { id: string } };
      expect(command).toMatchObject({ operation: "upload", ref: "sample" });
      expect(await (await post("next")).json()).toEqual({ command: null });
      expect((await post("permit", { id: "invalid" })).status).toBe(409);
      expect((await post("permit", { id: command.id })).status).toBe(200);
      expect((await post("revoke")).status).toBe(200);
      await rejected;
      expect((await post("permit", { id: command.id })).status).toBe(409);
      expect(broker.status("owner").origin).toBeNull();
    } finally {
      broker.revoke();
    }
  });

  it("will not accept a stale result after the thread starts a fresh pairing", async () => {
    const broker = new BrowserLink();
    try {
      const { endpoint, pairingCode } = await broker.start({ threadId: "first" });
      const { token } = (await (await request(endpoint, "pair", { code: pairingCode })).json()) as {
        token: string;
      };
      const grant = randomUUID();
      await request(endpoint, "share", { token, grant, origin: "http://127.0.0.1:1234" });
      const pending = broker.execute("first", { operation: "click", ref: "sample" });
      const rejected = expect(pending).rejects.toThrow(/revoked/);
      await request(endpoint, "next", { token, grant });
      const replacement = await broker.start({ threadId: "second" });
      await rejected;
      expect((await request(replacement.endpoint, "session", { token })).status).toBe(403);
      expect((await request(replacement.endpoint, "pair", { code: pairingCode })).status).toBe(403);
      expect(broker.status("first")).toEqual({ paired: false, origin: null });
    } finally {
      broker.revoke();
    }
  });
});
