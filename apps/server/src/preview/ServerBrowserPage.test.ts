import { runInNewContext } from "node:vm";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
} from "playwright-core";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import * as ServerBrowserPage from "./ServerBrowserPage.ts";

describe("server browser element refs", () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let cdp: CDPSession;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    context = await browser.newContext();
    page = await context.newPage();
    cdp = await context.newCDPSession(page);
  });
  afterEach(async () => {
    await context.close();
  });

  const takeSnapshot = () =>
    ServerBrowserPage.snapshot({
      page,
      cdp,
      renderScale: 1,
      consoleEntries: [],
      networkEntries: [],
      actionTimeline: [],
    });
  const locators = (tree: unknown) => {
    expect(typeof tree).toBe("string");
    return Array.from(
      String(tree).matchAll(/\[ref=([^\]]+)\]/g),
      (match) => `aria-ref=${match[1]}`,
    );
  };
  const buttonLocator = (tree: unknown, name: string) => {
    const line = String(tree)
      .split("\n")
      .find((line) => line.includes(`button "${name}"`));
    const locator = locators(line)[0];
    expect(locator).toBeDefined();
    return locator!;
  };
  const repeatedRows = `<ul>${Array.from({ length: 5 }, (_, i) => `<li>row ${i + 1}<button data-testid="delete-row" onclick="this.parentElement.remove()">delete</button></li>`).join("")}</ul>`;

  it("does not report an empty interactiveElements list beside a tree full of controls", async () => {
    await page.setContent(
      `<a href="#signin">Sign in</a><button>Open menu</button><button>Dismiss local database notice</button>`,
    );
    const result = await takeSnapshot();
    expect(buttonLocator(result.accessibilityTree, "Open menu")).toBeDefined();
    expect(String(result.accessibilityTree)).toContain('link "Sign in"');
    expect(result).not.toHaveProperty("interactiveElements");
  });

  it("clicks the fifth repeated delete control without touching row one", async () => {
    await page.setContent(repeatedRows);
    const result = await takeSnapshot();
    const buttons = String(result.accessibilityTree)
      .split("\n")
      .filter((line) => line.includes('button "delete"'));
    expect(buttons).toHaveLength(5);
    await ServerBrowserPage.click(page, { locator: locators(buttons[4])[0]!, timeoutMs: 1_000 });
    expect(await page.locator("li").allTextContents()).toEqual([
      "row 1delete",
      "row 2delete",
      "row 3delete",
      "row 4delete",
    ]);
  });

  it("returns from a click once it opens a dialog", async () => {
    await page.setContent(
      `<button onclick="document.body.dataset.answer = String(confirm('sure?'))">Confirm</button>`,
    );
    const dialog = new Promise<import("playwright-core").Dialog>((resolve) =>
      page.once("dialog", resolve),
    );
    await ServerBrowserPage.click(page, {
      locator: buttonLocator((await takeSnapshot()).accessibilityTree, "Confirm"),
      timeoutMs: 1_000,
    });
    await (await dialog).accept();
    await expect.poll(() => page.locator("body").getAttribute("data-answer")).toBe("true");
  });

  it("rejects ambiguous CSS controls without clicking any row", async () => {
    await page.setContent(repeatedRows);
    await expect(
      ServerBrowserPage.click(page, {
        selector: 'button[data-testid="delete-row"]',
        timeoutMs: 1_000,
      }),
    ).rejects.toThrow(/strict mode violation/);
    expect(await page.locator("li").count()).toBe(5);
  });

  it("tells a click target that matches nothing from one that never becomes clickable", async () => {
    await page.setContent(`<button hidden>hidden</button>`);
    const failure = (selector: string) =>
      ServerBrowserPage.click(page, { selector, timeoutMs: 500 }).then(
        () => expect.unreachable(),
        ServerBrowserPage.toOperationError,
      );

    const absent = await failure(".definitely-no-such-t3-target");
    expect(absent.tag).toBe("PreviewAutomationTimeoutError");
    expect(absent.message).toContain(
      "Click dispatch is unknown. Check the page before retrying. No elements matched after the timeout. Take a fresh snapshot and use its locator.",
    );
    expect(absent.message).not.toContain(".definitely-no-such-t3-target");
    expect(absent.cause).toMatchObject({ name: "TimeoutError" });
    const longEmoji = await failure(`text=x${"🎉".repeat(150)}`);
    expect(longEmoji.message.isWellFormed()).toBe(true);
    const hidden = await failure("button");
    expect(hidden.tag).toBe("PreviewAutomationTimeoutError");
    expect(hidden.message).toContain(
      "Click dispatch is unknown. Check the page before retrying. After the timeout, 1 element matched.",
    );
  });

  it("does not retarget a removed ref to a replacement node", async () => {
    await page.setContent("<button onclick=\"this.textContent='clicked'\">original</button>");
    const locator = buttonLocator((await takeSnapshot()).accessibilityTree, "original");
    await page.setContent("<button onclick=\"this.textContent='clicked'\">replacement</button>");
    await expect(ServerBrowserPage.click(page, { locator, timeoutMs: 100 })).rejects.toThrow();
    expect(await page.locator("button").textContent()).toBe("replacement");
  });

  it("targets iframe input refs and preserves the parent form", async () => {
    await page.setContent(
      '<input aria-label="parent"><iframe srcdoc="<input aria-label=child>"></iframe>',
    );
    await page.frameLocator("iframe").getByRole("textbox").waitFor();
    const result = await takeSnapshot();
    const line = String(result.accessibilityTree)
      .split("\n")
      .find((line) => line.includes('textbox "child"'));
    const locator = locators(line)[0]!;
    await ServerBrowserPage.type(page, { locator, text: "inside iframe", clear: true });
    expect(await page.frameLocator("iframe").getByRole("textbox").inputValue()).toBe(
      "inside iframe",
    );
    expect(await page.getByRole("textbox", { name: "parent" }).inputValue()).toBe("");
  });

  it("keeps typing on the selected tab when a second tab is present", async () => {
    await page.setContent('<input id="original">');
    const other = await context.newPage();
    await other.setContent('<input id="other" autofocus>');
    await ServerBrowserPage.type(page, { locator: "#original", text: "original tab" });
    expect(await page.locator("#original").inputValue()).toBe("original tab");
    expect(await other.locator("#other").inputValue()).toBe("");
  });

  it("guards redirected input in frames and clears only the targeted editable paragraph", async () => {
    await page.setContent(
      '<input aria-label="parent"><iframe srcdoc="<input aria-label=child>"></iframe>',
    );
    await page
      .frameLocator("iframe")
      .locator("input")
      .evaluate((field) =>
        field.setAttribute("oninput", "parent.document.querySelector('input').focus()"),
      );
    const tree = String((await takeSnapshot()).accessibilityTree);
    const childLine = tree.split("\n").find((line) => line.includes('textbox "child"'));
    const locator = locators(childLine)[0]!;
    await expect(ServerBrowserPage.type(page, { locator, text: "📖draft" })).rejects.toMatchObject({
      tag: "PreviewAutomationExecutionError",
    });
    expect(await page.frameLocator("iframe").locator("input").inputValue()).toBe("📖");
    expect(await page.locator("input").inputValue()).toBe("");

    await page.setContent("<div contenteditable><p id=p>old</p><p>keep</p><input value=old></div>");
    await ServerBrowserPage.type(page, { locator: "#p", clear: true, text: "new" });
    expect(await page.locator("p").allTextContents()).toEqual(["new", "keep"]);
    await ServerBrowserPage.type(page, { locator: "input", clear: true, text: "inside" });
    expect(await page.locator("input").inputValue()).toBe("inside");
  });

  it.each([
    { caret: "in another paragraph", focusFirst: true },
    { caret: "outside the editor", focusFirst: false },
  ])("types into the targeted paragraph when the caret starts $caret", async ({ focusFirst }) => {
    await page.setContent("<div contenteditable><p id=a>first</p><p id=b>second</p></div>");
    if (focusFirst) await page.locator("#a").click();
    await ServerBrowserPage.type(page, { locator: "#b", text: "X" });
    expect(await page.locator("p").allTextContents()).toEqual(["first", "secondX"]);
  });

  it("types into a cross-site iframe editor after a click and through its paragraph, not after it loses focus", async () => {
    await page.route("http://widget.example/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<div role=textbox aria-label=Ask contenteditable><p><br></p></div><output></output>
          <script>document.querySelector("div").onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();document.querySelector("output").textContent=e.target.innerText.trim()}}</script>`,
      }),
    );
    await page.route("http://parent.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<iframe src="http://widget.example/"></iframe>',
      }),
    );
    await page.goto("http://parent.test/");
    const widget = page.frameLocator("iframe");
    await widget.getByRole("textbox").waitFor();
    const tree = String((await takeSnapshot()).accessibilityTree).split("\n");
    const paragraph = locators(tree.find((line) => line.includes("paragraph")))[0]!;

    await widget.locator("p").click();
    await ServerBrowserPage.type(page, { text: "hello" });
    await ServerBrowserPage.type(page, { locator: paragraph, text: " world" });
    await ServerBrowserPage.press(page, { key: "Enter" });
    expect(await widget.locator("output").textContent()).toBe("hello world");

    // Once the frame loses focus, typing without a target must not reach back into it.
    await page.locator("iframe").blur();
    await expect(ServerBrowserPage.type(page, { text: "!" })).rejects.toThrow(
      "not an enabled text field",
    );
  });

  it("types into a field that builds its value from keydown, with and without clear", async () => {
    await page.setContent(
      `<input id=a><input id=b><script>for(const f of[a,b]){f.keys="";f.onkeydown=e=>{if(e.key.length===1){e.preventDefault();f.keys+=e.key}}}</script>`,
    );
    const keys = (selector: string) =>
      page.locator(selector).evaluate((field) => (field as unknown as { keys: string }).keys);
    await ServerBrowserPage.type(page, { locator: "#a", text: "girona42" });
    expect(await keys("#a")).toBe("girona42");
    await ServerBrowserPage.type(page, { locator: "#b", text: "girona42", clear: true });
    expect(await keys("#b")).toBe("girona42");
    await ServerBrowserPage.type(page, { locator: "#b", text: "a".repeat(501), clear: true });
    expect(await keys("#b")).toBe(`girona42${"a".repeat(501)}`);

    await page.setContent(
      `<form onsubmit="event.preventDefault();sent.value='sent'"><label for=e>Email</label><input id=e value=old><input id=d type=date value=2020-02-02><label>Tint <input id=c type=color></label><input id=r type=range><textarea id=t></textarea><input id=sent></form>`,
    );
    await ServerBrowserPage.type(page, { locator: "text=Email", text: "a@b.c", clear: true });
    expect(await page.locator("#e").inputValue()).toBe("a@b.c");
    await ServerBrowserPage.type(page, { locator: "#d", text: "2026-01-31", clear: true });
    expect(await page.locator("#d").inputValue()).toBe("2026-01-31");
    await ServerBrowserPage.type(page, { locator: "text=Tint", text: "#ff0000", clear: true });
    expect(await page.locator("#c").inputValue()).toBe("#ff0000");
    await ServerBrowserPage.type(page, { locator: "#r", text: "70", clear: true });
    expect(await page.locator("#r").inputValue()).toBe("70");
    await ServerBrowserPage.type(page, { locator: "#e", text: "x\ny" });
    await ServerBrowserPage.type(page, { locator: "#t", text: "one\r\ntwo" });
    expect(await page.locator("#t").inputValue()).toBe("one\ntwo");
    expect(await page.locator("#sent").inputValue()).toBe("");
  });

  it.each(["clear", "first character"] as const)(
    "stops typing when the page moves focus after %s",
    async (when) => {
      await page.setContent(`
        <label for="entry">Entry</label><input id="entry" value="${when === "clear" ? "old" : ""}">
        <input id="other">
        <script>
          entry.addEventListener("input", () => other.focus(), { once: true });
        </script>
      `);
      await expect(
        ServerBrowserPage.type(page, {
          locator: when === "clear" ? "text=Entry" : "#entry",
          text: "example text",
          clear: when === "clear",
          timeoutMs: 2_000,
        }),
      ).rejects.toThrow(/focus changed/i);
      expect(await page.locator("#entry").inputValue()).toBe(when === "clear" ? "" : "e");
      expect(await page.locator("#other").inputValue()).toBe("");
    },
  );

  it("prevents key input after a keydown moves focus or removes the field", async () => {
    await page.setContent('<input id=a onkeydown="b.focus()"><input id=b value=keep>');
    await expect(ServerBrowserPage.type(page, { locator: "#a", text: "x" })).rejects.toMatchObject({
      tag: "PreviewAutomationExecutionError",
    });
    expect(await page.locator("#b").inputValue()).toBe("keep");

    await page.setContent(
      '<input id=a onkeydown="this.remove()"><script>keys="";onkeypress=e=>keys+=e.key</script>',
    );
    await expect(ServerBrowserPage.type(page, { locator: "#a", text: "x" })).rejects.toMatchObject({
      tag: "PreviewAutomationExecutionError",
    });
    expect(await page.evaluate("keys")).toBe("");
  });

  it("names the string a page threw", async () => {
    await page.setContent("<p>ready</p>");
    await expect(
      ServerBrowserPage.evaluate(page, cdp, { expression: "throw 'plain failure'" }, 1_000),
    ).rejects.toThrow(/plain failure/);
  });

  it("refuses duplicate dropdown labels without changing the selected value", async () => {
    await page.setContent(`
      <select id="region">
        <option value="none">Choose</option>
        <option value="north">Default</option>
        <option value="south">Default</option>
      </select>
    `);
    await expect(
      ServerBrowserPage.select(page, { locator: "#region", values: ["Default"] }),
    ).rejects.toThrow(/matches more than one option/i);
    expect(await page.locator("#region").inputValue()).toBe("none");
    await expect(
      ServerBrowserPage.select(page, { locator: "#region", values: ["south"] }),
    ).resolves.toEqual({ selected: ["south"] });
  });

  it("finishes a scroll before returning even when the page requests smooth scrolling", async () => {
    await page.setContent(`
      <style>html, #pane {scroll-behavior: smooth} #pane {height: 100px;overflow: auto}</style>
      <div id="pane"><div style="height: 1200px"></div></div>
      <div style="height: 2400px"></div>
    `);
    await ServerBrowserPage.scroll(page, { deltaY: 400 });
    expect(await page.evaluate("scrollY")).toBe(400);
    await ServerBrowserPage.scroll(page, { locator: "#pane", deltaY: 300 });
    expect(await page.locator("#pane").evaluate((element) => element.scrollTop)).toBe(300);
  });

  it("shows dotted fields as dots wherever their value appears, keeping text values and refs", async () => {
    await page.setContent(`
      <table><tr><td>password:</td><td><input id="pw" type="password" aria-label="Password"></td></tr></table>
      <input aria-label="Username" value="maria">
      <input type="password" aria-label='saved" [ref=e2]: x' placeholder="hint" value="saved-pass">
      <input type="password" role="combobox" aria-label="Code" value="role-pass">
      <input aria-label="PIN" style="-webkit-text-security: disc" value="styled-pass">
      <div contenteditable style="-webkit-text-security: disc">editable-pass</div>
      <iframe srcdoc="<input type=password aria-label=child value=frame-pass>"></iframe>
      <iframe id="blank" src="javascript:false"></iframe>
      <p>Order styled-pass-2</p>
      <script>
        // A frame that never commits a document, filled by its parent.
        blank.contentDocument.body.innerHTML = "<input type=password aria-label=blank value=blank-pass>";
        // Page script can't change the value the snapshot sees.
        Object.defineProperty(HTMLInputElement.prototype, "value", { get: () => "" });
      </script>`);
    await page.frameLocator("iframe[srcdoc]").getByRole("textbox").waitFor();
    await ServerBrowserPage.type(page, { locator: "#pw", text: "typed-pass" });
    const result = await takeSnapshot();
    const tree = String(result.accessibilityTree);
    expect(tree).toContain('textbox "blank"');
    expect(tree).not.toMatch(
      /typed-pass|saved-pass|role-pass|styled-pass|editable-pass|frame-pass|blank-pass/,
    );
    expect(result.visibleText).not.toContain("editable-pass");
    expect(result.visibleText).toContain("Order ••••••••-2");
    expect(tree).toMatch(/row "password: •+"/);
    expect(tree).toMatch(/textbox "Username" [^\n]*: maria$/m);
    const line = tree.split("\n").find((line) => line.includes('textbox "Password"'));
    expect(line).toMatch(/: •+$/);
    await ServerBrowserPage.type(page, { locator: locators(line)[0]!, text: "next", clear: true });
    expect(await page.locator("#pw").inputValue()).toBe("next");
  });

  it("masks dotted values in page text next to punctuation, with odd spaces, and at the cut", async () => {
    await page.setContent(`
      <input type="password" aria-label="PIN" value="123">
      <input type="password" aria-label="Phrase" value="open&nbsp;sesame">
      <p>PIN: 123. Code (123) id 1234</p>
      <p>open&nbsp;sesame</p>`);
    const text = (await takeSnapshot()).visibleText;
    expect(text).toContain("PIN: ••••••••. Code (••••••••) id 1234");
    expect(text).not.toMatch(/open|sesame/);
    await page.setContent(`
      <p>${"x".repeat(19_995)}long-secret</p>
      <input type="password" aria-label="Long" value="long-secret">`);
    const cut = (await takeSnapshot()).visibleText;
    expect(cut.length).toBe(20_000);
    expect(cut.slice(-8)).toBe("xxx•••••");
  });

  it("shows a data: link or blocked data: navigation by media type only", async () => {
    // Chromium keeps raw spaces and quotes in both, so a payload can't be cut at either.
    await page.setContent(`
      <a download href="data:text/plain;charset=&quot;a,b&quot;,head PAYLOAD'tail">Key</a>
      <a href="https://example.com/data:report,2026">Report</a>
      <a href="#">data:text/plain,label</a>
      <a href='"data:text/plain,relative'>Relative</a>
      <a href=" data:text/plain,PAYLOAD">Spaced</a>
      <a href="da&#9;ta:text/plain,PAYLOAD">Tabbed</a>
      <a href="data:text/plain,head&#x2028;PAYLOAD">Separated</a>
      <a href="data:PAYLOAD,x">Typeless</a>
      <a href="&#11;data:text/plain,PAYLOAD">Vertical tab</a>
      <a href="&#8;data:text/plain,PAYLOAD">Backspace</a>
      <a id="controlled">Controlled</a>
      <a id="escaped">Escaped</a>
      <script>
        controlled.href = "\\x01data:text/plain,PAYLOAD";
        escaped.href = "\\x02da\\tta:text/plain,PAYLOAD";
      </script>`);
    const tree = String((await takeSnapshot()).accessibilityTree);
    expect(tree.match(/\/url: data:text\/plain,…$/gm)).toHaveLength(8);
    expect(tree).toContain("/url: data:,…");
    expect(tree).toContain("/url: https://example.com/data:report,2026");
    expect(tree).toMatch(/link "data:text\/plain,label" \[ref=t3-/);
    expect(tree).not.toMatch(/PAYLOAD|tail|charset|\u2028/);
    expect(tree).toContain('/url: "\\"data:text/plain,relative"');
  });

  it("redacts a data: link whose scheme a password value would mask", async () => {
    await page.setContent(`
      <input type="password" aria-label="Scheme" value="data">
      <a download href="data:text/plain,PAYLOAD">Key</a>`);
    const tree = String((await takeSnapshot()).accessibilityTree);
    expect(tree).toContain("/url: ••••••••:text/plain,…");
    expect(tree).not.toContain("PAYLOAD");
  });

  it("rejects refs from another tab", async () => {
    await page.setContent("<button>same label</button>");
    const locator = buttonLocator((await takeSnapshot()).accessibilityTree, "same label");
    const other = await context.newPage();
    await other.setContent("<button>same label</button>");
    await expect(ServerBrowserPage.click(other, { locator })).rejects.toThrow(/another tab/);
  });

  it("revokes refs after navigation even when labels are identical", async () => {
    await page.goto("data:text/html,<button>continue</button>");
    const locator = buttonLocator((await takeSnapshot()).accessibilityTree, "continue");
    await page.goto("data:text/html,<button>continue</button><p>new document</p>");
    await expect(ServerBrowserPage.click(page, { locator })).rejects.toThrow(/stale/);
  });

  it.each(["aria-ref=e1", " aria-ref=e1", "css=body >> aria-ref=e1"])(
    "does not allow native refs to bypass generation validation (%s)",
    async (locator) => {
      await page.setContent("<button>continue</button>");
      await takeSnapshot();
      await expect(ServerBrowserPage.click(page, { locator })).rejects.toThrow(/stale/);
    },
  );

  it.each([
    ['<option value="eu">Paris</option><option value="eu"> Berlin </option>', "Berlin"],
    [
      '<option value="a" label="Room 1">A</option><option value="b" label="Room  1">B</option>',
      "Room  1",
    ],
  ])("selects the named option, not an earlier look-alike (%s)", async (options, name) => {
    await page.setContent(`<select>${options}</select>`);
    await ServerBrowserPage.select(page, { selector: "select", values: [name] });
    expect(await page.evaluate("document.querySelector('select').selectedIndex")).toBe(1);
  });

  it("keeps a resolved option exact while waiting for another that loads later", async () => {
    // The option list adds "late" only once it has been read, so the lookup always misses it.
    await page.setContent(`
      <select multiple><option value="a" label="Room 1">A</option><option value="b" label="Room  1">B</option></select>
      <script>
        const select = document.querySelector("select");
        const options = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "options").get;
        Object.defineProperty(select, "options", {
          get() {
            setTimeout(() => options.call(select).length === 2 && select.append(new Option("Later", "late")));
            return options.call(this);
          },
        });
      </script>`);
    await expect(
      ServerBrowserPage.select(page, { selector: "select", values: ["Room  1", "late"] }),
    ).resolves.toEqual({ selected: ["b", "late"] });
  });

  it("preserves quoted attribute values containing ref engine text", async () => {
    await page.setContent(
      '<button data-example=" >> aria-ref=e1" onclick="this.textContent=\'saved\'">save</button>',
    );
    await ServerBrowserPage.click(page, { selector: 'button[data-example=" >> aria-ref=e1"]' });
    expect(await page.locator("button").textContent()).toBe("saved");
  });

  it("waits for text shown inside an iframe", async () => {
    await page.setContent('<iframe srcdoc="<p>Hello</p>"></iframe>');
    await page.frameLocator("iframe").getByText("Hello").waitFor();
    await ServerBrowserPage.waitFor(page, { text: "Hello", timeoutMs: 1_000 });
  });

  it("reports iframe element boxes where a click by coordinates reaches them", async () => {
    await page.setContent(
      `<body style="margin:0"><header style="height:48px"></header>
      <iframe style="border:0" srcdoc="<body style='margin:0'><button onclick='top.hit=1'>Save</button>"></iframe>`,
    );
    await page.frameLocator("iframe").getByRole("button").waitFor();
    const { accessibilityTree } = await takeSnapshot();
    const box = /button "Save".*\[box=([^\]]+)\]/.exec(String(accessibilityTree))?.[1];
    const [x, y, width, height] = box!.split(",").map(Number) as [number, number, number, number];
    await ServerBrowserPage.click(page, { x: x + width / 2, y: y + height / 2 });
    expect(await page.evaluate("window.hit")).toBe(1);
  });
});

describe("server browser snapshot screenshot", () => {
  let browser: Browser;
  let context: BrowserContext;

  beforeAll(async () => {
    // ServerBrowserContexts launches with these, and the capture scale depends on them.
    browser = await chromium.launch({
      headless: true,
      args: ["--disable-gpu", "--force-device-scale-factor=2"],
    });
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
  });
  afterEach(async () => {
    await context.close();
  });

  // Blue on the left half and red on the right, so a mirrored left half shows up on the right.
  const halves = (overlay: string) => `
    <style>
      body { margin: 0; background: white; }
      .half { position: absolute; top: 0; width: 640px; height: 800px; }
      .overlay { position: fixed; inset: 0; ${overlay} }
    </style>
    <div class="half" style="left: 0; background: #2563eb"></div>
    <div class="half" style="left: 640px; background: #ef4444"></div>
    <div class="overlay"></div>`;

  const screenshotOf = async (html: string) => {
    const page = await context.newPage();
    await page.setContent(html);
    const { screenshot, fullScreenshot } = await ServerBrowserPage.snapshot({
      page,
      cdp: await context.newCDPSession(page),
      renderScale: 2,
      fullScreenshot: true,
      consoleEntries: [],
      networkEntries: [],
      actionTimeline: [],
    });
    // The server has no DOM types, so the decoder runs as page source.
    const points = [
      [0.15, 0.75],
      [0.85, 0.25],
      [0.85, 0.75],
    ];
    const pixels = (await page.evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(screenshot.data)}), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      return ${JSON.stringify(points)}.map(([x, y]) =>
        Array.from(context.getImageData(x * bitmap.width, y * bitmap.height, 1, 1).data),
      );
    })()`)) as Array<[number, number, number, number]>;
    return { screenshot, fullScreenshot, pixels };
  };
  const colorOf = ([red, green, blue]: readonly [number, number, number, number]) =>
    blue - red > 100 ? "blue" : red - blue > 100 ? "red" : `rgb(${red}, ${green}, ${blue})`;

  it("captures a blurred backdrop-filter page as rendered, not mirrored", async () => {
    const { screenshot, pixels } = await screenshotOf(halves("backdrop-filter: blur(4px);"));

    expect({
      size: [screenshot.width, screenshot.height],
      colors: pixels.map(colorOf),
    }).toEqual({ size: [1280, 800], colors: ["blue", "red", "red"] });
  });

  it("captures a plain page at the shrunk size with its content in place", async () => {
    const { screenshot, fullScreenshot, pixels } = await screenshotOf(halves(""));

    expect({
      size: [screenshot.width, screenshot.height],
      fullSize: [fullScreenshot?.width, fullScreenshot?.height],
      colors: pixels.map(colorOf),
    }).toEqual({ size: [1280, 800], fullSize: [2560, 1600], colors: ["blue", "red", "red"] });
  });

  it("records the destination of a finite entrance animation without waiting on infinite ones", async () => {
    const page = await context.newPage();
    await page.setContent(`
      <style>
        body { margin: 0; background: #2563eb; }
        @keyframes enter { from { opacity: 0; } to { opacity: 1; } }
        @keyframes pulse { from { opacity: 0.5; } to { opacity: 1; } }
        button { animation: pulse 2s infinite; }
        #paused { animation: enter 2s paused; }
        #overlay { display: none; position: fixed; inset: 0; background: #ef4444; }
        #overlay.open { display: block; animation: enter 200ms both; }
      </style>
      <button onclick="document.querySelector('#overlay').classList.add('open')">Open</button>
      <div id="paused"></div>
      <div id="overlay"></div>
    `);
    await page.getByRole("button", { name: "Open" }).click();
    const frame = await ServerBrowserPage.captureFinalRecordingFrame(
      await context.newCDPSession(page),
      80,
    );
    expect(frame).toBeDefined();
    const pixel = (await page.evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(frame)}), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      return Array.from(context.getImageData(bitmap.width / 2, bitmap.height / 2, 1, 1).data);
    })()`)) as [number, number, number, number];
    expect(colorOf(pixel)).toBe("red");
  });

  it("shrinks the screenshot of an XML document, whose createElement makes no canvas", async () => {
    const page = await context.newPage();
    await page.goto("data:text/xml,<a/>");
    const { screenshot } = await ServerBrowserPage.snapshot({
      page,
      cdp: await context.newCDPSession(page),
      renderScale: 2,
      consoleEntries: [],
      networkEntries: [],
      actionTimeline: [],
    });

    expect([screenshot.width, screenshot.height]).toEqual([1280, 800]);
  });
});

describe("server browser drag", () => {
  it("fails the drag, not the server, when it times out while the cursor is still moving", async () => {
    const timedOut = new Error("locator.dragTo: Timeout 30000ms exceeded.");
    const box = { x: 0, y: 0, width: 20, height: 20 };
    const targetBox = Promise.withResolvers<typeof box>();
    const page = {
      locator: (selector: string) =>
        selector === "#card"
          ? {
              scrollIntoViewIfNeeded: async () => {},
              boundingBox: async () => box,
              dragTo: () => Promise.reject(timedOut),
            }
          : { boundingBox: () => targetBox.promise },
    } as unknown as Page;
    const unobserved: Array<unknown> = [];
    const onUnhandled = (reason: unknown) => unobserved.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      let finished = false;
      const settled = ServerBrowserPage.drag(page, { source: "#card", target: "#lane" }).then(
        () => null,
        (error: unknown) => error,
      );
      void settled.then(() => (finished = true));
      // Two macrotask turns: Node reports a rejection nobody observed after the first.
      for (let turn = 0; turn < 2; turn++) {
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- Node emits unhandledRejection only between macrotasks; no promise can mark that point.
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(finished).toBe(false);
      targetBox.resolve(box);

      expect(await settled).toBe(timedOut);
      expect(unobserved).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("moves the mouse after dragstart, so pages that track a drag with mousemove see it", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <div style="display:flex;gap:40px">
          <div id="source" draggable="true" style="width:200px;height:120px">source</div>
          <div id="target" style="width:200px;height:120px">target</div>
        </div>
        <script>
          window.events = [];
          let dragging = false;
          source.addEventListener("dragstart", (event) => {
            event.preventDefault();
            dragging = true;
            events.push("dragstart");
          });
          addEventListener("mousemove", () => dragging && events.push("mousemove"));
          addEventListener("mouseup", () => events.push("mouseup"));
        </script>`);

      await ServerBrowserPage.drag(page, { source: "#source", target: "#target" });

      const events = (await page.evaluate("window.events")) as Array<string>;
      expect(events.slice(0, 2)).toEqual(["dragstart", "mousemove"]);
      expect(events.at(-1)).toBe("mouseup");
    } finally {
      await browser.close();
    }
  });
});

