import * as NodeModule from "node:module";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

const KERNEL32 = "t3-process-table-kernel32";
const TH32CS_SNAPPROCESS = 0x2;
const ERROR_NO_MORE_FILES = 18;
const PROCESS_ENTRY_SIZE = 568;
const EXE_FILE_OFFSET = 44;

const requireForFfi = NodeModule.createRequire(import.meta.url);

export interface WindowsProcessTableEntry {
  readonly pid: number;
  readonly ppid: number;
  readonly name: string;
}

export const NativeBinding = Context.Reference<typeof import("ffi-rs") | null>(
  "t3/process/windowsProcessTable/NativeBinding",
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

const exeFileName = (entry: Buffer): string => {
  let end = EXE_FILE_OFFSET;
  while (end + 1 < PROCESS_ENTRY_SIZE && entry.readUInt16LE(end) !== 0) end += 2;
  return entry.toString("utf16le", EXE_FILE_OFFSET, end);
};

const readNativeWindowsProcessTable = ({
  DataType,
  load,
}: typeof import("ffi-rs")): ReadonlyArray<WindowsProcessTableEntry> | null => {
  try {
    const snapshot = load({
      library: KERNEL32,
      funcName: "CreateToolhelp32Snapshot",
      retType: DataType.BigInt,
      paramsType: [DataType.U32, DataType.U32],
      paramsValue: [TH32CS_SNAPPROCESS, 0],
    }) as bigint;
    if (snapshot === 0n || snapshot === -1n || snapshot === 0xffffffffffffffffn) return null;
    try {
      const processes: Array<WindowsProcessTableEntry> = [];
      const entry = Buffer.alloc(PROCESS_ENTRY_SIZE);
      for (let funcName = "Process32FirstW"; ; funcName = "Process32NextW") {
        entry.writeUInt32LE(PROCESS_ENTRY_SIZE, 0);
        const { value, errnoCode } = load({
          library: KERNEL32,
          funcName,
          retType: DataType.I32,
          paramsType: [DataType.BigInt, DataType.U8Array],
          paramsValue: [snapshot, entry],
          errno: true,
        }) as { value: number; errnoCode: number };
        if (value === 0) {
          if (errnoCode !== ERROR_NO_MORE_FILES) return null;
          break;
        }
        const pid = entry.readUInt32LE(8);
        if (pid > 0) {
          processes.push({ pid, ppid: entry.readUInt32LE(32), name: exeFileName(entry) });
        }
      }
      return processes.length === 0 ? null : processes;
    } finally {
      load({
        library: KERNEL32,
        funcName: "CloseHandle",
        retType: DataType.I32,
        paramsType: [DataType.BigInt],
        paramsValue: [snapshot],
      });
    }
  } catch {
    return null;
  }
};

export const readWindowsProcessTableNative = Effect.fn("process.readWindowsProcessTableNative")(
  function* (): Effect.fn.Return<ReadonlyArray<WindowsProcessTableEntry> | null> {
    if ((yield* HostProcess.Platform) !== "win32") return null;
    const arch = yield* HostProcess.Architecture;
    if (arch !== "x64" && arch !== "arm64") return null;
    const native = yield* NativeBinding;
    if (native === null) return null;
    return yield* Effect.sync(() => readNativeWindowsProcessTable(native));
  },
);
