import * as NodeWS from "@effect/platform-node/NodeWS";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- FIFOs and a client outside this process's libuv pool.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Parks libuv workers in open().
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Builds FIFO paths outside Effect services.
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

// Pings over one plain and one compressed socket each time it reads a line.
const PING_CLIENT = `
import { WebSocket } from "@effect/platform-node/NodeWS";
const open = (perMessageDeflate) => new Promise((resolve, reject) => {
  const socket = new WebSocket(process.argv[1], { perMessageDeflate });
  socket.once("open", () => resolve(socket));
  socket.once("error", reject);
});
Promise.all([open(false), open(true)]).then((sockets) => {
  const ping = () => sockets.forEach((socket) => {
    socket.once("message", () => console.log(socket.extensions || "plain"));
    socket.send('{"_tag":"Ping"}');
  });
  process.stdin.on("data", ping);
  ping();
});
`;

it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "answers pings on compressed sockets while file reads block every libuv worker",
  () =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.promise(() => {
          const ready = Promise.withResolvers<NodeWS.WebSocketServer>();
          const server: NodeWS.WebSocketServer = new NodeWS.WebSocketServer(
            { port: 0, host: "127.0.0.1", perMessageDeflate: true },
            () => ready.resolve(server),
          );
          server.on("connection", (socket) => {
            socket.on("message", () => socket.send('{"_tag":"Pong"}'));
          });
          return ready.promise;
        }).pipe(
          Effect.map((server) => {
            const address = server.address();
            if (address === null || typeof address === "string")
              throw new Error("Expected a TCP address");
            return { server, url: `ws://127.0.0.1:${address.port}` };
          }),
        ),
        ({ server }) =>
          Effect.promise(() => {
            const closed = Promise.withResolvers<void>();
            for (const client of server.clients) client.terminate();
            server.close(() => closed.resolve());
            return closed.promise;
          }),
      );
      const client = yield* Effect.acquireRelease(
        Effect.sync(() =>
          NodeChildProcess.spawn(
            process.execPath,
            ["--input-type=module", "-e", PING_CLIENT, server.url],
            {
              cwd: import.meta.dirname,
              stdio: ["pipe", "pipe", "inherit"],
            },
          ),
        ),
        (child) => Effect.sync(() => child.kill()),
      );
      const pongs = yield* Queue.unbounded<string>();
      client.stdout.on("data", (chunk) =>
        Queue.offerAllUnsafe(pongs, String(chunk).trim().split("\n")),
      );
      const takePongs = Queue.takeN(pongs, 2).pipe(Effect.map((names) => names.toSorted()));
      assert.deepEqual(yield* takePongs, ["permessage-deflate", "plain"]);

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cox-ws-wedge-"));
          const fifos = Array.from({ length: 4 }, (_, index) => NodePath.join(dir, `${index}`));
          NodeChildProcess.execFileSync("mkfifo", fifos);
          for (const fifo of fifos) NodeFS.open(fifo, "r", () => {});
          return { dir, fifos };
        }),
        ({ dir, fifos }) =>
          Effect.sync(() => {
            // Opening read-write never blocks on Linux and releases the parked reader.
            for (const fifo of fifos) NodeFS.closeSync(NodeFS.openSync(fifo, "r+"));
            NodeFS.rmSync(dir, { recursive: true, force: true });
          }),
      );
      client.stdin.write("\n");
      const blocked = yield* takePongs.pipe(Effect.timeoutOption("2 seconds"));
      assert.deepEqual(Option.getOrUndefined(blocked), ["permessage-deflate", "plain"]);
    }).pipe(Effect.scoped),
);
