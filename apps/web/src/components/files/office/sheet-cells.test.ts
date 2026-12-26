import { describe, expect, it } from "vite-plus/test";

import { selectionAt } from "@betteroffice/xlsx/headless";

import { extendSelection, isSignedNumberDisplay, lastCell, selectCell } from "./sheet-cells";

it("copies signed numbers as numbers unless their text could run as a formula", () => {
  const numbers = [
    "-12.50",
    "-€.50",
    "-1 234,50 €",
    "-50 %",
    "-1.2E5",
    "+1.5e+3",
    "-1.E5",
    "-5 kg",
    "-1'234.50",
    "-1٬234٫50",
  ];
  const formulas = [
    "=1+1",
    "+1+1",
    "-A1",
    "-$E1",
    "+Budget",
    "- Budget",
    "-1-SUM(1)",
    "-1!A1",
    "-1'2'!A1",
    "-1'A",
  ];
  expect([...numbers, ...formulas].filter(isSignedNumberDisplay)).toEqual(numbers);
});

describe("selectCell", () => {
  const b2c2 = { top: 1, bottom: 1, left: 1, right: 2 };
  const none = { rows: [], columns: [] };

  it("selects the merged cell's first visible cell, or the nearest visible cell past a hidden one", () => {
    expect(selectCell({ row: 1, col: 2 }, [b2c2], none)).toEqual(selectionAt({ row: 1, col: 1 }));
    expect(
      selectCell({ row: 1, col: 2 }, [b2c2], { rows: [], columns: [{ start: 1, end: 1 }] }),
    ).toEqual(selectionAt({ row: 1, col: 2 }));
    expect(
      selectCell({ row: 2, col: 1 }, [{ top: 1, bottom: 2, left: 1, right: 1 }], {
        rows: [{ start: 1, end: 1 }],
        columns: [],
      }),
    ).toEqual(selectionAt({ row: 2, col: 1 }));
    expect(
      selectCell({ row: 1, col: 1 }, [b2c2], { rows: [], columns: [{ start: 1, end: 1 }] }),
    ).toEqual(selectionAt({ row: 1, col: 2 }));
    expect(
      selectCell({ row: 1, col: 1 }, [{ top: 1, bottom: 3, left: 1, right: 1 }], {
        rows: [{ start: 1, end: 2 }],
        columns: [],
      }),
    ).toEqual(selectionAt({ row: 3, col: 1 }));
    expect(
      selectCell({ row: 1, col: 1 }, [b2c2], { rows: [], columns: [{ start: 1, end: 2 }] }),
    ).toEqual(selectionAt({ row: 1, col: 3 }));
    expect(
      selectCell({ row: 0, col: 0 }, [{ top: 0, bottom: 1, left: 0, right: 0 }], {
        rows: [],
        columns: [{ start: 0, end: 0 }],
      }),
    ).toEqual(selectionAt({ row: 0, col: 1 }));
    expect(
      selectCell({ row: 1, col: lastCell.col }, [], {
        rows: [],
        columns: [{ start: lastCell.col - 1, end: lastCell.col }],
      }),
    ).toEqual(selectionAt({ row: 1, col: lastCell.col - 2 }));
    expect(
      selectCell({ row: 0, col: 0 }, [], { rows: [{ start: 0, end: lastCell.row }], columns: [] }),
    ).toEqual(selectionAt({ row: 0, col: 0 }));
    expect(selectCell({ row: 2, col: 2 }, [b2c2], none)).toEqual(selectionAt({ row: 2, col: 2 }));
    expect(selectCell({ row: 2, col: 2 }, [], none)).toEqual(selectionAt({ row: 2, col: 2 }));
  });

  it("resolves the merged cell reached after stepping off hidden rows or columns", () => {
    const c5e5 = { top: 4, bottom: 4, left: 2, right: 4 };
    const rows3to4 = { rows: [{ start: 2, end: 3 }], columns: [] };
    expect(selectCell({ row: 2, col: 3 }, [c5e5], rows3to4)).toEqual(
      selectionAt({ row: 4, col: 2 }),
    );
    expect(
      selectCell({ row: 2, col: 3 }, [{ top: 2, bottom: 3, left: 3, right: 4 }, c5e5], rows3to4),
    ).toEqual(selectionAt({ row: 4, col: 2 }));
    expect(
      selectCell(
        { row: lastCell.row, col: 3 },
        [{ top: lastCell.row - 3, bottom: lastCell.row - 2, left: 2, right: 4 }],
        { rows: [{ start: lastCell.row - 1, end: lastCell.row }], columns: [] },
      ),
    ).toEqual(selectionAt({ row: lastCell.row - 3, col: 2 }));
  });
});

describe("extendSelection", () => {
  it("keeps a drag or Shift+click inside one merged cell as that cell", () => {
    const b1 = selectionAt({ row: 0, col: 1 });
    const b1d1 = [{ top: 0, left: 1, bottom: 0, right: 3 }];
    expect(extendSelection(b1, { row: 0, col: 2 }, b1d1)).toEqual(b1);
    expect(extendSelection(b1, { row: 0, col: 4 }, b1d1)).toEqual({
      anchor: { row: 0, col: 1 },
      focus: { row: 0, col: 4 },
    });
  });
});
