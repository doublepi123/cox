import { expect, it } from "vite-plus/test";
import { decodeImagePreview } from "./decodeImagePreview";

it("decodes a TIFF with one strip per row and rejects strips beyond its rows", async () => {
  // libtiff's default 8 KB strips hold one row of a 4K RGB image, so strips track height.
  const rows = 2049;
  const pixels = 122 + rows * 8;
  const bytes = new ArrayBuffer(pixels + rows);
  const view = new DataView(bytes);
  view.setUint16(0, 0x4949);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  const tags = [
    [256, 3, 1, 1],
    [257, 3, 1, rows],
    [258, 3, 1, 8],
    [259, 3, 1, 1],
    [262, 3, 1, 1],
    [273, 4, rows, 122],
    [277, 3, 1, 1],
    [278, 3, 1, 1],
    [279, 4, rows, 122 + rows * 4],
  ];
  view.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, count, value], index) => {
    const entry = 10 + index * 12;
    view.setUint16(entry, tag!, true);
    view.setUint16(entry + 2, type!, true);
    view.setUint32(entry + 4, count!, true);
    if (type === 3) view.setUint16(entry + 8, value!, true);
    else view.setUint32(entry + 8, value!, true);
  });
  for (let row = 0; row < rows; row++) {
    view.setUint32(122 + row * 4, pixels + row, true);
    view.setUint32(122 + (rows + row) * 4, 1, true);
  }
  for (const [rowsPerStrip, expected] of [
    [1, null],
    [2, "Unsupported TIFF strip layout."],
  ] as const) {
    view.setUint16(10 + 7 * 12 + 8, rowsPerStrip, true);
    const src = URL.createObjectURL(new Blob([bytes]));
    try {
      const decoded = decodeImagePreview(src, false, new AbortController().signal);
      if (expected) await expect(decoded).rejects.toThrow(expected);
      else {
        const bitmap = await createImageBitmap(await decoded);
        expect([bitmap.width, bitmap.height]).toEqual([1, rows]);
        bitmap.close();
      }
    } finally {
      URL.revokeObjectURL(src);
    }
  }
});

it("decodes a TIFF with a large ICC profile and still caps aliased metadata", async () => {
  // LUT-based ICC profiles often exceed 512 KiB; aliases of one profile retain one copy each.
  const profile = 550 * 1024;
  for (const [type, copies, expected] of [
    [7, 1, null],
    [7, 15, "This TIFF has too much or truncated metadata."],
    [2, 1, "This TIFF has too much or truncated metadata."],
  ] as const) {
    const tags = [
      [256, 3, 1, 1],
      [257, 3, 1, 1],
      [258, 3, 1, 8],
      [259, 3, 1, 1],
      [262, 3, 1, 1],
      [273, 4, 1, 0],
      [277, 3, 1, 1],
      [278, 3, 1, 1],
      [279, 4, 1, 1],
      ...Array.from({ length: copies }, (_, copy) => [34675 + copy, type, profile, 0]),
    ];
    const data = 14 + tags.length * 12;
    tags[5]![3] = data;
    for (const tag of tags.slice(9)) tag[3] = data + 1;
    const bytes = new ArrayBuffer(data + 1 + profile);
    const view = new DataView(bytes);
    view.setUint16(0, 0x4949);
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true);
    view.setUint16(8, tags.length, true);
    tags.forEach(([tag, type, count, value], index) => {
      const entry = 10 + index * 12;
      view.setUint16(entry, tag!, true);
      view.setUint16(entry + 2, type!, true);
      view.setUint32(entry + 4, count!, true);
      if (type === 3) view.setUint16(entry + 8, value!, true);
      else view.setUint32(entry + 8, value!, true);
    });
    const src = URL.createObjectURL(new Blob([bytes]));
    try {
      const decoded = decodeImagePreview(src, false, new AbortController().signal);
      if (expected) await expect(decoded).rejects.toThrow(expected);
      else {
        const bitmap = await createImageBitmap(await decoded);
        expect([bitmap.width, bitmap.height]).toEqual([1, 1]);
        bitmap.close();
      }
    } finally {
      URL.revokeObjectURL(src);
    }
  }
});
