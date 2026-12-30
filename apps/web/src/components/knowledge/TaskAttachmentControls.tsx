import { useAtomValue } from "@effect/atom-react";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { TaskAttachment } from "@t3tools/contracts";
import { imageMimeType, isHeicImage, isSvgAttachment } from "@t3tools/shared/image";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  CameraIcon,
  DownloadIcon,
  FileIcon,
  ImageIcon,
  ImagesIcon,
  PaperclipIcon,
  XIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFormattingLocale, useTranslation } from "~/i18n";
import { useIsCompactPhoneViewport } from "~/mobile/mobileShellBridge";
import { clipboardFiles } from "../chat/composerFocusRedirect";
import { ComposerImageThumbnail } from "../chat/ComposerImageThumbnail";
import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { downloadBlob } from "../media/mediaContent";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Spinner } from "../ui/spinner";

const AttachmentFilePreview = lazy(() =>
  import("../files/AttachmentFilePreview").then((module) => ({
    default: module.AttachmentFilePreview,
  })),
);

type AddFiles = (files: File[]) => void;
type Attachment = File | TaskAttachment;
type AttachmentActions = {
  remove?: ((item: Attachment) => void) | undefined;
  disabled?: boolean;
  load: (file: TaskAttachment) => Promise<Blob>;
};

export function TaskAttachmentPicker({ add, disabled }: { add: AddFiles; disabled: boolean }) {
  const { t } = useTranslation();
  const compact = useIsCompactPhoneViewport();
  const all = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const input = {
    type: "file",
    hidden: true,
    disabled,
    onChange(event: ChangeEvent<HTMLInputElement>) {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = "";
      if (!disabled && files.length) add(files);
    },
  };
  const button = (
    <Button
      size="icon-sm"
      variant="ghost-muted"
      disabled={disabled}
      aria-label={t("Attach files")}
      title={t("Attach files")}
      onClick={compact ? undefined : () => all.current?.click()}
    >
      <PaperclipIcon />
    </Button>
  );
  return (
    <>
      <input {...input} ref={all} multiple />
      {compact ? (
        <>
          <input {...input} ref={library} multiple accept="image/*,video/*" />
          <input {...input} ref={camera} accept="image/*" capture="environment" />
          <Menu>
            <MenuTrigger disabled={disabled} render={button} />
            <MenuPopup align="start" width="content">
              <MenuItem
                density="touch"
                disabled={disabled}
                onClick={() => library.current?.click()}
              >
                <ImagesIcon />
                {t("Photos and videos…")}
              </MenuItem>
              <MenuItem density="touch" disabled={disabled} onClick={() => camera.current?.click()}>
                <CameraIcon />
                {t("Take photo…")}
              </MenuItem>
              <MenuItem density="touch" disabled={disabled} onClick={() => all.current?.click()}>
                <FileIcon />
                {t("Files…")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </>
      ) : (
        button
      )}
    </>
  );
}

const idleFile = Atom.make(AsyncResult.initial<File>());

function TaskAttachmentChip({
  item,
  remove,
  disabled,
  load,
}: AttachmentActions & { item: Attachment }) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const { name } = item;
  const mimeType = item instanceof File ? item.type : item.mimeType;
  const size = item instanceof File ? item.size : item.sizeBytes;
  const image =
    item instanceof File
      ? !isSvgAttachment({ name, mimeType }) &&
        (mimeType.startsWith("image/") ||
          imageMimeType({ name, mimeType }) !== null ||
          isHeicImage({ name, mimeType }))
      : item.type === "image";
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const source = useMemo(() => {
    if (item instanceof File) return idleFile;
    return Atom.make(
      Effect.tryPromise(async () => new File([await load(item)], name, { type: mimeType })),
    );
  }, [item, load, name, mimeType]);
  const result = useAtomValue(image || open ? source : idleFile);
  const file = item instanceof File ? item : AsyncResult.getOrElse(result, () => null);
  const fallback = image ? <ImageIcon className="size-4" /> : <FileIcon className="size-4" />;
  const loading = (
    <div className="grid flex-1 place-items-center">
      <Spinner size="lg" />
    </div>
  );
  const close = () => setOpen(false);

  async function download(button: HTMLButtonElement) {
    setSaving(true);
    setFailed(false);
    try {
      const blob = item instanceof File ? item : (file ?? (await load(item)));
      if (button.isConnected) downloadBlob(blob, name);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="min-w-0 max-w-full rounded-lg border bg-background">
      <div className="flex min-w-0 items-center gap-1 pe-1">
        <button
          type="button"
          className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-start hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-label={t("Preview {name}", { name })}
          title={name}
          onClick={() => setOpen(true)}
        >
          <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-md bg-muted text-muted-foreground">
            {image && file ? (
              <ComposerImageThumbnail
                file={file}
                alt=""
                className="size-full object-cover"
                fallback={<span className="grid size-full place-items-center">{fallback}</span>}
              />
            ) : (
              fallback
            )}
          </span>
          <span className="flex min-w-0 max-w-40 flex-col text-xs font-medium">
            <MiddleTruncate value={name} showTitle={false} />
            <span className="font-normal text-muted-foreground">
              {formatAttachmentSize(size, locale)}
            </span>
          </span>
        </button>
        <Button
          size="icon-xs-touch"
          variant="ghost-muted"
          aria-label={t("Download {name}", { name })}
          title={t("Download {name}", { name })}
          disabled={saving}
          onClick={(event) => void download(event.currentTarget)}
        >
          {saving ? <Spinner /> : <DownloadIcon />}
        </Button>
        {remove && (
          <Button
            size="icon-xs-touch"
            variant="ghost-destructive"
            disabled={disabled}
            aria-label={t("Remove {name}", { name })}
            title={t("Remove {name}", { name })}
            onClick={() => remove(item)}
          >
            <XIcon />
          </Button>
        )}
      </div>
      {failed && (
        <p
          role="alert"
          className="max-w-64 px-2 pb-1 text-xs wrap-anywhere text-destructive-foreground"
        >
          {t("Could not download {name}", { name })}
        </p>
      )}
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogPopup width="4xl" surface="attachment" showCloseButton={!file}>
            <DialogTitle visuallyHidden>{name}</DialogTitle>
            {file ? (
              <Suspense fallback={loading}>
                <AttachmentFilePreview
                  name={name}
                  mimeType={mimeType}
                  sizeBytes={size}
                  file={file}
                  sourceOnly
                  onClose={close}
                />
              </Suspense>
            ) : AsyncResult.isFailure(result) ? (
              <p role="alert" className="m-auto p-6 text-sm">
                {t("The attachment is unavailable.")}
              </p>
            ) : (
              loading
            )}
          </DialogPopup>
        </Dialog>
      )}
    </li>
  );
}

