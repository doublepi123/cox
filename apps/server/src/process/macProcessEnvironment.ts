import * as NodeModule from "node:module";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

const LIB_SYSTEM = "t3-macos-process-environment";
const CTL_KERN = 1;
const KERN_PROCARGS2 = 49;
const ARG_MAX_BYTES = 1024 * 1024;

const requireForFfi = NodeModule.createRequire(import.meta.url);

export const NativeBinding = Context.Reference<Pick<
  typeof import("ffi-rs"),
  "DataType" | "load"
> | null>("cox/process/macProcessEnvironment/NativeBinding", {
  defaultValue: () => {
    try {
      const loaded = requireForFfi("ffi-rs") as typeof import("ffi-rs");
      loaded.open({ library: LIB_SYSTEM, path: "/usr/lib/libSystem.B.dylib" });
      return loaded;
    } catch {
      return null;
    }
  },
});

const readCString = (
  bytes: Buffer,
  start: number,
): { readonly value: string; readonly next: number } | null => {
  const end = bytes.indexOf(0, start);
  if (end < 0) return null;
  return { value: bytes.toString("utf8", start, end), next: end + 1 };
};

/** Parses KERN_PROCARGS2 and returns only the NUL-separated launch environment, or null if malformed. */
export const parseMacProcessEnvironment = (bytes: Buffer): string | null => {
  if (bytes.byteLength < 4) return null;
  const argc = bytes.readInt32LE(0);
  if (argc < 0 || argc > ARG_MAX_BYTES) return null;
  let offset = 4;
  const executable = readCString(bytes, offset);
  if (executable === null) return null;
  offset = executable.next;
  while (offset < bytes.byteLength && bytes[offset] === 0) offset += 1;
  if (argc > 0 && offset >= bytes.byteLength) return null;
  for (let index = 0; index < argc; index += 1) {
    const argument = readCString(bytes, offset);
    if (argument === null) return null;
    offset = argument.next;
  }
  const rest = bytes.subarray(offset);
  if (rest.byteLength === 0) return "";
  if (rest[rest.byteLength - 1] !== 0) return null;
  return rest
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry.length > 0)
    .join("\0");
};

export const readMacProcessEnvironments = Effect.fn("process.readMacProcessEnvironments")(
  function* (pids: ReadonlyArray<number>) {
    const processes = new Map<number, string>();
    if (pids.length === 0) return processes;
    const binding = yield* NativeBinding;
    if (binding === null) return processes;
    yield* Effect.sync(() => {
      try {
        const { DataType, load } = binding;
        const output = Buffer.allocUnsafe(ARG_MAX_BYTES);
        const size = Buffer.alloc(8);
        const mib = Buffer.alloc(12);
        mib.writeInt32LE(CTL_KERN, 0);
        mib.writeInt32LE(KERN_PROCARGS2, 4);
        for (const pid of pids) {
          mib.writeInt32LE(pid, 8);
          size.writeBigUInt64LE(BigInt(output.byteLength));
          const result = load({
            library: LIB_SYSTEM,
            funcName: "sysctl",
            retType: DataType.I32,
            paramsType: [
              DataType.U8Array,
              DataType.U32,
              DataType.U8Array,
              DataType.U8Array,
              DataType.BigInt,
              DataType.BigInt,
            ],
            paramsValue: [mib, 3, output, size, 0n, 0n],
          });
          if (result !== 0) continue;
          const byteLength = Number(size.readBigUInt64LE());
          if (!Number.isSafeInteger(byteLength) || byteLength < 4 || byteLength > output.byteLength)
            continue;
          const environment = parseMacProcessEnvironment(output.subarray(0, byteLength));
          if (environment !== null) processes.set(pid, environment);
        }
      } catch {
        // Processes read before the failure are kept.
      }
    });
    return processes;
  },
);
