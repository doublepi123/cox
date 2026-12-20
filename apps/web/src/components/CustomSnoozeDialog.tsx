import { useFormattingLocale, useTranslation } from "../i18n";
import { useId, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { finishCustomSnooze } from "./customSnoozeDialogStore";
import {
  localSnoozeDate,
  localSnoozeTime,
  resolveCustomSnooze,
  type CustomSnoozeInput,
} from "@t3tools/client-runtime/state/thread-settled";
import { Button } from "./ui/button";
import { CalendarIcon, Settings2Icon } from "lucide-react";
import { Calendar } from "./ui/calendar";
import { weekStartsOn } from "../timestampFormat";
import { useNowMinute } from "../hooks/useNowMinute";
import { Popover, PopoverTrigger, PopoverPopup } from "./ui/popover";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Toggle, ToggleGroup } from "./ui/toggle-group";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "./ui/select";
import {
  NumberField,
  NumberFieldGroup,
  NumberFieldInput,
  NumberFieldDecrement,
  NumberFieldIncrement,
} from "./ui/number-field";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";

function startOfLocalDay(ms: number) {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  return day;
}

export function CustomSnoozeDialog() {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const id = useId();
  const navigate = useNavigate();
  const [initial] = useState(() => new Date(Date.now() + 3_600_000));
  const nowMinute = useNowMinute();
  // Follows the clock so a dialog left open past midnight stops offering yesterday.
  const today = startOfLocalDay(Date.parse(`${nowMinute}Z`));
  const [mode, setMode] = useState<CustomSnoozeInput["mode"]>("date");
  const [date, setDate] = useState(initial);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [time, setTime] = useState(localSnoozeTime(initial));
  const [amount, setAmount] = useState("2");
  const [unit, setUnit] = useState<"minutes" | "hours" | "days">("hours");
  const [error, setError] = useState<string | null>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);
  const unparsedAmounts = useRef(new Set<string>());
  const input: CustomSnoozeInput =
    mode === "date" ? { mode, date: localSnoozeDate(date), time } : { mode, amount, unit };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finishCustomSnooze(null);
      }}
    >
      <DialogPopup width="sm">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            const unparsed = unparsedAmounts.current.has(amountInputRef.current?.value ?? "");
            if (unparsed) setAmount("");
            const snoozedUntil = unparsed ? null : resolveCustomSnooze(input, new Date());
            if (!snoozedUntil) {
              setError(
                mode === "date"
                  ? t("Choose a valid date and time in the future.")
                  : t("Enter a positive duration."),
              );
              return;
            }
            finishCustomSnooze({ snoozedUntil });
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("Custom snooze")}</DialogTitle>
            <DialogDescription>
              {t("Choose when snoozed threads return to your inbox.")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <ToggleGroup
                aria-label={t("Schedule type")}
                fill
                value={[mode]}
                onValueChange={(next) => {
                  const value = next[0];
                  if (value === "date" || value === "duration") setMode(value);
                  setError(null);
                }}
              >
                <Toggle value="date">{t("Date and time")}</Toggle>
                <Toggle value="duration">{t("Duration")}</Toggle>
              </ToggleGroup>
              <div className="flex flex-col gap-4">
                {mode === "date" ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex min-w-0 flex-col gap-2">
                      <Label htmlFor={`${id}-date`}>{t("Date")}</Label>
                      <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
                        <PopoverTrigger
                          render={
                            <Button align="between" fill id={`${id}-date`} variant="outline" />
                          }
                        >
                          {date.toLocaleDateString(locale, {
                            calendar: "gregory",
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })}
                          <CalendarIcon className="size-4 text-muted-foreground" />
                        </PopoverTrigger>
                        <PopoverPopup align="start" aria-label={t("Choose snooze date")}>
                          <Calendar
                            mode="single"
                            required
                            selected={date}
                            defaultMonth={date}
                            {...(weekStartsOn === undefined ? {} : { weekStartsOn })}
                            disabled={{ before: today }}
                            onSelect={(selected) => {
                              setDate(selected);
                              setCalendarOpen(false);
                              setError(null);
                            }}
                          />
                        </PopoverPopup>
                      </Popover>
                    </div>
                    <Label layout="stacked" htmlFor={`${id}-time`}>
                      {t("Time")}
                      <Input
                        nativeInput
                        id={`${id}-time`}
                        size="touch"
                        type="time"
                        required
                        value={time}
                        onChange={(event) => {
                          setTime(event.target.value);
                          setError(null);
                        }}
                      />
                    </Label>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <NumberField
                      key={locale ?? "system"}
                      id={`${id}-amount`}
                      min={0}
                      step="any"
                      {...(locale === undefined ? {} : { locale })}
                      value={amount === "" ? null : Number(amount)}
                      onValueChange={(value) => {
                        unparsedAmounts.current.clear();
                        setAmount(value === null ? "" : String(value));
                        setError(null);
                      }}
                    >
                      <Label htmlFor={`${id}-amount`}>{t("Snooze for")}</Label>
                      <NumberFieldGroup>
                        <NumberFieldDecrement aria-label={t("Decrease duration")} />
                        <NumberFieldInput
                          ref={amountInputRef}
                          required
                          onChange={(event) =>
                            unparsedAmounts.current.add(event.currentTarget.value)
                          }
                        />
                        <NumberFieldIncrement aria-label={t("Increase duration")} />
                      </NumberFieldGroup>
                    </NumberField>
                    <Label layout="stacked" htmlFor={`${id}-unit`}>
                      {t("Unit")}
                      <Select
                        value={unit}
                        items={{ minutes: t("Minutes"), hours: t("Hours"), days: t("Days") }}
                        onValueChange={(value) => {
                          if (value === "minutes" || value === "hours" || value === "days")
                            setUnit(value);
                          setError(null);
                        }}
                      >
                        <div className="min-w-0">
                          <SelectTrigger fill id={`${id}-unit`}>
                            <SelectValue />
                          </SelectTrigger>
                        </div>
                        <SelectPopup>
                          <SelectItem value="minutes">{t("Minutes")}</SelectItem>
                          <SelectItem value="hours">{t("Hours")}</SelectItem>
                          <SelectItem value="days">{t("Days")}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </Label>
                  </div>
                )}
              </div>
            </div>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <span className="inline-flex min-w-0 sm:mr-auto">
              <Button
                type="button"
                size="multiline"
                shrink
                variant="ghost-muted"
                onClick={() => {
                  finishCustomSnooze(null);
                  void navigate({
                    to: "/settings/threads",
                    hash: "snooze-options",
                  });
                }}
              >
                <Settings2Icon />
                {t("Edit snooze options")}
              </Button>
            </span>
            <Button type="button" variant="outline" onClick={() => finishCustomSnooze(null)}>
              {t("Cancel")}
            </Button>
            <Button type="submit">{t("Snooze")}</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
