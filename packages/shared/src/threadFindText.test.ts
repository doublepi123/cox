import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { serializeAssistantCitation } from "./assistantCitations.ts";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "./composerContextReferences.ts";
import { searchableMessageSegments } from "./threadFindText.ts";

it("skips the footnotes label that only screen readers get", () => {
  const text = "Release notes are out.[^1]\n\n[^1]: Footnotes live here.";
  expect(searchableMessageSegments({ role: "assistant", text, streaming: false })).toEqual([
    "Release notes are out.1",
    "Footnotes live here. ↩",
  ]);
});

it("searches an alert marker that an insight callout shows as text", () => {
  const text = "★ Insight ─────\n[!NOTE]\nCache keys include the theme.\n─────";
  expect(searchableMessageSegments({ role: "assistant", text, streaming: false })).toEqual([
    "[!NOTE]",
    " Cache keys include the theme.",
  ]);
});

it("excludes review attachments rendered as context chips", () => {
  const text = [
    "Before **review**",
    '<review_comment sectionId="turn:2" sectionTitle="Turn 2" filePath="hidden.ts" startIndex="3" endIndex="14" rangeLabel="L4">',
    "Keep **this literal** comment.",
    "```diff",
    "+ hidden patch content",
    "```",
    "</review_comment>",
    "After review",
  ].join("\n");
  expect(searchableMessageSegments({ role: "user", text, streaming: false })).toEqual([
    "Before review",
    " After review",
  ]);
});

it("indexes single tildes in user paths as typed", () => {
  const text = "Install as ~/a/x, then read (~/a/guide.md).";
  expect(searchableMessageSegments({ role: "user", text, streaming: false })?.join("")).toBe(text);
  expect(
    searchableMessageSegments({ role: "user", text: "Drop ~~old~~", streaming: false })?.join(""),
  ).toBe("Drop old");
});

it("excludes structured context chips without joining text across them", () => {
  expect(
    searchableMessageSegments({
      role: "user",
      streaming: false,
      text: "before[hidden label](t3-context://v1/terminal/terminal_1)after",
      context: { version: 1, records: [] },
    }),
  ).toEqual(["before", "after"]);
});

it("excludes the hidden prompt of an attachment-only message", () => {
  expect(
    searchableMessageSegments({
      role: "user",
      streaming: false,
      text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
    }),
  ).toEqual([]);
});

it("does not upgrade literal legacy tags in messages with structured context", () => {
  const text =
    "<terminal_context>\n- Terminal 1 line 12:\n  12 | visible output\n</terminal_context>";
  expect(
    searchableMessageSegments({
      role: "user",
      streaming: false,
      text,
      context: { version: 1, records: [] },
    })?.join("\n"),
  ).toContain("visible output");
  expect(searchableMessageSegments({ role: "user", streaming: false, text })).toEqual([]);
});

it("excludes repeated legacy attachments containing literal context tags", () => {
  const context =
    "<terminal_context>\n- Terminal 1 line 12:\n  12 | <terminal_context>literal</terminal_context>\n</terminal_context>";
  expect(
    searchableMessageSegments({
      role: "user",
      streaming: false,
      text: `Fix this\n\n${context}\n\n${context}`,
    }),
  ).toEqual(["Fix this"]);
});

const assistantSegments = (text: string, cwd?: string) =>
  searchableMessageSegments({ role: "assistant", text, streaming: false }, cwd);

it("indexes CJK emphasis and strikethrough next to punctuation", () => {
  expect(assistantSegments("**已返回总部工作。**据美联社报道 and ~~删除。~~后续")).toEqual([
    "已返回总部工作。据美联社报道 and 删除。后续",
  ]);
});

