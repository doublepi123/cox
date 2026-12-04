import { useTranslation } from "../../i18n";
import { FilePasswordPrompt } from "./FilePasswordPrompt";
import { useStableCallback } from "~/hooks/useStableCallback";
/* oxlint-disable react/no-array-index-key -- Spreadsheet rows and columns retain their source positions. */
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { lazy, Suspense, useContext, useEffect, useRef, useState } from "react";

import VirtualTablePreview from "./VirtualTablePreview";
import { PreviewPositionKey } from "./previewPosition";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import { FileSurfaceAction, FileSurfaceLoading, FileSurfaceNotice } from "./fileSurfaceChrome";
import { OFFICE_PREVIEW_MAX_BYTES, type OfficeWorkerResult } from "./officePreviewProtocol";

const EpubViewer = lazy(() => import("./EpubViewer"));
const DocumentPages = lazy(() => import("./DocumentPages"));
const NotebookPreview = lazy(() => import("./NotebookPreview"));

type Workbook = Extract<OfficeWorkerResult, { type: "ods" }>;

const OpenXmlOfficeViewer = lazy(() => import("./OpenXmlOfficeViewer"));

async function readOfficeFile(src: string, signal: AbortSignal) {
  const response = await fetch(src, { signal });
  if (!response.ok) throw new Error("The file could not be loaded. Close it and try again.");
  if (Number(response.headers.get("content-length")) > OFFICE_PREVIEW_MAX_BYTES)
    throw new Error("Preview limited to files under 50 MB.");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The file is unavailable.");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > OFFICE_PREVIEW_MAX_BYTES) throw new Error("Preview limited to files under 50 MB.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return new Blob(chunks).arrayBuffer();
}

export default function OfficeViewer(props: {
  readonly src: string;
  readonly name: string;
  readonly kind: OfficePreviewKind;
  readonly sizeBytes?: number;
}) {
  if (props.kind === "docx" || props.kind === "xlsx" || props.kind === "pptx")
    return (
      <Suspense fallback={<FileSurfaceLoading />}>
        <OpenXmlOfficeViewer {...props} kind={props.kind} />
      </Suspense>
    );
  return <ExtendedOfficeViewer {...props} />;
}

