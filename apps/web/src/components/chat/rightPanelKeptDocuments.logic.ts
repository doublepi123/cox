import { officePreviewKind } from "@t3tools/shared/filePreview";

import type { RightPanelSurface } from "../../rightPanelStore";

type FileSurface = Extract<RightPanelSurface, { kind: "file" }>;

const KEPT_DOCUMENT_LIMIT = 3;

export function isOfficeDocumentSurface(surface: RightPanelSurface): surface is FileSurface {
  if (surface.kind !== "file") return false;
  return (
    officePreviewKind(
      surface.attachment
        ? { name: surface.attachment.name, mimeType: surface.attachment.mimeType }
        : { name: surface.relativePath },
    ) !== null
  );
}

export function keptDocumentSurfaceIds(
  previous: ReadonlyArray<string>,
  surfaces: ReadonlyArray<RightPanelSurface>,
  activeSurfaceId: string | null,
): ReadonlyArray<string> {
  const open = new Map<string, RightPanelSurface>(surfaces.map((surface) => [surface.id, surface]));
  const active = activeSurfaceId === null ? undefined : open.get(activeSurfaceId);
  const kept = previous.filter((id) => {
    const surface = open.get(id);
    return surface !== undefined && isOfficeDocumentSurface(surface) && id !== active?.id;
  });
  const next = (active && isOfficeDocumentSurface(active) ? [active.id, ...kept] : kept).slice(
    0,
    KEPT_DOCUMENT_LIMIT,
  );
  return next.length === previous.length && next.every((id, index) => id === previous[index])
    ? previous
    : next;
}
