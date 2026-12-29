import { translateCurrent, useFormattingLocale, useTranslation } from "../../i18n";
import { useStableCallback } from "~/hooks/useStableCallback";
import { FilePasswordPrompt } from "./FilePasswordPrompt";
/* oxlint-disable react/no-array-index-key -- Spreadsheet rows and columns retain their source positions. */
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { lazy, Suspense, useContext, useEffect, useEffectEvent, useRef, useState } from "react";

import VirtualTablePreview from "./VirtualTablePreview";
import { PreviewPositionKey } from "./previewPosition";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import {
  FileSurfaceAction,
  FileSurfaceFailure,
  FileSurfaceLoading,
  FileSurfaceNotice,
} from "./fileSurfaceChrome";
import {
  officePreviewDownloadLimit,
  type OfficeFileSource,
  type OfficeWorkerResult,
} from "./officePreviewProtocol";
import { readBoundedDocument } from "./readBoundedDocument";
import { previewDownloadFailure, type PreviewFailure } from "./previewFailure";
import { previewErrorText } from "./previewFailureMessages";

const EpubViewer = lazy(() => import("./EpubViewer"));
const DocumentPages = lazy(() => import("./DocumentPages"));
const NotebookPreview = lazy(() => import("./NotebookPreview"));

type Workbook = Extract<OfficeWorkerResult, { type: "ods" }>;

type ViewerError = {
  readonly message: string;
  readonly localize: boolean;
};

const OpenXmlOfficeViewer = lazy(() => import("./OpenXmlOfficeViewer"));

export default function OfficeViewer(
  props: OfficeFileSource & {
    readonly kind: OfficePreviewKind;
  },
) {
  if (props.kind === "docx" || props.kind === "xlsx" || props.kind === "pptx")
    return (
      <Suspense fallback={<FileSurfaceLoading />}>
        <OpenXmlOfficeViewer {...props} kind={props.kind} />
      </Suspense>
    );
  return <ExtendedOfficeViewer {...props} />;
}

