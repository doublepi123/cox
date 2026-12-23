import { randomUUID } from "node:crypto";
import { getEventListeners } from "node:events";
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

async function pair(endpoint: string, pairingCode: string): Promise<string> {
  const response = await request(endpoint, "pair", { code: pairingCode });
  expect(response.status).toBe(200);
  const { token } = (await response.json()) as { token: string };
  return token;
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
        connected: true,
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
      const token = await pair(endpoint, pairingCode);
      const grant = randomUUID();
      await request(endpoint, "share", { token, grant, origin: "http://127.0.0.1:1234" });
      const pending = broker.execute("first", { operation: "click", ref: "sample" });
      const rejected = expect(pending).rejects.toThrow(/revoked/);
      await request(endpoint, "next", { token, grant });
      const replacement = await broker.start({ threadId: "first" });
      await rejected;
      expect((await request(replacement.endpoint, "session", { token })).status).toBe(403);
      expect((await request(replacement.endpoint, "pair", { code: pairingCode })).status).toBe(403);
      expect(broker.status("first")).toEqual({ paired: false, origin: null, connected: false });
    } finally {
      broker.revoke();
    }
  });

  it("isolates links per thread and only revokes the selected thread or all links", async () => {
    const broker = new BrowserLink();
    try {
      const owner = await broker.start({ threadId: "owner" });
      const ownerToken = await pair(owner.endpoint, owner.pairingCode);
      const ownerGrant = randomUUID();
      await request(owner.endpoint, "share", {
        token: ownerToken,
        grant: ownerGrant,
        origin: "https://documents.test",
      });
      const ownerPending = broker.execute("owner", { operation: "click", ref: "sample" });
      const other = await broker.start({ threadId: "other" });
      expect(broker.status("owner")).toEqual({
        paired: true,
        origin: "https://documents.test",
        connected: true,
      });
      expect(broker.status("other")).toEqual({ paired: false, origin: null, connected: false });
      const ownerNext = await request(owner.endpoint, "next", {
        token: ownerToken,
        grant: ownerGrant,
      });
      const { command } = (await ownerNext.json()) as { command: { id: string } };
      expect(command).toMatchObject({ operation: "click", ref: "sample" });

      expect(
        (
          await request(other.endpoint, "pair", {
            code: owner.pairingCode,
          })
        ).status,
      ).toBe(403);
      expect((await request(other.endpoint, "session", { token: ownerToken })).status).toBe(403);
      const otherToken = await pair(other.endpoint, other.pairingCode);
      expect((await request(other.endpoint, "session", { token: ownerToken })).status).toBe(403);
      expect((await request(owner.endpoint, "session", { token: otherToken })).status).toBe(403);
      const otherGrant = randomUUID();
      await request(other.endpoint, "share", {
        token: otherToken,
        grant: otherGrant,
        origin: "https://other.test",
      });
      expect(broker.status("other")).toEqual({
        paired: true,
        origin: "https://other.test",
        connected: true,
      });
      const otherPending = broker.execute("other", { operation: "inspect" });
      const otherNext = await request(other.endpoint, "next", {
        token: otherToken,
        grant: otherGrant,
      });
      const otherResult = (await otherNext.json()) as {
        command: { id: string; operation: string };
      };
      expect(otherResult.command).toMatchObject({ operation: "inspect" });
      expect(otherResult.command.id).not.toBe(command.id);
      await request(other.endpoint, "result", {
        token: otherToken,
        grant: otherGrant,
        id: otherResult.command.id,
        ok: true,
        result: { inspected: true },
      });
      await expect(otherPending).resolves.toEqual({ inspected: true });
      await request(owner.endpoint, "result", {
        token: ownerToken,
        grant: ownerGrant,
        id: command.id,
        ok: true,
        result: { clicked: true },
      });
      await expect(ownerPending).resolves.toEqual({ clicked: true });

      const ownerPendingAgain = broker.execute("owner", { operation: "inspect" });
      const ownerRejected = expect(ownerPendingAgain).rejects.toThrow(/revoked/);
      broker.revoke("owner");
      await ownerRejected;
      expect(broker.status("owner")).toEqual({ paired: false, origin: null, connected: false });
      expect(broker.status("other")).toEqual({
        paired: true,
        origin: "https://other.test",
        connected: true,
      });
      const finalPending = broker.execute("other", { operation: "inspect" });
      const otherRejected = expect(finalPending).rejects.toThrow(/revoked/);
      broker.revoke();
      await otherRejected;
      expect(broker.status("other")).toEqual({ paired: false, origin: null, connected: false });
    } finally {
      broker.revoke();
    }
  });

  it("cancels only the aborted pending command and rejects stale permits and results", async () => {
    const broker = new BrowserLink();
    try {
      const { endpoint, pairingCode } = await broker.start({ threadId: "owner" });
      const token = await pair(endpoint, pairingCode);
      const grant = randomUUID();
      await request(endpoint, "share", { token, grant, origin: "https://documents.test" });
      const post = (route: string, extra?: Record<string, unknown>) =>
        request(endpoint, route, { token, grant, ...extra });
      const alreadyAborted = new AbortController();
      alreadyAborted.abort();
      await expect(
        broker.execute("owner", { operation: "status" }, alreadyAborted.signal),
      ).rejects.toMatchObject({ code: "cancelled" });

      const controller = new AbortController();
      const first = broker.execute(
        "owner",
        { operation: "click", ref: "sample" },
        controller.signal,
      );
      const firstRejected = expect(first).rejects.toMatchObject({ code: "cancelled" });
      const firstNext = await post("next");
      const firstCommand = (await firstNext.json()) as { command: { id: string } };
      expect((await post("permit", { id: firstCommand.command.id })).status).toBe(200);
      controller.abort();
      await firstRejected;
      expect((await post("permit", { id: firstCommand.command.id })).status).toBe(409);
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      expect(broker.status("owner")).toEqual({
        paired: true,
        origin: "https://documents.test",
        connected: true,
      });
      expect(await (await post("next")).json()).toEqual({ command: null });
      expect((await post("permit", { id: firstCommand.command.id })).status).toBe(409);
      expect(
        (
          await post("result", {
            id: firstCommand.command.id,
            ok: true,
            result: "stale",
          })
        ).status,
      ).toBe(409);

      const secondController = new AbortController();
      const second = broker.execute("owner", { operation: "inspect" }, secondController.signal);
      const secondNext = await post("next");
      const secondCommand = (await secondNext.json()) as { command: { id: string } };
      expect(secondCommand.command.id).not.toBe(firstCommand.command.id);
      expect((await post("permit", { id: firstCommand.command.id })).status).toBe(409);
      expect(
        (
          await post("result", {
            id: firstCommand.command.id,
            ok: true,
            result: "stale",
          })
        ).status,
      ).toBe(409);
      expect((await post("permit", { id: secondCommand.command.id })).status).toBe(200);
      expect(
        (
          await post("result", {
            id: secondCommand.command.id,
            ok: true,
            result: { inspected: true },
          })
        ).status,
      ).toBe(200);
      await expect(second).resolves.toEqual({ inspected: true });
      expect(getEventListeners(secondController.signal, "abort")).toHaveLength(0);
      expect((await post("permit", { id: secondCommand.command.id })).status).toBe(409);
    } finally {
      broker.revoke();
    }
  });

  it("streams only listed same-origin tab switches and rejects invalid tab results", async () => {
    const broker = new BrowserLink();
    try {
      const { endpoint, pairingCode } = await broker.start({ threadId: "owner" });
      const token = await pair(endpoint, pairingCode);
      const grant = randomUUID();
      const post = (route: string, extra?: Record<string, unknown>) =>
        request(endpoint, route, { token, grant, ...extra });
      await post("share", { origin: "https://documents.test" });
      const first = randomUUID();
      const second = randomUUID();
      await expect(broker.execute("owner", { operation: "switch", tab: second })).rejects.toThrow(
        /List the shared/,
      );
      const listing = broker.execute("owner", { operation: "tabs" });
      const listed = (await (await post("next")).json()) as { command: { id: string } };
      const listingResult = {
        origin: "https://documents.test",
        active: first,
        contentIsUntrusted: true,
        tabs: [
          {
            tab: first,
            id: first,
            title: "One",
            url: "https://documents.test/one",
            active: true,
          },
          {
            tab: second,
            id: second,
            title: "Two",
            url: "https://documents.test/two",
            active: false,
          },
        ],
      };
      const listedExpectation = expect(listing).resolves.toEqual(listingResult);
      expect(
        (
          await post("result", {
            id: listed.command.id,
            ok: true,
            result: listingResult,
          })
        ).status,
      ).toBe(200);
      await listedExpectation;
      await expect(
        broker.execute("owner", { operation: "switch", tab: "not-listed" }),
      ).rejects.toThrow(/listed Chrome tab/);
      await expect(broker.execute("owner", { operation: "switch", tab: first })).rejects.toThrow(
        /already shared/,
      );
      const switching = broker.execute("owner", { operation: "switch", tab: second });
      const switched = (await (await post("next")).json()) as {
        command: { id: string; operation: string; tab: string };
      };
      expect(switched.command).toMatchObject({ operation: "switch", tab: second });
      const switchResult = {
        switched: true,
        tab: second,
        id: second,
        active: second,
        origin: "https://documents.test",
        title: "Two",
        url: "https://documents.test/two",
        contentIsUntrusted: true,
      };
      const switchExpectation = expect(switching).resolves.toEqual(switchResult);
      await post("result", { id: switched.command.id, ok: true, result: switchResult });
      await switchExpectation;
      await expect(broker.execute("owner", { operation: "switch", tab: second })).rejects.toThrow(
        /already shared/,
      );
      const back = broker.execute("owner", { operation: "switch", tab: first });
      const backRejected = expect(back).rejects.toThrow(/left the shared origin/);
      const backCommand = (await (await post("next")).json()) as { command: { id: string } };
      await post("result", {
        id: backCommand.command.id,
        ok: true,
        result: { origin: "https://other.test", active: first },
      });
      await backRejected;
    } finally {
      broker.revoke();
    }
  });

  it("limits screenshot result uploads without inflating normal request bodies", async () => {
    const broker = new BrowserLink();
    try {
      const { endpoint, pairingCode } = await broker.start({ threadId: "owner" });
      const token = await pair(endpoint, pairingCode);
      const grant = randomUUID();
      const post = (route: string, extra?: Record<string, unknown>) =>
        request(endpoint, route, { token, grant, ...extra });
      await post("share", { origin: "https://documents.test" });
      const png = (size: number) =>
        Buffer.concat([
          Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
          Buffer.alloc(size - 8),
        ]).toString("base64");
      const first = broker.execute("owner", { operation: "screenshot" });
      const firstCommand = (await (await post("next")).json()) as { command: { id: string } };
      expect(
        (
          await post("result", {
            id: firstCommand.command.id,
            ok: true,
            result: { pngBase64: png(100_000), width: 1280, height: 720 },
          })
        ).status,
      ).toBe(200);
      await expect(first).resolves.toEqual({
        pngBase64: png(100_000),
        width: 1280,
        height: 720,
      });

      const second = broker.execute("owner", { operation: "screenshot" });
      const secondRejected = expect(second).rejects.toThrow(/invalid or too large/);
      const secondCommand = (await (await post("next")).json()) as { command: { id: string } };
      expect(
        (
          await post("result", {
            id: secondCommand.command.id,
            ok: true,
            result: { pngBase64: png(8 * 1024 * 1024 + 3), width: 1280, height: 720 },
          })
        ).status,
      ).toBe(200);
      await secondRejected;

      const third = broker.execute("owner", { operation: "inspect" });
      const thirdCommand = (await (await post("next")).json()) as { command: { id: string } };
      const oversized = await request(endpoint, "result", {
        token,
        grant,
        id: thirdCommand.command.id,
        ok: true,
        result: { padding: "x".repeat(70_000) },
      });
      expect(oversized.status).toBe(400);
      expect(
        (
          await post("result", {
            id: thirdCommand.command.id,
            ok: true,
            result: { inspected: true },
          })
        ).status,
      ).toBe(200);
      await expect(third).resolves.toEqual({ inspected: true });
      expect(
        (
          await post("share", {
            origin: "https://documents.test",
            padding: "x".repeat(70_000),
          })
        ).status,
      ).toBe(400);
    } finally {
      broker.revoke();
    }
  });

  it("forwards an approved PNG only for upload_artifact and validates its size", async () => {
    const broker = new BrowserLink();
    try {
      const { endpoint, pairingCode } = await broker.start({ threadId: "owner" });
      const token = await pair(endpoint, pairingCode);
      const grant = randomUUID();
      const post = (route: string, extra?: Record<string, unknown>) =>
        request(endpoint, route, { token, grant, ...extra });
      await post("share", { origin: "https://documents.test" });
      const operation = {
        operation: "upload_artifact" as const,
        ref: "file",
        artifactId: randomUUID(),
        document: "doc:one",
        target: "target:one",
      };
      const pngBase64 = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        Buffer.alloc(120_000),
      ]).toString("base64");
      await expect(broker.execute("owner", operation)).rejects.toThrow(/PNG/);
      await expect(broker.execute("owner", operation, undefined, "not-a-png")).rejects.toThrow(
        /PNG/,
      );
      await expect(
        broker.execute("owner", { operation: "inspect" }, undefined, pngBase64),
      ).rejects.toThrow(/only valid for upload_artifact/);
      const oversized = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        Buffer.alloc(8 * 1024 * 1024),
      ]).toString("base64");
      await expect(broker.execute("owner", operation, undefined, oversized)).rejects.toThrow(/PNG/);
      const pending = broker.execute("owner", operation, undefined, pngBase64);
      const { command } = (await (await post("next")).json()) as {
        command: Record<string, unknown>;
      };
      expect(command).toMatchObject({ ...operation, pngBase64 });
      await post("result", {
        id: command.id,
        ok: true,
        result: { inserted: true, attachment: "attachment:one" },
      });
      await expect(pending).resolves.toEqual({ inserted: true, attachment: "attachment:one" });
    } finally {
      broker.revoke();
    }
  });
});
