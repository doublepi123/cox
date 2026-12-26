import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildPages, publicFiles } from "./build-pages.mjs";
import { messages, resolveLanguage } from "../site/content.js";
import { detectPlatform, downloadUrls } from "../site/downloads.js";

test("builds only the explicit public website files and removes stale artifacts", async () => {
  const destination = await mkdtemp(join(tmpdir(), "cox-pages-"));
  try {
    await writeFile(join(destination, "stale.txt"), "not public");
    await buildPages(destination);
    assert.deepEqual(
      (await readdir(destination, { recursive: true })).sort(),
      [".nojekyll", "assets", "cox", "cox/privacy", "cocode", ...publicFiles].sort(),
    );
    assert.equal(await readFile(join(destination, ".nojekyll"), "utf8"), "");
    for (const file of publicFiles) {
      if (file === "index.html" || file === "cocode/index.html" || file === "main.js") continue;
      assert.deepEqual(
        await readFile(join(destination, file)),
        await readFile(new URL(`../site/${file}`, import.meta.url)),
      );
    }
    const versionedPath = async (file, directory = "") => {
      const content = await readFile(join(destination, directory, file));
      return `${file}?v=${createHash("sha256").update(content).digest("hex").slice(0, 16)}`;
    };
    const main = await readFile(new URL("../site/main.js", import.meta.url), "utf8");
    assert.equal(
      await readFile(join(destination, "main.js"), "utf8"),
      main
        .replace('"./content.js"', `"./${await versionedPath("content.js")}"`)
        .replace('"./downloads.js"', `"./${await versionedPath("downloads.js")}"`),
    );
    for (const directory of ["", "cocode"]) {
      let html = await readFile(join("site", directory, "index.html"), "utf8");
      for (const file of ["styles.css", "main.js"]) {
        html = html.replace(`"${file}"`, `"${await versionedPath(file, directory)}"`);
      }
      assert.equal(await readFile(join(destination, directory, "index.html"), "utf8"), html);
    }
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test("has complete bilingual content for every interface label", async () => {
  assert.deepEqual(Object.keys(messages.en).sort(), Object.keys(messages.zh).sort());
  const html = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
  for (const [, key] of html.matchAll(/data-i18n(?:-aria|-href)?="([^"]+)"/g)) {
    for (const language of ["zh", "en"]) {
      assert.ok(messages[language][key]?.trim(), `${language}: ${key}`);
    }
  }
  for (const [, key, text] of html.matchAll(/data-i18n="([^"]+)"[^>]*>([^<]*)</g)) {
    assert.equal(text.trim().replace(/\s+/g, " "), messages.zh[key], `Chinese fallback: ${key}`);
  }
  for (const [tag, key] of html.matchAll(/<a\b[^>]*\bdata-i18n-href="([^"]+)"[^>]*>/g)) {
    assert.equal(tag.match(/\shref="([^"]+)"/)?.[1], messages.zh[key], `Chinese link: ${key}`);
  }
  for (const copy of Object.values(messages)) {
    assert.ok(
      Object.values(copy).every((value) => typeof value === "string" && value.trim().length > 0),
    );
  }
});

test("links downloads to desktop and mobile releases for the right platform", async () => {
  const html = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
  assert.match(
    html,
    /class="desktop-downloads">\s*<a[^>]+href="https:\/\/github\.com\/doublepi123\/cox\/releases\/tag\/cox-desktop-latest"/,
  );
  assert.match(
    html,
    /class="mobile-downloads">\s*<a[^>]+href="https:\/\/github\.com\/doublepi123\/cox\/releases\?q=%22Cox\+Mobile%22"/,
  );
  assert.ok(html.includes("dev.doublepi.cox.mobile"));
  assert.ok(html.includes("io.cocode.app"));
  assert.ok(html.includes("Oh My Pi"));
});

