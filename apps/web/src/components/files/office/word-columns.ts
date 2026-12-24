// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type { SectionProperties } from "@betteroffice/docx/types/content";

export type WordSectionLayout = { properties: SectionProperties };

export function constrainWordColumns(sections: WordSectionLayout[]) {
  // BetterOffice 0.7.1 justifies equal columns across the page. Its per-column path divides the available width
  // evenly when no individual widths are supplied; Word ignores any listed beside equal columns.
  for (const section of sections) {
    const { columnCount, equalWidth } = section.properties;

    if ((columnCount ?? 1) > 1 && equalWidth !== false)
      section.properties = { ...section.properties, equalWidth: false, columns: [] };
  }
}
