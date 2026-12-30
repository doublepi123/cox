import { cn } from "../../lib/utils";

export function UsageMetricButton({
  label,
  value,
  title,
  selected,
  disabled = false,
  note,
  onClick,
}: {
  readonly label: string;
  readonly value: string;
  readonly title?: string;
  readonly selected: boolean;
  readonly disabled?: boolean;
  readonly note?: string | undefined;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={!disabled && selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "min-h-14 min-w-0 rounded-lg px-3 py-2 text-left transition-colors enabled:hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        "aria-pressed:bg-muted aria-pressed:hover:bg-muted @max-2xl/channels:last:col-span-2",
      )}
    >
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span className="block text-xl font-semibold tabular-nums wrap-anywhere">{value}</span>
      {note && <span className="text-xs text-amber-800 dark:text-amber-300">{note}</span>}
    </button>
  );
}
