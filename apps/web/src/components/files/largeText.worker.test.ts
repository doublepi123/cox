import { parseDelimitedPreview } from "@t3tools/shared/delimitedPreview";
import { expect, it, vi } from "vite-plus/test";

import {
  PREVIEW_PAGE_ROWS,
  type TextPreviewRequest,
  type TextPreviewResult,
} from "./largeTextProtocol";

async function openWorker(input: Omit<Extract<TextPreviewRequest, { type: "open" }>, "type">) {
  const worker = new EventTarget();
  let resolvePage = (_rows: string[][]) => {};
  let rejectPage = (_error: Error) => {};
  let pageIndex = 0;
  let complete = false;
  let columns = 0;
  let resolveLoaded = () => {};
  let rejectLoaded = (_error: Error) => {};
  const loaded = new Promise<void>((resolve, reject) => {
    resolveLoaded = resolve;
    rejectLoaded = reject;
  });
  vi.stubGlobal(
    "self",
    Object.assign(worker, {
      postMessage: (result: TextPreviewResult) => {
        if (result.type === "error") {
          const error = Object.assign(new Error(result.message), { code: result.code });
          rejectLoaded(error);
          rejectPage(error);
        }
        if (result.type === "meta") {
          complete = result.complete;
          columns = result.columns;
        }
        if (result.type === "page") {
          if (complete) resolveLoaded();
          if (result.index === pageIndex) resolvePage(result.rows);
        }
      },
    }),
  );
  vi.resetModules();
  await import("./largeText.worker");
  worker.dispatchEvent(new MessageEvent("message", { data: { type: "open", ...input } }));
  await loaded;
  return Object.assign(
    (index: number) =>
      new Promise<string[][]>((resolve, reject) => {
        pageIndex = index;
        resolvePage = resolve;
        rejectPage = reject;
        worker.dispatchEvent(new MessageEvent("message", { data: { type: "page", index } }));
      }),
    { columns },
  );
}

