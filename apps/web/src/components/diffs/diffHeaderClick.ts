export function getDiffHeaderFileKey(header: HTMLElement): string | null {
  const root = header.getRootNode();
  return root instanceof ShadowRoot
    ? (root.host.querySelector("[data-diff-file-key]")?.getAttribute("data-diff-file-key") ?? null)
    : null;
}