function ExtendedOfficeViewer(props: {
  readonly src: string;
  readonly name: string;
  readonly kind: OfficePreviewKind;
  readonly sizeBytes?: number;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [incorrectPassword, setIncorrectPassword] = useState<boolean | null>(null);
  const [sheetPages, setSheetPages] = useState(new Map<string, string[][]>());
  const pendingPages = useRef(new Set<string>());
  const [previewDocument, setDocument] = useState<Extract<
    OfficeWorkerResult,
    { type: "document" }
  > | null>(null);
  const [notebook, setNotebook] = useState<Extract<
    OfficeWorkerResult,
    { type: "notebook" }
  > | null>(null);
  const [epub, setEpub] = useState<Extract<OfficeWorkerResult, { type: "epub" }> | null>(null);
  const [epubPage, setEpubPage] = useState<Extract<
    OfficeWorkerResult,
    { type: "epub-page" }
  > | null>(null);
  const [workbook, setWorkbook] = useState<Workbook | null>(null);
  const [sheetCopy, setSheetCopy] = useState<Extract<
    OfficeWorkerResult,
    { type: "sheet-copy" }
  > | null>(null);
  const [count, setCount] = useState(0);
  const [fileSize, setFileSize] = useState(props.sizeBytes);
  const [page, setPage] = useState(0);
  const filePositionKey = useContext(PreviewPositionKey);
  const workerRef = useRef<Worker | null>(null);
  const submitPassword = useRef<((password: string) => void) | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the Office fetch, preparation worker, and timeout for this source and release them on cleanup.
  useEffect(() => {
    const controller = new AbortController();
    if ((props.sizeBytes ?? 0) > OFFICE_PREVIEW_MAX_BYTES) {
      // oxlint-disable-next-line react/set-state-in-effect -- The file metadata can reject the preview before loading bytes or engines.
      setError("Preview limited to files under 50 MB.");
      return;
    }
    const worker = new Worker(new URL("./officePreview.worker.ts", import.meta.url), {
      type: "module",
    });
    workerRef.current = worker;
    const fail = (message: string) => {
      if (!controller.signal.aborted) setError(message);
      controller.abort();
      worker.terminate();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
    const startTimeout = () =>
      setTimeout(
        () => fail("This document took too long to preview. Open it in another app."),
        30_000,
      );
    timerRef.current = startTimeout();
    submitPassword.current = (password) => {
      timerRef.current = startTimeout();
      worker.postMessage({ type: "unlock", password }, []);
    };
    worker.addEventListener("error", () =>
      fail("Could not load the Office viewer. Close the file and try again."),
    );
    worker.addEventListener("message", (event: MessageEvent<OfficeWorkerResult>) => {
      if (controller.signal.aborted) return;
      const result = event.data;
      if (result.type === "password") {
        if (timerRef.current) clearTimeout(timerRef.current);
        setIncorrectPassword(result.incorrect);
      } else if (result.type === "error") fail(result.message);
      else if (result.type === "epub") {
        if (timerRef.current) clearTimeout(timerRef.current);
        setEpub(result);
      } else if (result.type === "epub-page") {
        setEpubPage(result);
      } else if (result.type === "document") {
        if (timerRef.current) clearTimeout(timerRef.current);
        setDocument(result);
        setCount(result.pages.length > 1 ? result.pages.length : 0);
      } else if (result.type === "notebook") {
        if (timerRef.current) clearTimeout(timerRef.current);
        setNotebook(result);
      } else if (result.type === "ods") {
        if (timerRef.current) clearTimeout(timerRef.current);
        setWorkbook(result);
        setCount(result.sheets.length);
        worker.postMessage({ type: "sheet-copy", sheet: 0 });
      } else if (result.type === "sheet-copy") {
        setSheetCopy(result);
      } else if (result.type === "sheet-page") {
        const key = `${result.sheet}:${result.index}`;
        pendingPages.current.delete(key);
        setSheetPages((old) => {
          const next = new Map(old);
          next.set(key, result.rows);
          if (next.size > 12) next.delete(next.keys().next().value!);
          return next;
        });
      }
    });
    void readOfficeFile(props.src, controller.signal)
      .then((bytes) => {
        if (!controller.signal.aborted) {
          setFileSize(bytes.byteLength);
          worker.postMessage({ type: "open", kind: props.kind, bytes }, [bytes]);
        }
      })
      .catch((cause: unknown) =>
        fail(cause instanceof Error ? cause.message : "Could not read this file."),
      );
    return () => {
      controller.abort();
      worker.terminate();
      workerRef.current = null;
      submitPassword.current = null;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [props.src, props.kind, props.sizeBytes]);
  const selectPage = (index: number) => {
    if (workbook && index !== page)
      workerRef.current?.postMessage({ type: "sheet-copy", sheet: index });
    setPage(index);
  };
  const loadEpubPage = useStableCallback((index: number) =>
    workerRef.current?.postMessage({ type: "epub-page", index }),
  );
  if (error)
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-sm font-medium">{t("No preview for this file")}</p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
          {error} {t("Save it or open it in another app.")}
        </p>
      </div>
    );
  if (incorrectPassword !== null)
    return (
      <FilePasswordPrompt
        incorrect={incorrectPassword}
        onSubmit={(password) => {
          setIncorrectPassword(null);
          submitPassword.current?.(password);
        }}
      />
    );
  if (notebook)
    return (
      <Suspense fallback={<FileSurfaceLoading />}>
        <NotebookPreview notebook={notebook} sizeBytes={fileSize} />
      </Suspense>
    );
  if (epub)
    return (
      <Suspense fallback={<FileSurfaceLoading />}>
        <EpubViewer
          name={props.name}
          book={epub}
          response={epubPage}
          sizeBytes={fileSize}
          loadPage={loadEpubPage}
        />
      </Suspense>
    );
  const sheet = workbook?.sheets[page];
  const copyText = sheetCopy?.sheet === page ? sheetCopy.text : undefined;
  const documentPage = previewDocument?.pages[page];
  const navigation = workbook ? "sheet" : (previewDocument?.navigation ?? "slide");
  const documentCount = previewDocument?.pages.length ?? 0;
  const documentDetails = `${documentCount} ${navigation}${documentCount === 1 ? "" : "s"}`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {count > 0 ? (
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 px-3 text-xs">
          <FileSurfaceAction
            label={`Previous ${navigation}`}
            disabled={page === 0}
            onPress={() => selectPage(page - 1)}
          >
            <ChevronLeftIcon className="size-3.5" />
          </FileSurfaceAction>
          {workbook ? (
            <div className="min-w-0 flex-1">
              <Select
                value={page}
                onValueChange={(value) => {
                  if (value !== null) selectPage(value);
                }}
              >
                <SelectTrigger aria-label="Sheet" size="xs">
                  <SelectValue>{sheet?.name}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {workbook.sheets.map((item, index) => (
                    <SelectItem key={index} value={index}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : (
            <span className="flex-1 text-center tabular-nums" aria-live="polite">
              {navigation === "slide" ? "Slide" : "Page"} {page + 1} of {count}
            </span>
          )}
          <FileSurfaceAction
            label={`Next ${navigation}`}
            disabled={page + 1 === count}
            onPress={() => selectPage(page + 1)}
          >
            <ChevronRightIcon className="size-3.5" />
          </FileSurfaceAction>
        </div>
      ) : null}
      {props.kind === "ods" && sheet ? (
        <div
          className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-1 border-b border-border/60 px-3 py-2 text-xs text-muted-foreground tabular-nums"
          role="status"
        >
          Sheet {page + 1} of {count} · {sheet.rowCount.toLocaleString()} rows ·{" "}
          {sheet.columns.toLocaleString()} columns
          {fileSize !== undefined
            ? ` · ${fileSize === 0 ? "0 bytes" : formatAttachmentSize(fileSize)}`
            : ""}
        </div>
      ) : null}
      {documentPage ? (
        <>
          <FileSurfaceNotice>
            Text and images. Layout and embedded objects may differ from the original.
          </FileSurfaceNotice>
          <Suspense fallback={<FileSurfaceLoading />}>
            <DocumentPages
              html={documentPage.html}
              name={`${props.name}: ${documentPage.title}`}
              details={`${documentDetails}${fileSize !== undefined ? ` · ${fileSize === 0 ? "0 bytes" : formatAttachmentSize(fileSize)}` : ""}`}
            />
          </Suspense>
        </>
      ) : sheet ? (
        <>
          <FileSurfaceNotice>
            Cell values only. Charts, images, and formatting are not shown.
            {sheet.truncated
              ? props.kind === "ods"
                ? " Limited to 500 rows and 50 columns."
                : " Preview limited to 250,000 rows, 1,024 columns, and bounded cell text."
              : ""}
          </FileSurfaceNotice>
          {sheet.rowCount === 0 ? (
            <p className="p-6 text-xs text-muted-foreground">
              {sheet.truncated
                ? "This sheet has values beyond the previewed columns."
                : "This sheet is empty."}
            </p>
          ) : (
            <PreviewPositionKey
              value={filePositionKey === null ? null : `${filePositionKey}:${page}`}
            >
              <VirtualTablePreview
                key={page}
                name={`${props.name}: ${sheet.name}`}
                count={sheet.rowCount}
                columns={sheet.columns}
                rowIndexes={sheet.rowIndexes}
                columnIndexes={sheet.columnIndexes}
                {...(copyText === undefined
                  ? {}
                  : { onCopyAll: (clipboard) => clipboard.setData("text/plain", copyText) })}
                getRows={(index) => (index === 0 ? sheet.rows : sheetPages.get(`${page}:${index}`))}
                loadPage={(index) => {
                  const key = `${page}:${index}`;
                  if (pendingPages.current.has(key)) return;
                  pendingPages.current.add(key);
                  workerRef.current?.postMessage({ type: "sheet-page", sheet: page, index });
                }}
              />
            </PreviewPositionKey>
          )}
        </>
      ) : (
        <FileSurfaceLoading />
      )}
    </div>
  );
}
