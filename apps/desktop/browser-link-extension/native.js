// Only a new extension context sees sendNativeMessage immediately after a grant.
// The worker checks the sender and its single-use request before accepting a reply.
void (async () => {
  const nonce = location.hash.slice(1);
  if (!nonce || !(await chrome.runtime.sendMessage({ action: "nativeReady", nonce }))) return;
  const offer = await chrome.runtime
    .sendNativeMessage("dev.cox.linked_browser", { action: "pair" })
    .catch(() => null);
  await chrome.runtime.sendMessage({ action: "nativeOffer", nonce, offer });
})()
  .catch(() => {})
  .finally(() => window.close());
