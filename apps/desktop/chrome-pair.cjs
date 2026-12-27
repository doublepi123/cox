// Single Chrome Native Messaging request. No URLs, paths or commands from the caller.
const { connect } = require("node:net");
if (process.argv[3] !== "chrome-extension://eoiilhchjnbhafmfkgbejigahafenakd/") process.exit(1);
setTimeout(() => process.exit(1), 3000).unref();
let frame = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  if (frame.length + chunk.length > 260) process.exit(1);
  frame = Buffer.concat([frame, chunk]);
  if (frame.length < 4) return;
  const size = frame.readUInt32LE();
  if (size > 256 || frame.length > size + 4) process.exit(1);
  if (frame.length < size + 4) return;
  process.stdin.pause();
  if (JSON.parse(frame.subarray(4).toString()).action !== "pair") process.exit(1);
  const client = connect(process.argv[2]);
  let body = "";
  client.setEncoding("utf8");
  client.on("data", (data) => {
    body += data;
    if (body.length > 512) process.exit(1);
  });
  client.on("error", () => process.exit(1));
  client.on("end", () => {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(Buffer.byteLength(body));
    process.stdout.write(Buffer.concat([header, Buffer.from(body)]), () => process.exit(0));
  });
});
