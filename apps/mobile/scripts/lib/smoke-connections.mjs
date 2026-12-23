import assert from "node:assert/strict";
import { readThreadFamily } from "./smoke-fixtures.mjs";
import {
  assertPhoneLayout,
  mobileSidebar,
  signIn,
  threadsButton,
  visible,
} from "./smoke-surfaces.mjs";

function savedProfiles(launcher) {
  return launcher.evaluate(
    () => JSON.parse(localStorage.getItem("cox.mobile.connections.v1")).profiles,
  );
}

export async function addServer(launcher, server) {
  await launcher.getByRole("button", { name: "Add server" }).click();
  await launcher.getByLabel("Display name").fill(server.label);
  await launcher.getByLabel("Server origin").fill(server.origin);
  await launcher
    .getByRole("checkbox", {
      name: "Allow password-protected plain HTTP on trusted LAN/Tailscale",
    })
    .click();
  await launcher.getByRole("button", { name: "Verify and save" }).click();
  await visible(launcher.getByRole("listitem").filter({ hasText: server.label }));
  const profiles = await savedProfiles(launcher);
  assert.equal(
    profiles.find((profile) => profile.origin === server.origin).pinnedEnvironmentId,
    server.environmentId,
  );
}

export async function exerciseServerReorder(launcher) {
  const original = await savedProfiles(launcher);
  const [a, b] = original;
  const reversed = [b, a];
  const cards = launcher.locator(".server-card");
  const card = cards.filter({ hasText: a.label });
  const other = cards.filter({ hasText: b.label });
  const dragging = launcher
    .locator('.server-card[data-dragging="true"]')
    .filter({ hasText: a.label });
  const session = await launcher.context().newCDPSession(launcher);
  const touch = (type, point) =>
    session.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });

  async function assertOrder(expected) {
    assert.deepEqual(
      await cards.locator("h3").allTextContents(),
      expected.map((p) => p.label),
    );
    assert.deepEqual(await savedProfiles(launcher), expected);
    assert.equal(await launcher.locator('[data-connecting="true"]').count(), 0);
  }

  async function drag(before, after, rows = 1, endEvent = "touchEnd") {
    const start = await card.boundingBox();
    const main = await card.locator(".server-card-main").boundingBox();
    const x = main.x + main.width / 2;
    const y = main.y + main.height * 0.72;
    const distance = ((await other.boundingBox()).y - start.y) * rows;
    await touch("touchStart", { x, y });
    await dragging.waitFor({ state: "visible", timeout: 2_000 });
    for (const dy of [Math.sign(distance) * 6, distance / 4, distance * 0.75, distance]) {
      await touch("touchMove", { x, y: y + dy });
      const top = await card.evaluate(async (element) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return element.getBoundingClientRect().top;
      });
      assert.ok(await dragging.isVisible(), `Lost touch drag at ${dy}px`);
      assert.ok(Math.abs(top - start.y - dy) <= 7, `Card moved ${top - start.y}px for ${dy}px`);
      assert.deepEqual(await savedProfiles(launcher), before);
    }
    await touch(endEvent);
    await dragging.waitFor({ state: "hidden", timeout: 2_000 });
    await launcher.waitForFunction(
      () => !document.querySelector(".server-list").getAnimations({ subtree: true }).length,
      null,
      { timeout: 2_000 },
    );
    await assertOrder(after);
  }

  try {
    await drag(original, original, 1, "touchCancel");
    await drag(original, original, 0.4);
    await drag(original, reversed, 0.6);
    await drag(reversed, reversed, 0.4);
    await drag(reversed, original, 0.6);
    await drag(original, reversed);
    await launcher.reload();
    await visible(card);
    await assertOrder(reversed);
    await drag(reversed, original);
  } finally {
    await session.detach();
  }
}

export async function assertServerIsolation(workspaces, servers, shot) {
  const [workspaceA, workspaceB] = workspaces;
  const [serverA, serverB] = servers;
  await signIn(workspaceB, serverB);
  const cookiesA = new Set((await workspaceA.context.cookies()).map((cookie) => cookie.value));
  for (const cookie of await workspaceB.context.cookies()) assert.ok(!cookiesA.has(cookie.value));
  const storage = await workspaceB.page.evaluate(() => JSON.stringify(localStorage));
  assert.ok(!storage.includes(serverA.environmentId));
  assert.ok(!storage.includes(serverA.threadId));
  const projects = await workspaceB.page.evaluate(async () =>
    (await fetch("/api/projects")).json(),
  );
  assert.ok(JSON.stringify(projects).includes(serverB.projectId));
  assert.ok(!JSON.stringify(projects).includes(serverA.projectId));
  await threadsButton(workspaceB.page).click();
  await visible(workspaceB.page.getByText(serverB.title, { exact: true }).last());
  assert.equal(await workspaceB.page.getByText(serverA.title, { exact: true }).count(), 0);
  const ownFamily = await readThreadFamily(serverB, serverB.threadId);
  assert.deepEqual(
    ownFamily.threads.map((thread) => thread.title),
    [serverB.title],
  );
  const foreignFamily = await readThreadFamily(serverB, serverA.threadId);
  assert.deepEqual(foreignFamily.threads, []);
  await assertPhoneLayout(workspaceB.page);
  await shot(workspaceB.page, "server-b-workspace.png");
  await workspaceB.page.keyboard.press("Escape");
  await mobileSidebar(workspaceB.page).waitFor({ state: "hidden", timeout: 5_000 });
}
