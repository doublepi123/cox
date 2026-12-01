import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { ISOLATED_COMPUTER_TASK_HANDOFF } from "../apps/server/src/orchestration-v2/computerTaskContext.ts";

const task = [
  "Goal: open the preview for the current form; do not submit it.",
  "Relevant fields: display name Ada; theme Forest.",
  "Completed: the form is open and display name and theme are filled.",
  "Latest interface: Preview is enabled; Submit is a separate action.",
].join("\n");
const common = { role: "system", content: "Use the same synthetic computer tool catalog." };
const history = Array.from({ length: 48 }, (_, index) => ({
  role: index % 2 === 0 ? "user" : "assistant",
  content:
    `Earlier conversation ${index}: ` + "Unrelated earlier work in the main chat. ".repeat(72),
}));
const bodies = {
  full: JSON.stringify({ messages: [common, ...history, { role: "user", content: task }] }),
  scoped: JSON.stringify({
    messages: [
      common,
      { role: "user", content: ISOLATED_COMPUTER_TASK_HANDOFF + "\n\nUser message:\n" + task },
    ],
  }),
};
const token = JSON.stringify({ choices: [{ delta: { content: "Preview" } }] });
const server = createServer(async (request, response) => {
  try {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(body).toString("utf8"));
    if (messages.at(-1)?.content?.endsWith(task) !== true) {
      response.writeHead(400).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${token}\n\ndata: [DONE]\n\n`);
  } catch {
    response.writeHead(400).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${server.address().port}`;
const samples = { full: [], scoped: [] };

async function firstContent(body) {
  const start = performance.now();
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
  assert(response.ok);
  const decoder = new TextDecoder();
  let buffered = "";
  let elapsed;
  for await (const chunk of response.body) {
    buffered += decoder.decode(chunk, { stream: true });
    const firstLineEnd = buffered.indexOf("\n");
    if (elapsed === undefined && firstLineEnd !== -1) {
      assert.equal(buffered.slice(0, firstLineEnd), `data: ${token}`);
      elapsed = performance.now() - start;
    }
  }
  assert.notEqual(elapsed, undefined);
  return elapsed;
}

try {
  for (let pair = -10; pair < 60; pair++) {
    for (const mode of pair % 2 === 0 ? ["full", "scoped"] : ["scoped", "full"]) {
      const result = await firstContent(bodies[mode]);
      if (pair >= 0) samples[mode].push(result);
    }
  }
  for (const mode of ["full", "scoped"]) {
    const sorted = samples[mode].toSorted((a, b) => a - b);
    const p = (percentile) => sorted[Math.ceil(percentile * sorted.length) - 1].toFixed(3);
    console.log(
      `${mode}: ${Buffer.byteLength(bodies[mode])} request bytes, ${sorted.length} runs, median ${p(0.5)} ms, p95 ${p(0.95)} ms`,
    );
  }
  console.log("Loopback framing/transport only; not live-model or desktop end-to-end TTFT.");
} finally {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
