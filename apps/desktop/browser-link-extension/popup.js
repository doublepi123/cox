const get = (id) => document.getElementById(id);
let request = null;
let running = false;
const approvalWindow = location.hash === "#approval";
const allowedFiles = ".pdf,.png,.jpeg,.jpg,.webp,.gif,.txt,.csv";
get("file").accept = allowedFiles;

function render(result) {
  get("status").textContent = result.origin
    ? "Shared: " + result.origin
    : result.paired
      ? "Paired; no tab shared"
      : "Not paired";
  get("pair").hidden = approvalWindow || result.paired;
  get("sharing").hidden = approvalWindow || !result.paired;
  get("unshare").hidden = !result.origin;
  get("openApproval").hidden = approvalWindow || !result.request;
  get("target").hidden = !approvalWindow || !result.request;
  get("upload").hidden = !approvalWindow || result.request?.operation !== "upload";
  get("acceptClick").hidden = !approvalWindow || result.request?.operation !== "click";
  get("decline").hidden = !approvalWindow || !result.request;
  if (request?.id !== result.request?.id) get("file").value = "";
  request = result.request;
  if (request) {
    const name = "“" + request.name + "”";
    get("target").textContent =
      request.operation === "upload"
        ? "Send a file to " + result.origin + " in the field labelled " + name + " by the webpage."
        : "Allow Cox to click the control labelled " +
          name +
          " by the webpage on " +
          result.origin +
          "? This may submit a form or make a change.";
  }
}

async function perform(kind, data) {
  if (running) return;
  running = true;
  if (kind !== "status") get("error").textContent = "";
  try {
    const result = await chrome.runtime.sendMessage({ kind, ...data });
    if (!result || result.error) throw new Error(result?.error ?? "Chrome link is not available.");
    render(result);
  } catch (error) {
    get("error").textContent = error.message;
  } finally {
    running = false;
  }
}

get("pair").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!event.isTrusted) return;
  const code = get("code").value.trim();
  get("code").value = "";
  void perform("pair", { endpoint: get("endpoint").value.trim(), code });
});
for (const id of ["share", "unshare", "reset", "openApproval"]) {
  get(id).addEventListener("click", (event) => {
    if (event.isTrusted) void perform(id);
  });
}
for (const id of ["acceptClick", "decline"]) {
  get(id).addEventListener("click", (event) => {
    if (event.isTrusted && request) void perform(id, { id: request.id });
  });
}
get("upload").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!event.isTrusted || !request) return;
  const selected = get("file").files[0];
  if (!selected || selected.size > 4 * 1024 * 1024) {
    get("error").textContent = "Choose one supported file of at most 4 MB.";
    return;
  }
  const id = request.id;
  get("file").value = "";
  try {
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Unable to read the selected file."));
      reader.onload = () => resolve(reader.result.split(",", 2)[1]);
      reader.readAsDataURL(selected);
    });
    void perform("selection", { id, file: { name: selected.name, type: selected.type, data } });
  } catch (error) {
    get("error").textContent = error.message;
  }
});
void perform("status");
setInterval(() => void perform("status"), 750);