it("tells apart same-named files cited in a footnote's continuation paragraph", () => {
  const cite = (path: string) => `:codex-file-citation{path="${path}" line_range_start="3"}`;
  const text = `Edited ${cite("src/app.ts")}.[^1]\n\n[^1]: Summary\n\n    Also ${cite("lib/app.ts")}.`;
  expect(assistantSegments(text, "/work")).toEqual([
    "Edited app.ts · work/src · L3.1",
    "Summary",
    "Also app.ts · work/lib · L3. ↩",
  ]);
});

it("searches displayed prose and file-chip labels without hidden paths", () => {
  expect(
    assistantSegments("[important description](/tmp/actual.ts). `/tmp/inline-example.ts:42`"),
  ).toEqual(["important description. inline-example.ts · L42"]);
  expect(assistantSegments("[important\ndescription](/tmp/actual.ts)")).toEqual([
    "important description",
  ]);
  expect(
    assistantSegments(
      "[Download **the** packet](/home/user/reports/cases.zip). [Open `src/index.ts`](/work/cases.zip)",
      "/work",
    ),
  ).toEqual(["Download the packet. Open src/index.ts"]);
  expect(
    assistantSegments("[Get ![the manifest](./manifest.json)](/work/cases.zip)", "/work"),
  ).toEqual(["Get the manifest"]);
  const text = "See [first\nsecond](/tmp/actual.ts)";
  expect(searchableMessageSegments({ role: "user", text, streaming: false })).toEqual([
    "See first",
    " second",
  ]);
  expect(assistantSegments("See <code>./src/index.ts:42</code>.", "/work")).toEqual([
    "See index.ts · L42.",
  ]);
  expect(
    assistantSegments(
      "[See <code>./src/index.ts:42</code>](https://example.com)\n\n<pre><code>./src/index.ts:42</code></pre>",
      "/work",
    ),
  ).toEqual(["See ./src/index.ts:42", "./src/index.ts:42"]);
  expect(assistantSegments("[main.ts](src/main.ts#L3C2)", "/workspace/repo")).toEqual([
    "main.ts · L3:C2",
  ]);
  expect(assistantSegments("[label](src/main.ts#L3C2)")).toEqual(["label"]);
  expect(
    assistantSegments(
      "[![a](https://example.com/a.png)](src/index.ts) [![b](https://example.com/b.png)](lib/index.ts)",
      "/workspace/repo",
    ),
  ).toEqual(["index.ts · repo/src index.ts · repo/lib"]);
});

it("indexes the folders of angle-bracket file links that end in a literal space", () => {
  const encoded = assistantSegments("[first](/tmp/one/a.ts%20) and [second](/tmp/two/a.ts%20)");
  expect(encoded).toEqual(["first a.ts  · tmp/one and second a.ts  · tmp/two"]);
  expect(assistantSegments("[first](</tmp/one/a.ts >) and [second](</tmp/two/a.ts >)")).toEqual(
    encoded,
  );
  expect(assistantSegments("[a](</tmp/one/a&percnt;.ts >) and [b](/tmp/two/a%25.ts%2520)")).toEqual(
    ["a a%.ts  and b a%.ts%20"],
  );
});

it("keeps fence paths literal and indexes file-chip labels in user messages", () => {
  expect(assistantSegments("```text\n/tmp/file.ts:42\n```")).toEqual(["/tmp/file.ts:42\n"]);
  expect(
    searchableMessageSegments({ role: "user", text: "`/tmp/file.ts:42`", streaming: false }),
  ).toEqual(["file.ts · L42"]);
});

it("keeps insight line breaks for backticked openers on their own line, not in prose", () => {
  expect(assistantSegments("`★ Insight ─────`\nfirst line\nsecond line\n`─────`")).toEqual([
    "first line",
    " second line",
  ]);
  expect(assistantSegments("`★ Insight ─────` opens a callout.\nfirst line\nsecond line")).toEqual([
    "★ Insight ───── opens a callout. first line second line",
  ]);
  expect(
    assistantSegments("`★ Insight ─────`\u2028opens a callout.\nfirst line\nsecond line"),
  ).toEqual(["★ Insight ─────\u2028opens a callout. first line second line"]);
});