describe("server browser action timeout", () => {
  type StepOptions = { readonly timeout?: number };
  it.each([
    {
      action: "hover",
      act: (page: Page) => ServerBrowserPage.hover(page, { selector: "#a", timeoutMs: 9_000 }),
      last: ["#a.hover 1"],
    },
    {
      action: "drag",
      act: (page: Page) =>
        ServerBrowserPage.drag(page, { source: "#a", target: "#b", timeoutMs: 9_000 }),
      last: ["#a.dragTo 1", "#b.boundingBox 1"],
    },
  ])("gives the $action's steps one shared timeout", async ({ act, last }) => {
    let now = 0;
    using _now = vi.spyOn(Date, "now").mockImplementation(() => now);
    const steps: Array<string> = [];
    const box = { x: 0, y: 0, width: 20, height: 20 };
    const page = {
      locator: (selector: string) => {
        const record = (step: string, options: StepOptions) =>
          steps.push(`${selector}.${step} ${options.timeout}`);
        return {
          // Each step that finds the target takes 5 of the 9 seconds.
          scrollIntoViewIfNeeded: async (options: StepOptions) => {
            record("scrollIntoViewIfNeeded", options);
            now += 5_000;
          },
          boundingBox: async (options: StepOptions) => {
            record("boundingBox", options);
            now += 5_000;
            return box;
          },
          hover: async (options: StepOptions) => record("hover", options),
          dragTo: async (_target: unknown, options: StepOptions) => record("dragTo", options),
        };
      },
    } as unknown as Page;

    await act(page);

    expect(steps).toEqual(["#a.scrollIntoViewIfNeeded 9000", "#a.boundingBox 4000", ...last]);
  });
});

