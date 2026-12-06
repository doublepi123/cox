import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { buildPages, publicFiles } from "./build-pages.mjs";

const require = createRequire(new URL("../apps/server/package.json", import.meta.url));
const { chromium } = require("playwright-core");
const contentTypes = {
  html: "text/html",
  css: "text/css",
  js: "text/javascript",
  svg: "image/svg+xml",
  png: "image/png",
  txt: "text/plain",
  xml: "application/xml",
};

test("website works under a project subpath on desktop and phones without contacting an agent", async () => {
  const destination = await mkdtemp(join(tmpdir(), "cox-pages-browser-"));
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, "http://localhost").pathname;
      const relative = path.slice("/cox/".length);
      const file = path.endsWith("/") ? relative + "index.html" : relative;
      if (!path.startsWith("/cox/") || !publicFiles.includes(file)) {
        response.writeHead(404).end();
        return;
      }
      response.setHeader("Content-Type", contentTypes[file.split(".").at(-1)]);
      response.end(await readFile(join(destination, file)));
    } catch {
      response.writeHead(404).end();
    }
  });
  let browser;
  try {
    await buildPages(destination);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 1440, height: 1000 },
      reducedMotion: "reduce",
    });
    await context.route("**/*", (route) =>
      route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
    );
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value) => {
            window.copiedCommand = value;
          },
        },
      });
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    await page.goto(`${origin}/cox/`);
    assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    const guide = page.locator("[data-i18n-href]");
    assert.match(await guide.getAttribute("href"), /\/README\.zh-CN\.md#/);
    assert.equal(
      await page.locator("#desktop .desktop-downloads a").getAttribute("href"),
      "https://github.com/doublepi123/cox/releases/tag/cox-desktop-latest",
    );
    assert.equal(await page.locator("#desktop .mobile-link").getAttribute("href"), "cocode/");
    assert.equal(
      await page.locator("#mobile .mobile-downloads a.button-primary").getAttribute("href"),
      "https://github.com/doublepi123/cox/releases?q=%22Cox+Mobile%22",
    );
    assert.equal(
      await page.locator("#mobile .mobile-downloads a.button-secondary").getAttribute("href"),
      "cocode/",
    );
    assert.equal(
      await page.locator("[data-mobile-demo]").getAttribute("data-mobile-demo"),
      "launcher",
    );
    await page.locator("[data-mobile-tab='touch']").click();
    assert.equal(
      await page.locator("[data-mobile-demo]").getAttribute("data-mobile-demo"),
      "touch",
    );
    assert.equal(await page.locator("[data-mobile-view='touch']").isVisible(), true);
    assert.equal(await page.locator("[data-mobile-view='launcher']").isVisible(), false);
    await page.locator("[data-mobile-tab='touch']").press("ArrowRight");
    assert.equal(
      await page.locator("[data-mobile-demo]").getAttribute("data-mobile-demo"),
      "notify",
    );
    assert.equal(await page.locator("[data-mobile-view='notify']").isVisible(), true);
    await page.locator("[data-mobile-tab='notify']").press("Home");
    assert.equal(
      await page.locator("[data-mobile-demo]").getAttribute("data-mobile-demo"),
      "launcher",
    );
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    assert.equal(
      await page.getByRole("button", { name: "Claude", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(await page.locator("[data-demo]").getAttribute("data-agent"), "claude");
    assert.match(await page.locator("[data-agent-message]").textContent(), /拆分开/);
    const claudeDag = await page.locator("[data-dag]").textContent();
    await page.getByRole("button", { name: "OMO", exact: true }).click();
    assert.equal(
      await page.getByRole("button", { name: "OMO", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(await page.locator("[data-demo]").getAttribute("data-agent"), "omo");
    assert.notEqual(await page.locator("[data-dag]").textContent(), claudeDag);
    assert.equal(await page.locator("[data-dag]").getAttribute("data-dag-agent"), "omo");
    assert.equal(
      await page.locator("[data-dag-label]").textContent(),
      "OMO 任务图 · mass ulw · 第 2 波",
    );
    assert.equal(await page.locator("[data-dag-progress]").textContent(), "2/5");
    assert.equal(
      await page.locator("[data-agent-terminal]").getAttribute("data-agent-terminal"),
      "omo",
    );
    assert.match(await page.locator("[data-agent-terminal]").textContent(), /omo workflow status/);
    await page.getByRole("button", { name: "OMO", exact: true }).press("End");
    assert.equal(await page.locator("[data-demo]").getAttribute("data-agent"), "cursor");
    assert.equal(await page.evaluate(() => document.activeElement.dataset.provider), "cursor");
    assert.match(await page.locator("[data-agent-terminal]").textContent(), /pnpm lint/);
    await page.getByRole("button", { name: "Cursor", exact: true }).press("Home");
    assert.equal(await page.locator("[data-demo]").getAttribute("data-agent"), "omo");
    assert.deepEqual(await page.locator("[data-dag-node] code").allTextContents(), [
      "plan.contracts",
      "impl.i18n",
      "impl.settings",
      "impl.tests",
      "verify",
    ]);
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    assert.equal(await page.locator("[data-demo]").getAttribute("data-agent"), "claude");
    await page.getByRole("tab", { name: /不必等待/ }).click();
    assert.equal(await page.locator("[data-workflow-view='queue']").isVisible(), true);
    assert.equal(await page.locator("[data-workflow-view='providers']").isVisible(), false);
    await page.getByRole("tab", { name: /不必等待/ }).press("ArrowDown");
    assert.equal(
      await page.getByRole("tab", { name: /每处变更/ }).getAttribute("aria-selected"),
      "true",
    );
    assert.equal(await page.locator("[data-workflow-view='review']").isVisible(), true);
    await page.getByRole("tab", { name: /不必等待/ }).press("End");
    assert.equal(
      await page.locator("[data-workflow='terminal']").getAttribute("aria-selected"),
      "true",
    );
    assert.equal(await page.locator("[data-workflow-view='terminal']").isVisible(), true);
    await page.getByRole("tab", { name: /终端与 Git/ }).press("Home");
    assert.equal(
      await page.locator("[data-workflow='providers']").getAttribute("aria-selected"),
      "true",
    );
    assert.equal(await page.locator("[data-workflow-view='providers']").isVisible(), true);
    await page.getByRole("tab", { name: /终端与 Git/ }).click();
    assert.equal(await page.locator("[data-workflow-view='terminal']").isVisible(), true);
    await page.getByRole("tab", { name: /你的智能体/ }).click();
    await page.locator("[data-copy]").first().click();
    assert.equal(await page.evaluate(() => window.copiedCommand), "npx @doublepi123/cox@latest");
    assert.match(await page.getByRole("status").textContent(), /已复制/);
    assert.match(await page.locator("[data-copy]").first().getAttribute("class"), /is-copied/);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async () => {
            throw new Error("denied");
          },
        },
      });
    });
    await page.locator("[data-copy]").first().click();
    assert.match(await page.getByRole("status").textContent(), /手动复制/);
    assert.equal(await page.locator("#capabilities").isVisible(), true);
    assert.equal(
      await page.locator("#capabilities .card-omo .card-tag").textContent(),
      "OMO Native",
    );
    assert.match(
      (await page.locator("#capabilities .card-omo .card-title-lg").textContent()).replaceAll(
        "\u200b",
        "",
      ),
      /依赖图驱动的多智能体工作流/,
    );
    assert.equal(
      await page.locator("#capabilities .card-gateway .card-tag").textContent(),
      "CLIProxyAPI",
    );
    const gatewayHeading = page.locator("#capabilities .card-gateway h3");
    assert.equal(await gatewayHeading.textContent(), "跨模型连接选择模型");
    const themeToggle = page.locator("[data-theme-toggle]");
    await themeToggle.click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    assert.equal(await page.evaluate(() => localStorage.getItem("cox.site.theme")), "light");
    await page.reload();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    assert.equal(await page.evaluate(() => localStorage.getItem("cox.site.theme")), "light");
    await themeToggle.click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    assert.equal(await page.evaluate(() => localStorage.getItem("cox.site.theme")), "dark");
    await themeToggle.click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), null);
    assert.equal(await page.evaluate(() => localStorage.getItem("cox.site.theme")), null);
    await page.getByRole("button", { name: "Claude", exact: true }).click();
    assert.equal(await page.locator("[data-demo]").getAttribute("data-agent"), "claude");
    await page.getByRole("button", { name: "Switch to English" }).click();
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
    assert.match(await page.locator("h1").textContent(), /Your agents/);
    assert.equal(await gatewayHeading.textContent(), "Choose models across connections");
    assert.match(await page.locator("[data-agent-message]").textContent(), /separate interface/);
    assert.equal(
      await guide.getAttribute("href"),
      "https://github.com/doublepi123/cox#quick-start-npm",
    );
    await page.reload();
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
    for (const language of ["en", "zh"]) {
      if (
        (await page.locator("html").getAttribute("lang")) !== (language === "zh" ? "zh-CN" : "en")
      ) {
        await page.locator("[data-language-toggle]").click();
      }
      for (const width of [320, 390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const overflow = await page.evaluate(() => ({
          width: innerWidth,
          scroll: document.documentElement.scrollWidth,
          elements: [...document.querySelectorAll("body *")]
            .filter((element) => element.getBoundingClientRect().right > innerWidth + 1)
            .map((element) => element.className),
        }));
        assert.ok(
          overflow.scroll <= width,
          `${language} horizontal overflow: ${JSON.stringify(overflow)}`,
        );
        const tinyText = await page.evaluate(() =>
          [...document.querySelectorAll("body *")]
            .filter(
              (element) =>
                element.checkVisibility() &&
                [...element.childNodes].some(
                  (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
                ) &&
                Number.parseFloat(getComputedStyle(element).fontSize) < 12,
            )
            .map((element) => `${element.tagName} ${element.textContent.trim().slice(0, 30)}`),
        );
        assert.deepEqual(tinyText, [], `${language} text below 12px at ${width}px`);
      }
      if (process.env.COX_PAGES_SCREENSHOTS) {
        await mkdir(process.env.COX_PAGES_SCREENSHOTS, { recursive: true });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.screenshot({
          path: join(process.env.COX_PAGES_SCREENSHOTS, `desktop-${language}.png`),
          fullPage: true,
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({
          path: join(process.env.COX_PAGES_SCREENSHOTS, `mobile-${language}.png`),
          fullPage: true,
        });
      }
    }
    for (const language of ["en", "zh"]) {
      if (
        (await page.locator("html").getAttribute("lang")) !== (language === "zh" ? "zh-CN" : "en")
      ) {
        await page.locator("[data-language-toggle]").click();
      }
      let themeMode = await page.locator("[data-theme-toggle]").getAttribute("data-theme-mode");
      for (let attempt = 0; attempt < 3 && themeMode !== "light"; attempt += 1) {
        await page.locator("[data-theme-toggle]").click();
        themeMode = await page.locator("[data-theme-toggle]").getAttribute("data-theme-mode");
      }
      assert.equal(themeMode, "light");
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const overflow = await page.evaluate(() => ({
          width: innerWidth,
          scroll: document.documentElement.scrollWidth,
        }));
        assert.ok(
          overflow.scroll <= width,
          `${language} light horizontal overflow: ${JSON.stringify(overflow)}`,
        );
        const tinyText = await page.evaluate(() =>
          [...document.querySelectorAll("body *")]
            .filter(
              (element) =>
                element.checkVisibility() &&
                [...element.childNodes].some(
                  (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
                ) &&
                Number.parseFloat(getComputedStyle(element).fontSize) < 12,
            )
            .map((element) => `${element.tagName} ${element.textContent.trim().slice(0, 30)}`),
        );
        assert.deepEqual(tinyText, [], `${language} light text below 12px at ${width}px`);
      }
    }
    let resetMode = await page.locator("[data-theme-toggle]").getAttribute("data-theme-mode");
    for (let attempt = 0; attempt < 3 && resetMode !== "system"; attempt += 1) {
      await page.locator("[data-theme-toggle]").click();
      resetMode = await page.locator("[data-theme-toggle]").getAttribute("data-theme-mode");
    }
    assert.equal(resetMode, "system");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("link", { name: "快速开始", exact: true }).click();
    assert.match(page.url(), /#start$/);
    await page.locator("#desktop .mobile-link").click();
    assert.equal(page.url(), `${origin}/cox/cocode/`);
    assert.match(await page.locator("h1").textContent(), /装进口袋/);
    assert.equal(
      await page
        .locator(".brand img")
        .first()
        .evaluate((image) => image.naturalWidth > 0),
      true,
    );
    assert.equal(
      await page.locator('.hero a:has([data-i18n="hero.download"])').getAttribute("href"),
      "https://github.com/doublepi123/co_code/releases",
    );
    assert.equal(
      await page.locator('.hero a:has([data-i18n="hero.ios"])').getAttribute("href"),
      "https://github.com/doublepi123/co_code/releases?q=%22CoCode+iOS%22",
    );
    const cocodeTheme = page.locator("[data-theme-toggle]");
    await cocodeTheme.click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    assert.equal(await page.evaluate(() => localStorage.getItem("cocode.site.theme")), "light");
    await page.reload();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    assert.equal(await page.evaluate(() => localStorage.getItem("cocode.site.theme")), "light");
    await cocodeTheme.click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    assert.equal(await page.evaluate(() => localStorage.getItem("cocode.site.theme")), "dark");
    await cocodeTheme.click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), null);
    assert.equal(await page.evaluate(() => localStorage.getItem("cocode.site.theme")), null);
    for (const language of ["en", "zh"]) {
      await page.locator("[data-language-toggle]").click();
      assert.equal(
        await page.locator("html").getAttribute("lang"),
        language === "zh" ? "zh-CN" : "en",
      );
      for (const width of [320, 390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          `CoCode overflow: ${language} ${width}`,
        );
        assert.deepEqual(
          await page
            .locator("[data-i18n]")
            .evaluateAll((elements) =>
              elements
                .filter((element) => !element.textContent.trim())
                .map((element) => element.dataset.i18n),
            ),
          [],
        );
      }
    }
    await page.reload();
    assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    await page.locator('.hero a:has([data-i18n="hero.cox"])').click();
    assert.equal(page.url(), `${origin}/cox/#desktop`);
    assert.deepEqual(errors, []);
    await context.close();
    const staleContent = await browser.newContext({ locale: "en-US" });
    await staleContent.route("**/content.js*", async (route) => {
      const content = await readFile(join(destination, "content.js"), "utf8");
      await route.fulfill({
        contentType: "text/javascript",
        body: `${content}\nfor (const copy of Object.values(messages)) {\n  for (const key of Object.keys(copy)) {\n    if (key.startsWith("desktop.") || key === "nav.desktop") delete copy[key];\n  }\n}`,
      });
    });
    const stalePage = await staleContent.newPage();
    await stalePage.goto(`${origin}/cox/`);
    assert.match(await stalePage.locator("h1").textContent(), /Your agents/);
    assert.match(await stalePage.locator("#desktop-title").textContent(), /不开终端/);
    assert.match(
      await stalePage.locator('[data-i18n="desktop.download"]').textContent(),
      /下载桌面版/,
    );
    await stalePage.locator("[data-language-toggle]").click();
    assert.match(await stalePage.locator("#desktop-title").textContent(), /不开终端/);
    await staleContent.close();
    const noScript = await browser.newContext({ javaScriptEnabled: false });
    const staticPage = await noScript.newPage();
    await staticPage.goto(`${origin}/cox/`);
    assert.match(await staticPage.locator("h1").textContent(), /你的智能体/);
    assert.equal(
      await staticPage
        .getByRole("link", { name: "下载桌面版", exact: true })
        .first()
        .getAttribute("href"),
      "#desktop",
    );
    await staticPage.goto(`${origin}/cox/cox/index.html`);
    await staticPage.waitForURL(`${origin}/cox/`);
    assert.match(await staticPage.locator("h1").textContent(), /你的智能体/);
    await staticPage.goto(`${origin}/cox/cocode/`);
    assert.match(await staticPage.locator("h1").textContent(), /装进口袋/);
    await noScript.close();
    const reduced = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    await reduced.route("**/*", (route) =>
      route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort(),
    );
    const reducedPage = await reduced.newPage();
    const reducedErrors = [];
    reducedPage.on("pageerror", (error) => reducedErrors.push(error.message));
    reducedPage.on("response", (response) => {
      if (response.status() >= 400) reducedErrors.push(`${response.status()} ${response.url()}`);
    });
    await reducedPage.goto(`${origin}/cox/`);
    assert.equal(
      await reducedPage.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches),
      true,
    );
    const lattice = reducedPage.locator("canvas.hero-lattice[data-lattice]");
    assert.equal(await lattice.count(), 1);
    assert.equal(await lattice.isVisible(), true);
    const latticeSize = await lattice.evaluate((canvas) => ({
      width: canvas.width,
      height: canvas.height,
    }));
    assert.ok(latticeSize.width > 0 && latticeSize.height > 0, JSON.stringify(latticeSize));
    assert.deepEqual(reducedErrors, []);
    await reduced.close();
  } finally {
    await browser?.close();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await rm(destination, { recursive: true, force: true });
  }
});