it("joins soft line breaks when an insight appears only inside a code block", () => {
  const text = "```text\n`★ Insight ─────`\n```\n\nWrapped\nprose.";
  expect(searchableMessageSegments({ role: "assistant", text, streaming: false })).toEqual([
    "`★ Insight ─────`\n",
    "Wrapped prose.",
  ]);
});

it("does not index the hidden marker of an alert written with CR-only line endings", () => {
  expect(assistantSegments("> [!NOTE]\r> hi")).toEqual(["hi"]);
});

it("indexes nested disclosure summaries and bodies in rendered order", () => {
  expect(
    assistantSegments(
      "<details><summary>Outer</summary><p>first</p><details><summary>Inner</summary><p>second</p></details></details>",
    ),
  ).toEqual(["Outer", "first", "Inner", "second"]);
});

it("indexes the citation chip label instead of its link text", () => {
  const citation = {
    version: 1 as const,
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
    messageId: MessageId.make("message"),
    text: "cited   needle",
    start: 0,
    end: 14,
    prefix: "",
    suffix: "",
  };
  const text = `Please fix ${serializeAssistantCitation(citation)} thanks`;
  expect(searchableMessageSegments({ role: "user", text, streaming: false })).toEqual([
    "Please fix cited needle thanks",
  ]);
  const commented = serializeAssistantCitation({ ...citation, comment: "my note" });
  expect(searchableMessageSegments({ role: "user", text: commented, streaming: false })).toEqual([
    "my note",
  ]);
});

it.each(["\n", "\r\n", "\r"])(
  "does not search across a standalone image with %j line endings",
  (ending) => {
    const text = ["Caption", "![pic](https://x.test/pic.png)", "After"].join(ending);
    expect(assistantSegments(text)).toEqual(["Caption", " After"]);
  },
);

it("projects carriage-return soft line breaks to a space outside code blocks", () => {
  expect(assistantSegments("First\rsecond")).toEqual(["First second"]);
  expect(assistantSegments("```text\nFirst\rsecond\n```")).toEqual(["First\rsecond\n"]);
});

it.each([
  {
    role: "user",
    text: 'Fix <Button\nvariant="outline"> and <Button variant="ghost">',
    expected: ["Fix <Button", ' variant="outline"> and <Button variant="ghost">'],
  },
  {
    role: "user",
    text: '- Fix <Button\n  variant="outline"> click',
    expected: ["Fix <Button", ' variant="outline"> click'],
  },
  {
    role: "user",
    text: 'Fix <Button\nvariant="outline">\n===',
    expected: ["Fix <Button", ' variant="outline">'],
  },
  {
    role: "user",
    text: "- <div>\n    hello\n  </div>\n\n  <!-- next -->",
    expected: [" <div>", "   hello", " </div>", " <!-- next --> "],
  },
  {
    role: "user",
    text: "<div>\nhello\n</div>\n\n<!-- note\nline2 -->",
    expected: ["<div> hello </div> <!-- note line2 -->"],
  },
  {
    role: "assistant",
    text: 'Fix <Button\nvariant="outline"> and <Button variant="ghost">',
    expected: ["Fix  and "],
  },
] as const)("splits $role HTML where rendered lines break: $text", ({ role, text, expected }) => {
  expect(searchableMessageSegments({ role, text, streaming: false })).toEqual(expected);
});

it("searches skill chip labels inside table cells as the chat renders them", () => {
  const text = "| $design |\n| --- |\n| Use $design |";
  expect(
    searchableMessageSegments({ role: "assistant", text, streaming: false }, undefined, [
      { name: "design", displayName: "Design" },
    ]),
  ).toEqual(["Design", "Use Design"]);
});