describe("server browser click", () => {
  it("never dispatches a click after its shared setup timeout has elapsed", async () => {
    let now = 0;
    using _now = vi.spyOn(Date, "now").mockImplementation(() => now);
    const click = vi.fn(async () => {});
    const boundingBox = vi.fn(async (_options: { timeout: number }) => {
      now += 60;
      return { x: 0, y: 0, width: 20, height: 20 };
    });
    const page = {
      locator: () => ({
        scrollIntoViewIfNeeded: async () => {
          now += 50;
        },
        boundingBox,
        click,
      }),
      once: () => {},
      off: () => {},
    } as unknown as Page;
    await expect(
      ServerBrowserPage.click(page, { selector: "#save", timeoutMs: 100 }),
    ).rejects.toThrow(/no click was sent/i);
    expect(boundingBox).toHaveBeenCalledWith({ timeout: 50 });
    expect(click).not.toHaveBeenCalled();
  });

  it("clicks a target the page replaced while it was being scrolled into view", async () => {
    let scrolls = 0;
    const clicks: Array<unknown> = [];
    const page = {
      locator: () => ({
        scrollIntoViewIfNeeded: async () => {
          if (scrolls++ === 0) {
            throw new Error("locator.scrollIntoViewIfNeeded: Element is not attached to the DOM");
          }
        },
        boundingBox: async () => ({ x: 0, y: 0, width: 20, height: 20 }),
        click: async (options: unknown) => {
          clicks.push(options);
        },
        count: async () => 1,
      }),
      once: () => {},
      off: () => {},
    } as unknown as Page;

    await expect(ServerBrowserPage.click(page, { selector: "#save" })).resolves.toEqual({
      x: 10,
      y: 10,
    });
    expect(clicks).toHaveLength(1);
  });

  it("retries a replaced target only within the action's timeout", async () => {
    vi.useFakeTimers();
    try {
      const timeouts: Array<number | undefined> = [];
      const clicks: Array<unknown> = [];
      const detached = new Error(
        "locator.scrollIntoViewIfNeeded: Element is not attached to the DOM",
      );
      const page = {
        locator: () => ({
          scrollIntoViewIfNeeded: async (options?: { timeout?: number }) => {
            timeouts.push(options?.timeout);
            vi.advanceTimersByTime(60);
            throw detached;
          },
          click: async (options: unknown) => {
            clicks.push(options);
          },
        }),
      } as unknown as Page;

      await expect(
        ServerBrowserPage.click(page, { selector: "#save", timeoutMs: 100 }),
      ).rejects.toBe(detached);
      expect(timeouts).toEqual([100, 40]);
      expect(clicks).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("server browser wake", () => {
  const page = { waitForLoadState: async () => {} } as unknown as Page;
  const evaluateCalls = (send: ReturnType<typeof vi.fn>) =>
    send.mock.calls.filter(([method]) => method === "Runtime.evaluate");

  it("performs one settlement on a responsive page and reports success", async () => {
    const send = vi.fn(async () => ({}));
    const cdp = { send } as unknown as CDPSession;
    expect(await ServerBrowserPage.catchUp(page, cdp)).toBe(true);
    expect(evaluateCalls(send)).toHaveLength(1);
  });

  it("reports a real responsive page settled in one evaluation", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent("<p>ready</p>");
      await page.bringToFront();
      const cdp = await page.context().newCDPSession(page);
      const observe = vi.spyOn(cdp, "send");
      expect(await ServerBrowserPage.catchUp(page, cdp)).toBe(true);
      const evaluations = observe.mock.calls.filter(
        ([name, args]) =>
          name === "Runtime.evaluate" &&
          (args as { readonly awaitPromise?: boolean } | undefined)?.awaitPromise === true,
      );
      expect(evaluations.length).toBeGreaterThan(0);
      expect(evaluations.length).toBeLessThanOrEqual(2);
    } finally {
      await browser.close();
    }
  });

  it("reports no paint when a real page paint probe throws", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const cdp = await page.context().newCDPSession(page);
      await page.setContent(
        `<script>document.getAnimations = () => { throw new Error("animation probe failed"); }</script>`,
      );
      await page.bringToFront();
      expect(await ServerBrowserPage.catchUp(page, cdp)).toBe(false);
    } finally {
      await browser.close();
    }
  });

  it("retries a responsive page once within a bound after the first deadline", async () => {
    vi.useFakeTimers();
    try {
      let settleCalls = 0;
      const send = vi.fn(async (_method: string, input: { expression?: string }) => {
        if (input.expression?.includes("visibilityState")) {
          settleCalls += 1;
          if (settleCalls === 1) return new Promise(() => {});
          return {};
        }
        return {};
      });
      const cdp = { send } as unknown as CDPSession;
      const pending = ServerBrowserPage.catchUp(page, cdp);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await pending).toBe(true);
      expect(settleCalls).toBe(2);
      expect(evaluateCalls(send)).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds the retry on a stalled page and reports no settled paint", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(async () => new Promise(() => {}));
      const cdp = { send } as unknown as CDPSession;
      const pending = ServerBrowserPage.catchUp(page, cdp);
      await vi.advanceTimersByTimeAsync(2_300);
      expect(await pending).toBe(false);
      expect(evaluateCalls(send)).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("server browser unresponsive script", () => {
  it("leaves a page that answers alone", async () => {
    const send = vi.fn(async (_method: string) => ({}));
    await ServerBrowserPage.stopUnresponsiveScript({ send } as unknown as CDPSession);
    expect(send.mock.calls.map(([method]) => method)).toEqual(["Runtime.evaluate"]);
  });
});

describe("server browser wait", () => {
  it("ends at its timeout when a check never answers", async () => {
    // As on a desktop tab whose Playwright utility world never answers.
    const page = {
      locator: () => ({ count: () => new Promise<number>(() => {}) }),
    } as unknown as Page;
    vi.useFakeTimers();
    try {
      let failure: unknown;
      void ServerBrowserPage.waitFor(page, { selector: "button", timeoutMs: 300 }).catch(
        (error: unknown) => (failure = error),
      );
      await vi.advanceTimersByTimeAsync(300);
      expect(failure).toMatchObject({ tag: "PreviewAutomationTimeoutError" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("server browser net errors", () => {
  it.each([
    ["net::ERR_CONNECTION_REFUSED", "ERR_CONNECTION_REFUSED", -102],
    [
      "page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://localhost:5173/",
      "ERR_HTTP2_PROTOCOL_ERROR",
      -2,
    ],
    ["net::ERR_TLS13_DOWNGRADE_DETECTED", "ERR_TLS13_DOWNGRADE_DETECTED", -2],
  ])("reads the whole error name from %j", (errorText, description, code) => {
    expect(ServerBrowserPage.parseNetError(errorText)).toEqual({ description, code });
  });
});

describe("server browser recording encoder", () => {
  it("keeps the chunks under the attachment limit when a recording outgrows it", async () => {
    type Handler = ((event: { data: { size: number } }) => void) | null;
    let recorder: StubRecorder | undefined;
    class StubRecorder {
      static isTypeSupported = () => true;
      state = "inactive";
      mimeType = "video/webm";
      onstart: (() => void) | null = null;
      onstop: (() => void) | null = null;
      ondataavailable: Handler = null;
      readonly stream: unknown;
      constructor(stream: unknown) {
        this.stream = stream;
        recorder = this;
      }
      start() {
        this.state = "recording";
        queueMicrotask(() => this.onstart?.());
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: { size: 1 } });
        queueMicrotask(() => this.onstop?.());
      }
    }

    const globals = {
      window: {} as {
        __t3Recorder?: {
          frame: (base64: string, width: number) => Promise<boolean>;
          stop: () => Promise<unknown>;
        };
      },
      MediaRecorder: StubRecorder,
      performance: { now: () => 0 },
      document: {
        createElement: () => ({
          width: 8,
          height: 8,
          getContext: () => ({ drawImage: () => undefined }),
          captureStream: () => ({ getTracks: () => [] }),
        }),
      },
      createImageBitmap: async () => ({ width: 8, height: 8, close: () => undefined }),
      Path2D: class {},
      Blob,
      Uint8Array,
      setInterval: () => 1,
      clearInterval: () => undefined,
    };
    runInNewContext(ServerBrowserPage.recordingEncoderScript(30), globals);
    const encoder = globals.window.__t3Recorder!;
    await encoder.frame("", 8);

    const MiB = 1024 * 1024;
    for (const size of [20 * MiB, 20 * MiB, 20 * MiB])
      recorder?.ondataavailable?.({ data: { size } });
    expect(await encoder.stop()).toEqual({ mimeType: "video/webm", count: 2, bytes: 40 * MiB });
  });
});
