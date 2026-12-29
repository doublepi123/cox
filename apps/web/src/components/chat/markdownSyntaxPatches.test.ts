import { expect, it } from "vite-plus/test";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const processor = unified().use(remarkParse).use(remarkGfm);

it("parses a long GFM table with every row intact", () => {
  const rows = Array.from({ length: 20_000 }, (_, index) => `| row-${index} | ${index} |`).join(
    "\n",
  );
  const tree = processor.parse(`| name | value |\n| --- | --- |\n${rows}`);
  const table = tree.children[0] as {
    type: string;
    children: Array<{ children: Array<{ children: Array<{ type: string; value?: string }> }> }>;
  };
  expect(table.type).toBe("table");
  expect(table.children).toHaveLength(20_001);
  expect(table.children.at(-1)?.children[0]?.children[0]).toMatchObject({
    type: "text",
    value: "row-19999",
  });
});

it("parses many words after an unclosed bracket without quadratic rescanning", () => {
  const tree = processor.parse(`[${"word ".repeat(50_000)}`);
  expect(tree.type).toBe("root");
  expect(tree.children[0]?.type).toBe("paragraph");
});