export function TaskAttachmentList({
  items,
  ...actions
}: AttachmentActions & { items: readonly Attachment[] }) {
  if (!items.length) return null;
  const counts = new Map<string, number>();
  return (
    <ul className="flex min-w-0 flex-wrap gap-1.5">
      {items.map((item) => {
        const id =
          item instanceof File ? `${item.name}:${item.size}:${item.lastModified}` : item.id;
        const count = counts.get(id) ?? 0;
        counts.set(id, count + 1);
        return <TaskAttachmentChip key={`${id}:${count}`} item={item} {...actions} />;
      })}
    </ul>
  );
}

export function useTaskFileDrop(add: AddFiles, disabled: boolean) {
  const [dragging, setDragging] = useState(false);
  function drag(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = disabled ? "none" : "copy";
    setDragging(!disabled);
  }
  const dropProps = {
    onDragEnter: drag,
    onDragOver: drag,
    onDragLeave(event: DragEvent<HTMLDivElement>) {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.stopPropagation();
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
        return;
      setDragging(false);
    },
    onDrop(event: DragEvent<HTMLDivElement>) {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      setDragging(false);
      if (disabled) return;
      const { files } = splitTransferredFiles(event.dataTransfer);
      if (files.length) add(files);
    },
    onPaste(event: ClipboardEvent<HTMLDivElement>) {
      if (disabled || event.defaultPrevented) return;
      const files = clipboardFiles(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      add(files);
    },
  };
  return { dropProps, dragging: dragging && !disabled };
}