it.each([
  ["without a file BOM", `${"a\tb\n".repeat(PREVIEW_PAGE_ROWS)}\uFEFF"kept"\tlast\n`],
  [
    "with a file BOM",
    `\uFEFF"header"\tvalue\n${"a\tb\n".repeat(PREVIEW_PAGE_ROWS - 1)}\uFEFF"kept"\tlast\n`,
  ],
])("pages a TSV %s the same way as parsing it whole", async (_name, text) => {
  try {
    const expected = parseDelimitedPreview(text, "\t").rows;
    const page = await openWorker({ text, delimiter: "\t" });
    expect(await page(0)).toEqual(expected.slice(0, PREVIEW_PAGE_ROWS));
    expect(await page(1)).toEqual([['\uFEFF"kept"', "last"]]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("detects a semicolon CSV streamed with quotes and line breaks across chunks", async () => {
  const parts = [
    "\uFEFF\r",
    "\n\r",
    "\nName, full;Role\r",
    '\nDoe, Jane;Engineer\r\n\r\nPri"nce;"Writer\r\nand "',
    '"artist"""\r\n""',
  ];
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
  vi.stubGlobal("fetch", async () => new Response(body));
  try {
    const page = await openWorker({ src: "/people.csv", delimiter: "," });
    expect(await page(0)).toEqual([
      ["Name, full", "Role"],
      ["Doe, Jane", "Engineer"],
      [""],
      ['Pri"nce', 'Writer\r\nand "artist"'],
      [""],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("honors a sep=; directive after leading blank lines in a streamed CSV", async () => {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const part of ["\uFEFF\r\n", "\nsep=;\na,b,c\n1,2,3\n"])
        controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
  vi.stubGlobal("fetch", async () => new Response(body));
  try {
    const page = await openWorker({ src: "/sep.csv", delimiter: "," });
    expect(await page(0)).toEqual([["sep=", ""], ["a,b,c"], ["1,2,3"]]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("indexes UTF-16 CSV rows across split code units and checks the original download size", async () => {
  const text = "\uFEFF\uFEFFname,value\n" + "中文,内容\n".repeat(80);
  const utf16 = new Uint8Array(text.length * 2);
  const view = new DataView(utf16.buffer);
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i));
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(utf16.subarray(0, 1));
      controller.enqueue(utf16.subarray(1, 513));
      controller.enqueue(utf16.subarray(513));
      controller.close();
    },
  });
  vi.stubGlobal(
    "fetch",
    async () => new Response(body, { headers: { "Content-Length": String(utf16.length) } }),
  );
  try {
    const page = await openWorker({ src: "/utf16.csv", delimiter: "," });
    expect((await page(0))[0]).toEqual(["\uFEFFname", "value"]);
    expect((await page(2)).at(-1)).toEqual(["中文", "内容"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  ["unpaired surrogate", [0xff, 0xfe, 0, 0xdc]],
  ["incomplete final code unit", [0xfe, 0xff, 0]],
] as const)("reports a preview error for UTF-16 with an %s", async (_, bytes) => {
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array(bytes)));
  try {
    await expect(openWorker({ src: "/broken.txt", delimiter: null })).rejects.toThrow(
      "not UTF-8 text",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

const textBinarySamples = [
  ["control bytes", [65, 66, 1, 2, 3, 4, 5, 6]],
  ["short NUL prefix", [65, 0, 66, 0, 67, 68, 69, 70]],
] as const;

const chunkings = (bytes: ReadonlyArray<number>) => {
  const whole = new Uint8Array(bytes);
  return [
    ["whole", [whole]],
    ["single bytes", Array.from(whole, (byte) => new Uint8Array([byte]))],
    ...Array.from({ length: whole.length - 1 }, (_, index) => {
      const split = index + 1;
      return [`after ${split}`, [whole.slice(0, split), whole.slice(split)]] as const;
    }),
  ] as const;
};

it.each(
  textBinarySamples.flatMap(([name, bytes]) =>
    chunkings(bytes).map(([chunking, chunks]) => [`${name} (${chunking})`, chunks] as const),
  ),
)("classifies the initial sample as binary regardless of chunking: %s", async (_name, chunks) => {
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  vi.stubGlobal("fetch", async () => new Response(body));
  try {
    await expect(openWorker({ src: "/binary.bin", delimiter: null })).rejects.toMatchObject({
      code: "text-binary",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  ["two-byte UTF-8", [65, 66]],
  ["four-byte UTF-16LE without BOM", [65, 0, 66, 0]],
] as const)("previews a short valid %s input at EOF", async (_name, bytes) => {
  vi.stubGlobal("fetch", async () => new Response(new Uint8Array(bytes)));
  try {
    const page = await openWorker({ src: "/short.txt", delimiter: null });
    expect(await page(0)).toEqual([["AB"]]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  [1024 * 1024, ""],
  [1024 * 1024, "\n"],
  [1024 * 1024 + 1, ""],
  [1024 * 1024 + 1, "\n"],
])("limits a %i-byte TSV record ending with %j", async (length, terminator) => {
  try {
    const opened = openWorker({ text: "a".repeat(length) + terminator, delimiter: "\t" });
    if (length > 1024 * 1024) {
      await expect(opened).rejects.toThrow("A line or record exceeds the 1 MB preview limit.");
    } else {
      expect((await (await opened)(0))[0]?.[0]).toHaveLength(length);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);

it.each([
  [
    "a GBK CSV",
    ",",
    ["Name,Status\n", "Other,x\n".repeat(PREVIEW_PAGE_ROWS - 1), gbk, ",Done\n"],
    1,
    ["中文", "Done"],
  ],
  [
    "a GBK TSV whose first field looks like a partial BOM",
    "\t",
    ["\n", new Uint8Array([0xbb, 0xbf]), "\nx\n"],
    0,
    ["豢"],
  ],
] as const)(
  "pages %s the same way as a small GBK preview",
  async (_name, delimiter, parts, index, row) => {
    vi.stubGlobal("fetch", async () => new Response(new Blob([...parts])));
    try {
      const page = await openWorker({ src: "/export.csv", delimiter });
      expect((await page(index))[0]).toEqual(row);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("replaces a page sent as UTF-8 once a later chunk shows the file is GBK", async () => {
  let releaseLater = () => {};
  const later = new Promise<void>((resolve) => {
    releaseLater = resolve;
  });
  const body = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(
        new Uint8Array([...encoder.encode("a\n".repeat(PREVIEW_PAGE_ROWS)), 0xc2, 0xa9, 10]),
      );
      await later;
      controller.enqueue(new Uint8Array([...gbk, 10]));
      controller.close();
    },
  });
  vi.stubGlobal("fetch", async () => new Response(body));
  const worker = new EventTarget();
  const pageOne: string[][][] = [];
  let resolveDone = () => {};
  let rejectDone = (_error: Error) => {};
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  let complete = false;
  vi.stubGlobal(
    "self",
    Object.assign(worker, {
      postMessage: (result: TextPreviewResult) => {
        if (result.type === "error") rejectDone(new Error(result.message));
        if (result.type === "meta") {
          complete = result.complete;
          if (!complete && pageOne.length === 0)
            worker.dispatchEvent(new MessageEvent("message", { data: { type: "page", index: 1 } }));
        }
        if (result.type === "page" && result.index === 1) {
          pageOne.push(result.rows);
          releaseLater();
        }
        if (result.type === "page" && complete) resolveDone();
      },
    }),
  );
  try {
    vi.resetModules();
    await import("./largeText.worker");
    worker.dispatchEvent(
      new MessageEvent("message", { data: { type: "open", src: "/export.tsv", delimiter: null } }),
    );
    await done;
    expect(pageOne.at(-1)?.[0]).toEqual([
      new TextDecoder("gb18030").decode(new Uint8Array([0xc2, 0xa9])),
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("indexes quoted CSV transitions across split chunks and keeps NUL vs length precedence", async () => {
  const encoder = new TextEncoder();
  const stream = (parts: Uint8Array[]) =>
    new ReadableStream({
      start: (controller) => {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
  try {
    const parts = [
      `"${"h".repeat(512)}"\n`,
      '"a"',
      '"b","c"',
      ',"d""',
      '""","e,f"\n',
      '"line',
      '\n2",',
      '"end"\n',
    ];
    vi.stubGlobal(
      "fetch",
      async () => new Response(stream(parts.map((part) => encoder.encode(part)))),
    );
    const page = await openWorker({ src: "/q.csv", delimiter: "," });
    expect(page.columns).toBe(4);
    expect(await page(0)).toEqual([
      ["h".repeat(512)],
      ['a"b', "c", 'd""', "e,f"],
      ["line\n2", "end"],
    ]);
    for (const [offset, code] of [
      [10, "text-line-too-long"],
      [1, "text-binary"],
    ] as const) {
      const body = encoder.encode(`"${"x".repeat(1024 * 1024 + offset - 1)}\0"\n`);
      vi.stubGlobal("fetch", async () => new Response(stream([body])));
      const failure = await openWorker({ src: "/l.csv", delimiter: "," }).catch(
        (cause: unknown) => cause,
      );
      expect(failure).toMatchObject({ code });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("indexes unquoted delimited separator runs across chunks and keeps NUL vs length precedence", async () => {
  const encoder = new TextEncoder();
  const stream = (parts: Uint8Array[]) =>
    new ReadableStream({
      start: (controller) => {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
  try {
    const csvParts = ["\uFEFF\n\na,b,c", ",d\r\n", 'e"f,g', ',"h,i",', "j\n,,\n"];
    vi.stubGlobal(
      "fetch",
      async () => new Response(stream(csvParts.map((part) => encoder.encode(part)))),
    );
    const csv = await openWorker({ src: "/u.csv", delimiter: "," });
    expect(csv.columns).toBe(4);
    expect(await csv(0)).toEqual([
      ["a", "b", "c", "d"],
      ['e"f', "g", "h,i", "j"],
      ["", "", ""],
    ]);

    const tsvParts = ["\uFEFFa\tb", "\t\tc\n", "\t\t", 'd\t"e\tf"\n', 'x"y\tz\n'];
    vi.stubGlobal(
      "fetch",
      async () => new Response(stream(tsvParts.map((part) => encoder.encode(part)))),
    );
    const tsv = await openWorker({ src: "/u.tsv", delimiter: "\t" });
    expect(tsv.columns).toBe(4);
    expect(await tsv(0)).toEqual([
      ["a", "b", "", "c"],
      ["", "", "d", "e\tf"],
      ['x"y', "z"],
    ]);

    for (const [delimiter, sep] of [
      [",", ","],
      ["\t", "\t"],
    ] as const) {
      for (const [offset, code] of [
        [2, "text-line-too-long"],
        [1, "text-binary"],
      ] as const) {
        const body = encoder.encode(`${"x".repeat(1024 * 1024 + offset - 1)}${sep}\0\n`);
        vi.stubGlobal("fetch", async () => new Response(stream([body])));
        const failure = await openWorker({ src: "/u-limit", delimiter }).catch(
          (cause: unknown) => cause,
        );
        expect(failure).toMatchObject({ code });
      }
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reports a Windows-1252 CSV as not UTF-8 text", async () => {
  // Excel on Western Windows saves "Café" as 43 61 66 E9, which is neither UTF-8 nor GB18030.
  const bytes = new Uint8Array([...new TextEncoder().encode("Name,Place\nAnna,Caf"), 0xe9, 0x0a]);
  vi.stubGlobal("fetch", async () => new Response(new Blob([bytes])));
  try {
    await expect(openWorker({ src: "/export.csv", delimiter: "," })).rejects.toThrow(
      "not UTF-8 text",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