it.each([
  "- Cache the result\n★ Insight ─────\nThe cache is warm.\n─────",
  "1. Cache the result\n   ★ Insight ─────\n   The cache is warm.\n   ─────",
])("hides insight fences that follow a list item: %j", (text) => {
  expect(searchableMessageSegments({ role: "assistant", text, streaming: false })).toEqual([
    "Cache the result",
    "The cache is warm.",
  ]);
});

it.each([
  ["Read `x` then\n`y_z` too", ["Read x then", " y_z too"], ["Read x then y_z too"]],
  ["Use `a``b` here", ["Use a``b here"], ["Use a``b here"]],
  ["`a`_b_`c`", ["abc"], ["abc"]],
])("renders identifiers and code spans in %j as chat shows them", (text, user, assistant) => {
  expect(searchableMessageSegments({ role: "user", text, streaming: false })).toEqual(user);
  expect(searchableMessageSegments({ role: "assistant", text, streaming: false })).toEqual(
    assistant,
  );
});

it.each([
  [
    "[info] build [ok]\n[warn] slow",
    ["[info] build [ok]", " [warn] slow"],
    ["[info] build [ok] [warn] slow"],
  ],
  ["See [docs](x) now", ["See docs now"], ["See docs now"]],
  ["See [docs] now\n\n[docs]: x", ["See docs now"], ["See docs now"]],
  ['Try :codex-followup[Run]{prompt="retry"}', ["Try Run"], ["Try Run"]],
])(
  "keeps literal brackets in %j and still parses links and directives",
  (text, user, assistant) => {
    expect(searchableMessageSegments({ role: "user", text, streaming: false })).toEqual(user);
    expect(searchableMessageSegments({ role: "assistant", text, streaming: false })).toEqual(
      assistant,
    );
  },
);

it("keeps CRLF messages on the plain-text path", () => {
  expect(
    searchableMessageSegments({
      role: "user",
      text: "\r\nFirst line\r\nSecond line\r\n\r\n\r\nNext paragraph: 10:30\r\n",
      streaming: false,
    }),
  ).toEqual(["First line", " Second line", "Next paragraph: 10:30"]);
});

it.each([
  ["+12 ms\n-3 ms", ["+12 ms", " -3 ms"], ["+12 ms -3 ms"]],
  ["- 1 item\n+ 2 item", ["1 item", "2 item"], ["1 item", "2 item"]],
  ["-1\n---", ["-1"], ["-1"]],
  ["Total\n-\n5", ["Total", "5"], ["Total", "5"]],
])(
  "keeps signed numbers in %j as text and still parses list and heading markers",
  (text, user, assistant) => {
    expect(searchableMessageSegments({ role: "user", text, streaming: false })).toEqual(user);
    expect(searchableMessageSegments({ role: "assistant", text, streaming: false })).toEqual(
      assistant,
    );
  },
);

it.each([
  [
    "err: a -> b\nwarn: c | d && e",
    ["err: a -> b", " warn: c | d && e"],
    ["err: a -> b warn: c | d && e"],
  ],
  ["a|b\n-|-\n1|2", ["a", "b", "1", "2"], ["a", "b", "1", "2"]],
  ["a | b\n| --- | --- |\n| 1 | 2 |", ["a", "b", "1", "2"], ["a", "b", "1", "2"]],
  ["a\n> quote", ["a", "quote"], ["a", "quote"]],
  ["a &amp; b", ["a & b"], ["a & b"]],
])(
  "keeps shell operators in %j as text and still parses tables, quotes and entities",
  (text, user, assistant) => {
    expect(searchableMessageSegments({ role: "user", text, streaming: false })).toEqual(user);
    expect(searchableMessageSegments({ role: "assistant", text, streaming: false })).toEqual(
      assistant,
    );
  },
);

it("skips the hidden delimiter row of a one-column table without pipes", () => {
  expect(
    searchableMessageSegments({ role: "assistant", text: "Name\n:-\nAda", streaming: false }),
  ).toEqual(["Name", "Ada"]);
});
