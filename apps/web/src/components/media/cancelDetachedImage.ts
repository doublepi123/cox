export function cancelDetachedImage(image: HTMLImageElement | null) {
  if (!image) return;
  return () => {
    if (image.complete) return;
    queueMicrotask(() => {
      if (!image.isConnected) image.removeAttribute("src");
    });
  };
}
