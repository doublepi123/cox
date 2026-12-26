import type { ScopedThreadRef } from "@t3tools/contracts";
import { createContext } from "react";
import { useRightPanelStore } from "../../rightPanelStore";

type FileLinkOpener = (threadRef: ScopedThreadRef, path: string, line: number | undefined) => void;

export const FileLinkOpenerContext = createContext<FileLinkOpener>((threadRef, path, line) =>
  useRightPanelStore.getState().openFile(threadRef, path, line),
);
