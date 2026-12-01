import assert from "node:assert/strict";
import { test } from "node:test";
import { createComputerWorkflowFixture } from "./computer-workflow-fixture.mjs";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jc1sAAAAASUVORK5CYII=",
  "base64",
);

test("the synthetic guide commits a figure before simulating a lost reply", async () => {
  const server = createComputerWorkflowFixture();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    const request = (path, init) => fetch(origin + path, init);
    assert.equal((await request("/document")).status, 401);
    const signIn = await request("/fixture-sign-in", { redirect: "manual" });
    assert.equal(signIn.status, 303);
    const cookie = signIn.headers.get("set-cookie")?.split(";", 1)[0];
    assert.equal(cookie, "cox_fixture=ready");
    const headers = { Cookie: cookie, "Content-Type": "image/png" };
    const insert = (marker, lose) =>
      request(`/api/figures?marker=${marker}&lose=${Number(lose)}`, {
        method: "POST",
        headers,
        body: png,
      });
    const figures = async () =>
      (await (await request("/api/figures", { headers })).json()).map(({ marker }) => marker);
    const lost = await insert("gateway-figure", true);
    assert.equal(lost.status, 201);
    await assert.rejects(() => lost.json());
    assert.deepEqual(await figures(), ["gateway-figure"]);
    assert.equal((await insert("binding-figure", false)).status, 201);
    assert.deepEqual(await figures(), ["gateway-figure", "binding-figure"]);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
