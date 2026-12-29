import { XIcon } from "lucide-react";
import { useRef, type RefObject } from "react";
import { useTranslation } from "~/i18n";
import { isImeComposing } from "~/lib/isImeComposing";
import { Button } from "./button";
import { Input, type InputProps } from "./input";

export function FilterInput({
  inputRef,
  value,
  onQueryChange,
  onKeyDown,
  ...props
}: Pick<InputProps, "aria-label" | "placeholder" | "id" | "size" | "disabled" | "onKeyDown"> & {
  inputRef?: RefObject<HTMLInputElement | null>;
  value: string;
  onQueryChange: (query: string) => void;
}) {
  const { t } = useTranslation();
  const localRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? localRef;
  return (
    <div className="relative min-w-0">
      <Input
        {...props}
        ref={ref}
        type="search"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        value={value}
        hasEndAddon={value !== ""}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event.nativeEvent)) {
            event.stopPropagation();
            return;
          }
          if (onKeyDown) {
            onKeyDown(event);
          } else if (event.key === "Escape" && (value !== "" || event.repeat)) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) onQueryChange("");
          }
        }}
      />
      {value !== "" && (
        <div className="absolute inset-y-0 end-0.5 flex items-center">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            disabled={props.disabled}
            aria-label={t("Clear search")}
            onClick={() => {
              onQueryChange("");
              ref.current?.focus();
            }}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      )}
    </div>
  );
}
