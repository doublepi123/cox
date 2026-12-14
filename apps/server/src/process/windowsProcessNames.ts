import * as NodeModule from "node:module";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

const KERNEL32 = "t3-process-name-kernel32";
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const IMAGE_NAME_MAX_CHARS = 32_768;

const requireForFfi = NodeModule.createRequire(import.meta.url);

export const NativeBinding = Context.Reference<typeof import("ffi-rs") | null>(
  "t3/process/windowsProcessNames/NativeBinding",
  {
    defaultValue: () => {
      try {
        const loaded = requireForFfi("ffi-rs") as typeof import("ffi-rs");
        loaded.open({ library: KERNEL32, path: "kernel32.dll" });
        return loaded;
      } catch {
        return null;
      }
    },
  },
);

const readNativeWindowsProcessNames = (
  loaded: typeof import("ffi-rs"),
  pids: ReadonlyArray<number>,
): ReadonlyMap<number, string> => {
  const names = new Map<number, string>();
  try {
    const { DataType, load } = loaded;
    const imageBuf = Buffer.allocUnsafe(IMAGE_NAME_MAX_CHARS * 2);
    const sizeBuf = Buffer.allocUnsafe(4);
    for (const pid of pids) {
      const handle = load({
        library: KERNEL32,
        funcName: "OpenProcess",
        retType: DataType.BigInt,
        paramsType: [DataType.U32, DataType.I32, DataType.U32],
        paramsValue: [PROCESS_QUERY_LIMITED_INFORMATION, 0, pid],
      }) as bigint;
      if (handle === 0n) continue;
      try {
        sizeBuf.writeUInt32LE(IMAGE_NAME_MAX_CHARS, 0);
        const ok = load({
          library: KERNEL32,
          funcName: "QueryFullProcessImageNameW",
          retType: DataType.I32,
          paramsType: [DataType.BigInt, DataType.U32, DataType.U8Array, DataType.U8Array],
          paramsValue: [handle, 0, imageBuf, sizeBuf],
        }) as number;
        const length = sizeBuf.readUInt32LE(0);
        if (ok === 0 || length === 0 || length > IMAGE_NAME_MAX_CHARS) continue;
        const name = imageBuf
          .toString("utf16le", 0, length * 2)
          .replace(/^.*[\\/]/, "")
          .replace(/\.exe$/i, "");
        if (name.length > 0) names.set(pid, name);
      } finally {
        load({
          library: KERNEL32,
          funcName: "CloseHandle",
          retType: DataType.I32,
          paramsType: [DataType.BigInt],
          paramsValue: [handle],
        });
      }
    }
  } catch {
    return names;
  }
  return names;
};

export const readWindowsProcessNamesNative = Effect.fn("process.readWindowsProcessNamesNative")(
  function* (pids: ReadonlyArray<number>): Effect.fn.Return<ReadonlyMap<number, string>> {
    if (pids.length === 0) return new Map();
    if ((yield* HostProcess.Platform) !== "win32") return new Map();
    const arch = yield* HostProcess.Architecture;
    if (arch !== "x64" && arch !== "arm64") return new Map();
    const binding = yield* NativeBinding;
    if (binding === null) return new Map();
    return yield* Effect.sync(() => readNativeWindowsProcessNames(binding, pids));
  },
);