function ExtendedOfficeViewer(props: OfficeFileSource & { readonly kind: OfficePreviewKind }) {
  const { t } = useTranslation();
  const formatCount = new Intl.NumberFormat(useFormattingLocale()).format;
  const [incorrectPassword, setIncorrectPassword] = useState<boolean | null>(null);
  const [error, setError] = useState<ViewerError | null>(null);
  const [downloadTooLarge, setDownloadTooLarge] = useState<PreviewFailure | null>(null);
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
  const handleLoad = useEffectEvent(() => props.onLoad?.());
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
    const worker = new Worker(new URL("./officePreview.worker.ts", import.meta.url), {
      type: "module",
    });
    workerRef.current = worker;
    const fail = (message: string, localize = false) => {
      if (!controller.signal.aborted) setError({ message, localize });
      controller.abort();
      worker.terminate();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
    const startTimeout = () =>
      setTimeout(
        () => fail("This document took too long to preview. Open it in another app.", true),
        30_000,
      );
    if (!props.allowLargeFile) timerRef.current = startTimeout();
    submitPassword.current = (password) => {
      timerRef.current = startTimeout();
      worker.postMessage({ type: "unlock", password }, []);
    };
    worker.addEventListener("error", () =>
      fail("Could not load the Office viewer. Close the file and try again.", true),
    );
    worker.addEventListener("message", (event: MessageEvent<OfficeWorkerResult>) => {
      if (controller.signal.aborted) return;
      const result = event.data;
      if (result.type !== "error") handleLoad();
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
        worker.postMessage({ type: "sheet-copy", sheet: 0 }, []);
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
    void readBoundedDocument(
      props.src,
      controller.signal,
      props.allowLargeFile ? Infinity : officePreviewDownloadLimit(props.kind),
      { sizeBytes: props.sizeBytes },
    )
      .then((bytes) => {
        if (!controller.signal.aborted) {
          if (props.allowLargeFile) timerRef.current = startTimeout();
          setFileSize(bytes.byteLength);
          worker.postMessage({ type: "open", kind: props.kind, bytes }, [bytes]);
        }
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        const downloadFailure = previewDownloadFailure(cause);
        setDownloadTooLarge(downloadFailure);
        fail(
          downloadFailure?.message ??
            previewErrorText(cause, translateCurrent("Could not read this file.")),
        );
      });
    return () => {
      controller.abort();
      worker.terminate();
      workerRef.current = null;
      submitPassword.current = null;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [props.src, props.kind, props.sizeBytes, props.allowLargeFile]);
  const selectPage = (index: number) => {
    if (workbook && index !== page)
      workerRef.current?.postMessage({ type: "sheet-copy", sheet: index });
    setPage(index);
  };
  const loadEpubPage = useStableCallback((index: number) =>
    workerRef.current?.postMessage({ type: "epub-page", index }),
  );
  if (error && downloadTooLarge)
    return (
      <FileSurfaceFailure
        message={error.localize ? t(error.message) : error.message}
        downloadSize={{ src: props.src, sizeBytes: downloadTooLarge?.sizeBytes }}
        onLoadAnyway={props.allowLargeFile ? undefined : props.onLoadAnyway}
      />
    );
  if (error)
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-sm font-medium">{t("No preview for this file")}</p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
          {error.localize ? t(error.message) : error.message}{" "}
          {t("Save it or open it in another app.")}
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
  const documentDetails =
    navigation === "sheet"
      ? documentCount === 1
        ? t("1 sheet")
        : t("{count} sheets", { count: documentCount })
      : navigation === "page"
        ? documentCount === 1
          ? t("1 page")
          : t("{count} pages", { count: documentCount })
        : documentCount === 1
          ? t("1 slide")
          : t("{count} slides", { count: documentCount });
  const previousNavigationLabel =
    navigation === "sheet"
      ? t("Previous sheet")
      : navigation === "page"
        ? t("Previous page")
        : t("Previous slide");
  const nextNavigationLabel =
    navigation === "sheet"
      ? t("Next sheet")
      : navigation === "page"
        ? t("Next page")
        : t("Next slide");
  const documentSize =
    fileSize === undefined ? null : fileSize === 0 ? t("0 bytes") : formatAttachmentSize(fileSize);
  const documentDetailsWithSize =
    documentSize === null ? documentDetails : `${documentDetails} · ${documentSize}`;
  const sheetDetails =
    props.kind === "ods" && sheet
      ? fileSize === undefined
        ? t("Sheet {page} of {count} · {rows} rows · {columns} columns", {
            page: page + 1,
            count,
            rows: formatCount(sheet.rowCount),
            columns: formatCount(sheet.columns),
          })
        : t("Sheet {page} of {count} · {rows} rows · {columns} columns · {size}", {
            page: page + 1,
            count,
            rows: formatCount(sheet.rowCount),
            columns: formatCount(sheet.columns),
            size: fileSize === 0 ? t("0 bytes") : formatAttachmentSize(fileSize),
          })
      : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {count > 0 ? (
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 px-3 text-xs">
          <FileSurfaceAction
            label={previousNavigationLabel}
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
                <SelectTrigger aria-label={t("Sheet")} size="xs">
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
              {navigation === "slide"
                ? t("Slide {page} of {count}", { page: page + 1, count })
                : t("Page {page} of {count}", { page: page + 1, count })}
            </span>
          )}
          <FileSurfaceAction
            label={nextNavigationLabel}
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
          {sheetDetails}
        </div>
      ) : null}
      {documentPage ? (
        <>
          <FileSurfaceNotice>
            {t("Text and images. Layout and embedded objects may differ from the original.")}
          </FileSurfaceNotice>
          <Suspense fallback={<FileSurfaceLoading />}>
            <DocumentPages
              html={documentPage.html}
              name={`${props.name}: ${documentPage.title}`}
              details={documentDetailsWithSize}
            />
          </Suspense>
        </>
      ) : sheet ? (
        <>
          <FileSurfaceNotice>
            {sheet.truncated
              ? props.kind === "ods"
                ? t(
                    "Cell values only. Charts, images, and formatting are not shown. Limited to 500 rows and 50 columns.",
                  )
                : t(
                    "Cell values only. Charts, images, and formatting are not shown. Preview limited to 250,000 rows, 1,024 columns, and bounded cell text.",
                  )
              : t("Cell values only. Charts, images, and formatting are not shown.")}
          </FileSurfaceNotice>
          {sheet.rowCount === 0 ? (
            <p className="p-6 text-xs text-muted-foreground">
              {t(
                sheet.truncated
                  ? "This sheet has values beyond the previewed columns."
                  : "This sheet is empty.",
              )}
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
                signedNumberColumns={sheet.signedNumberColumns}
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
