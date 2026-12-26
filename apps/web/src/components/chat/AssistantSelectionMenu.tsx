import { MessagesSquareIcon, QuoteIcon } from "lucide-react";
import type { ComponentPropsWithRef, MouseEventHandler, Ref } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";

export function AssistantSelectionMenu({
  ref,
  className = "fixed max-w-[calc(100vw-1rem)]",
  onBlur,
  onKeyUp,
  citeButtonRef,
  tooLong,
  onCite,
  onAskInSideChat,
  dismiss,
  children,
}: Pick<ComponentPropsWithRef<"div">, "ref" | "className" | "onBlur" | "onKeyUp" | "children"> & {
  citeButtonRef: Ref<HTMLButtonElement>;
  tooLong: boolean;
  onCite: MouseEventHandler<HTMLButtonElement> | undefined;
  onAskInSideChat: (() => void) | undefined;
  dismiss: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      ref={ref}
      role="toolbar"
      tabIndex={-1}
      aria-label={t("Selection actions")}
      className={`${className} z-50 flex flex-wrap gap-1`}
      style={{ left: 0, top: 0 }}
      onBlur={onBlur}
      onKeyUp={onKeyUp}
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      {onCite ? (
        <Button
          type="button"
          size="xs"
          variant="glass"
          ref={citeButtonRef}
          data-assistant-cite-action={tooLong ? undefined : "enabled"}
          disabled={tooLong}
          aria-label={
            tooLong ? t("Selection is too long to cite") : t("Cite selection in composer")
          }
          onClick={onCite}
        >
          <QuoteIcon aria-hidden="true" className="size-3.5" />
          {tooLong ? t("Shorten selection") : t("Cite")}
        </Button>
      ) : null}
      {onAskInSideChat ? (
        <Button
          type="button"
          size="xs"
          variant="glass"
          disabled={tooLong}
          onClick={onAskInSideChat}
        >
          <MessagesSquareIcon aria-hidden="true" className="size-3.5" />
          {t("Ask in side chat")}
        </Button>
      ) : null}
      {children}
    </div>
  );
}
