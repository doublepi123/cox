// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import { expect, it } from "vite-plus/test";
import { constrainWordColumns, type WordSectionLayout } from "./word-columns";

it("supplies explicit columns for justified equal-width multi-column sections", () => {
  const properties = { pageWidth: 12240, columnCount: 2, columnSpace: 720, equalWidth: true };
  const sections: WordSectionLayout[] = [{ properties }];

  constrainWordColumns(sections);

  expect(sections[0]?.properties).toEqual({
    pageWidth: 12240,
    columnCount: 2,
    columnSpace: 720,
    equalWidth: false,
    columns: [],
  });
  expect(properties).toMatchObject({ equalWidth: true });
});

it("also adapts multi-column sections whose equalWidth is omitted", () => {
  const sections: WordSectionLayout[] = [
    { properties: { columnCount: 3 } },
    { properties: { columnCount: 2 } },
  ];

  constrainWordColumns(sections);

  expect(sections.map((section) => section.properties)).toEqual([
    { columnCount: 3, equalWidth: false, columns: [] },
    { columnCount: 2, equalWidth: false, columns: [] },
  ]);
});

it("leaves single-column and unset-column sections unchanged", () => {
  const single = { columnCount: 1, equalWidth: true };
  const unset = { columns: [{ width: 2000 }] };
  const sections: WordSectionLayout[] = [{ properties: single }, { properties: unset }];
  const before = sections.map((section) => section.properties);

  constrainWordColumns(sections);

  expect(sections[0]?.properties).toBe(before[0]);
  expect(sections[1]?.properties).toBe(before[1]);
  expect(sections.map((section) => section.properties)).toEqual([
    { columnCount: 1, equalWidth: true },
    { columns: [{ width: 2000 }] },
  ]);
});

it("preserves explicit unequal column widths", () => {
  const properties = {
    columnCount: 2,
    equalWidth: false,
    columns: [
      { width: 4200, space: 720 },
      { width: 6600, space: 0 },
    ],
  };
  const sections: WordSectionLayout[] = [{ properties }];

  constrainWordColumns(sections);

  expect(sections[0]?.properties).toBe(properties);
  expect(sections[0]?.properties).toEqual(properties);
});

it("adapts only the matching sections in a mixed document", () => {
  const sections: WordSectionLayout[] = [
    { properties: { columnCount: 1, equalWidth: true } },
    {
      properties: {
        pageWidth: 12240,
        columnCount: 2,
        equalWidth: false,
        columns: [{ width: 2400 }],
      },
    },
    { properties: { pageWidth: 12240, columnCount: 2 } },
  ];

  constrainWordColumns(sections);

  expect(sections.map((section) => section.properties)).toEqual([
    { columnCount: 1, equalWidth: true },
    { pageWidth: 12240, columnCount: 2, equalWidth: false, columns: [{ width: 2400 }] },
    { pageWidth: 12240, columnCount: 2, equalWidth: false, columns: [] },
  ]);
});
