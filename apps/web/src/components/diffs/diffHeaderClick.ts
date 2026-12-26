import { isElementOfAnyWindow } from "~/lib/ownerWindow";

export function getDiffHeaderClickAction(event: MouseEvent) {
  const path = event.composedPath().filter(isElementOfAnyWindow);
  if (path.some((node) => node.matches("button, a"))) return null;
  const filePath = path.find((node) => node.hasAttribute("data-title"))?.textContent;
  if (filePath) return { type: "open" as const, filePath };
  const header = path.find((node) => node.hasAttribute("data-diffs-header"));
  const fileKey = header ? getDiffHeaderFileKey(header) : null;
  return fileKey ? { type: "toggle" as const, fileKey } : null;
}

export function getDiffHeaderFileKey(header: Element): string | null {
  const root = header.getRootNode();
  const view = header.ownerDocument.defaultView;
  return view && root instanceof view.ShadowRoot
    ? (root.host.querySelector("[data-diff-file-key]")?.getAttribute("data-diff-file-key") ?? null)
    : null;
}