test("works at a project Pages subpath without root-relative assets or a hosted backend", async () => {
  const html = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
  assert.equal(/(?:href|src)="\/(?!\/)/.test(html), false);
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1);
  assert.ok(html.includes("https://github.com/pingdotgg/t3code"));
  assert.ok(html.includes("npx @doublepi123/cox@latest"));
  const main = await readFile(new URL("../site/main.js", import.meta.url), "utf8");
  assert.equal(/\b(?:fetch|WebSocket|EventSource)\s*\(/.test(main), false);
  for (const [, href] of html.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(html.includes(`id="${href}"`), `Missing anchor: ${href}`);
  }
});

test("draws icons with inline SVG instead of symbol glyphs that depend on font fallback", async () => {
  for (const file of ["index.html", "content.js"]) {
    const source = await readFile(new URL(`../site/${file}`, import.meta.url), "utf8");
    assert.deepEqual(source.match(/[\u2190-\u2bff\u{1f300}-\u{1faff}]/gu) ?? [], [], file);
  }
});

test("draws CoCode icons with inline SVG instead of symbol glyphs", async () => {
  for (const file of ["cocode/index.html", "cocode/main.js"]) {
    const source = await readFile(new URL(`../site/${file}`, import.meta.url), "utf8");
    assert.deepEqual(source.match(/[\u2190-\u2bff\u{1f300}-\u{1faff}]/gu) ?? [], [], file);
  }
});

test("detects operating system and CPU architecture for direct downloads", () => {
  assert.deepEqual(
    detectPlatform({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32" }),
    { os: "windows", target: "win-x64", archKnown: true },
  );
  assert.deepEqual(
    detectPlatform({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      uadPlatform: "macOS",
      uadArchitecture: "arm",
    }),
    { os: "macos", target: "mac-arm64", archKnown: true },
  );
  assert.deepEqual(
    detectPlatform({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      uadPlatform: "macOS",
      uadArchitecture: "x86",
    }),
    { os: "macos", target: "mac-x64", archKnown: true },
  );
  assert.deepEqual(
    detectPlatform({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15",
      platform: "MacIntel",
    }),
    { os: "macos", target: "mac-arm64", archKnown: false },
  );
  assert.deepEqual(
    detectPlatform({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      platform: "MacIntel",
      maxTouchPoints: 5,
    }),
    { os: "ios", target: "ios", archKnown: true },
  );
  assert.deepEqual(
    detectPlatform({
      userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
      platform: "Linux armv8l",
    }),
    { os: "android", target: "android", archKnown: true },
  );
  assert.deepEqual(
    detectPlatform({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)", platform: "Linux x86_64" }),
    { os: "linux", target: "linux", archKnown: true },
  );
  assert.ok(downloadUrls.desktop.bundled["mac-arm64"].endsWith("/Cox-Desktop-mac-arm64.dmg"));
  assert.ok(
    downloadUrls.desktop["client-only"]["win-x64"].endsWith("/Cox-Desktop-client-only-win-x64.exe"),
  );
  assert.ok(downloadUrls.cocode.android.endsWith("/releases/latest/download/CoCode.apk"));
  assert.ok(downloadUrls.cocode.ios.endsWith("/cocode-ios-latest/CoCode-unsigned.ipa"));
});

test("detects a supported language and respects a saved preference", () => {
  assert.equal(resolveLanguage("en", ["zh-CN"]), "en");
  assert.equal(resolveLanguage("zh", ["en-US"]), "zh");
  assert.equal(resolveLanguage(null, ["zh-TW"]), "zh");
  assert.equal(resolveLanguage("invalid", ["fr-FR", "en-GB", "zh-CN"]), "en");
  assert.equal(resolveLanguage(null, ["fr-FR"]), "en");
  assert.equal(resolveLanguage(null), "en");
});

test("links the full guide to an existing README section in each language", async () => {
  const slug = (heading) =>
    heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replaceAll(" ", "-");
  for (const language of ["zh", "en"]) {
    const url = new URL(messages[language]["start.docsHref"]);
    const file = url.pathname.split("/blob/main/")[1] ?? "README.md";
    const readme = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    const anchors = [...readme.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => slug(heading));
    assert.ok(anchors.includes(decodeURIComponent(url.hash.slice(1))), `${language}: ${url}`);
  }
});

test("uses the account homepage and preserves the previously shared project address", async () => {
  const html = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('rel="canonical" href="https://doublepi.dev/"'));
  assert.ok(html.includes('property="og:image" content="https://doublepi.dev/assets/social.png"'));
  assert.ok(html.includes('name="twitter:image" content="https://doublepi.dev/assets/social.png"'));
  const robots = await readFile(new URL("../site/robots.txt", import.meta.url), "utf8");
  assert.ok(robots.includes("Sitemap: https://doublepi.dev/sitemap.xml"));
  const sitemap = await readFile(new URL("../site/sitemap.xml", import.meta.url), "utf8");
  assert.ok(sitemap.includes("<loc>https://doublepi.dev/</loc>"));
  assert.ok(sitemap.includes("<loc>https://doublepi.dev/cocode/</loc>"));
  const redirect = await readFile(new URL("../site/cox/index.html", import.meta.url), "utf8");
  assert.ok(redirect.includes('http-equiv="refresh" content="0;url=../"'));
  assert.ok(redirect.includes('href="../"'));
});

test("ships CoCode under the same domain with relative assets and preserved attribution", async () => {
  const html = await readFile(new URL("../site/cocode/index.html", import.meta.url), "utf8");
  const homepage = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
  assert.ok(homepage.includes('class="mobile-link" href="cocode/"'));
  assert.ok(html.includes('rel="canonical" href="https://doublepi.dev/cocode/"'));
  assert.ok(html.includes('property="og:url" content="https://doublepi.dev/cocode/"'));
  assert.ok(html.includes('property="og:image" content="https://doublepi.dev/cocode/social.png"'));
  assert.ok(html.includes('name="twitter:image" content="https://doublepi.dev/cocode/social.png"'));
  assert.equal(html.includes("凭据共享"), false);
  assert.ok(html.includes('href="../#desktop"'));
  assert.ok(html.includes('href="../#mobile"'));
  assert.ok(html.includes('href="https://github.com/doublepi123/co_code/releases"'));
  assert.equal(/(?:href|src)="\/(?!\/)/.test(html), false);
  assert.equal(html.includes("cocode.doublepi.dev"), false);
  for (const [, asset] of html.matchAll(/(?:src|href)="([^"#:]+\.(?:png|css|js))"/g)) {
    assert.ok(publicFiles.includes(`cocode/${asset}`), `Unpublished CoCode asset: ${asset}`);
  }
  const license = await readFile(new URL("../site/cocode/LICENSE", import.meta.url), "utf8");
  const notice = await readFile(new URL("../site/cocode/NOTICE", import.meta.url), "utf8");
  assert.match(license, /MIT License/);
  assert.match(notice, /AndChamber/);
  assert.match(notice, /AndCode/);
  const redirect = await readFile(
    new URL("../site/redirects/cocode.html", import.meta.url),
    "utf8",
  );
  assert.ok(redirect.includes('content="0;url=https://doublepi.dev/cocode/"'));
  assert.ok(redirect.includes('href="https://doublepi.dev/cocode/"'));
});

test("publishes the bilingual Cox Mobile privacy policy and navigation", async () => {
  const page = await readFile(new URL("../site/cox/privacy/index.html", import.meta.url), "utf8");
  const home = await readFile(new URL("../site/index.html", import.meta.url), "utf8");
  const sitemap = await readFile(new URL("../site/sitemap.xml", import.meta.url), "utf8");
  assert.ok(publicFiles.includes("cox/privacy/index.html"));
  assert.ok(home.includes('href="cox/privacy/"'));
  assert.ok(sitemap.includes("https://doublepi.dev/cox/privacy/"));
  assert.ok(page.includes('rel="canonical" href="https://doublepi.dev/cox/privacy/"'));
  assert.ok(page.includes('id="en" lang="en"'));
  assert.ok(page.includes('id="zh" lang="zh-CN"'));
  assert.ok(page.includes("Effective date: December 27, 2026"));
  assert.ok(page.includes("生效日期：2026 年 12 月 27 日。"));
  assert.ok(page.includes("Keychain"));
  assert.ok(page.includes("https://github.com/doublepi123/cox/issues"));
  assert.equal(/<script|<iframe|<form/i.test(page), false);
});
