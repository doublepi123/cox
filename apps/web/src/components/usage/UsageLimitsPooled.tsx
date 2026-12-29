import { useTranslation } from "../../i18n";
import type { HttpQuotaWindow } from "@t3tools/contracts";
import {
  CHATGPT_USAGE_URL,
  collectLimitAccounts,
  collectHttpQuotaSources,
  collectExternalUsageLinks,
  collectLimitNotices,
  collectLimitPools,
  cursorUsageWindowDetails,
  displayLimitWindows,
  formatResetsIn,
  formatDuration,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { AlertTriangleIcon, InfoIcon, ExternalLinkIcon, TicketIcon } from "lucide-react";
import {
  createContext,
  Fragment,
  type ReactNode,
  type RefObject,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { PaceIcon, ResetCreditDialog, barColor, usePaceMark, useResetCredit } from "./UsageLimits";
import { limitTone } from "./usageLimitTone";

type Translate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

function localizeResetsIn(
  resetsIn: string | null,
  t: Translate,
  style: "full" | "in" | "arrow",
): string | null {
  if (resetsIn === null) return null;
  if (resetsIn === "resets now") return t("resets now");
  if (resetsIn === "Resets momentarily") return t("Resets momentarily");
  const prefix = "resets in ";
  const duration = resetsIn.startsWith(prefix) ? resetsIn.slice(prefix.length) : resetsIn;
  if (style === "in") return t("in {duration}", { duration });
  if (style === "arrow") return t("↻ {duration}", { duration });
  return t("resets in {duration}", { duration });
}

function localizeResetCreditsSummary(
  credits: NonNullable<LimitAccount["limits"]["resetCredits"]>,
  now: number,
  t: Translate,
): string {
  const expiresIn = credits.nextExpiresAt
    ? formatDuration(Date.parse(credits.nextExpiresAt) - now)
    : null;
  if (credits.availableCount === 0) return t("No reset credits banked");
  return expiresIn
    ? t("{count} banked · expires in {duration}", {
        count: credits.availableCount,
        duration: expiresIn,
      })
    : t("{count} banked", { count: credits.availableCount });
}

export function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const { t } = useTranslation();
  return (
    <span
      role="img"
      aria-label={t("Account {initials}", { initials: accountInitials(email) })}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

type LimitPresentations = Parameters<typeof collectLimitAccounts>[0];

/** The model picker's initials for the instance that names this account. */
function pickerInitials(account: LimitAccount, presentations: LimitPresentations) {
  if (!account.namedBy) return undefined;
  const { environmentId, instanceId } = account.namedBy;
  const entries = sortProviderInstanceEntries(
    deriveProviderInstanceEntries(presentations.get(environmentId)?.serverConfig?.providers ?? []),
  );
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  return entry && resolveProviderInstanceInitials(entry, entries);
}

function AccountAvatar({
  account,
  badgeText,
  className,
}: {
  readonly account: LimitAccount;
  readonly badgeText: string | undefined;
  readonly className?: string;
}) {
  if (account.redeem) {
    return (
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={
          account.displayName ??
          providerClients.get(account.driver)?.label ??
          String(account.driver)
        }
        accentColor={account.accentColor}
        showBadge={Boolean(account.displayName)}
        badgeText={badgeText}
        indicatorBackground="var(--popover)"
        className={cn("size-5", className)}
        iconClassName="size-4 text-foreground/80"
      />
    );
  }
  return account.email ? <AccountChip email={account.email} /> : null;
}

type LimitAccountNameInput = Pick<LimitAccount, "key" | "displayName" | "email" | "driver">;

function accountBaseName(account: LimitAccountNameInput): string {
  return (
    account.displayName ?? (account.email ? accountInitials(account.email) : String(account.driver))
  );
}

export function uniqueLimitAccountNames(
  accounts: ReadonlyArray<LimitAccountNameInput>,
): ReadonlyMap<string, string> {
  const bases = accounts.map(accountBaseName);
  const taken = new Set(bases);
  const used = new Set<string>();
  return new Map(
    accounts.map((account, index) => {
      const base = bases[index] ?? "";
      let name = base;
      if (used.has(name)) {
        let count = 2;
        while (taken.has(`${base}${count}`)) count += 1;
        name = `${base}${count}`;
        taken.add(name);
      }
      used.add(name);
      return [account.key, name];
    }),
  );
}

function AccountName({
  account,
  name,
  className,
}: {
  readonly account: LimitAccount;
  readonly name?: string;
  readonly className?: string;
}) {
  if (name !== undefined) return <span className={className}>{name}</span>;
  if (account.displayName) return <span className={className}>{account.displayName}</span>;
  if (account.email) {
    return (
      <span className={cn("inline-flex min-w-0 items-center", className)}>
        <AccountChip email={account.email} />
      </span>
    );
  }
  return (
    <span className={className}>
      {providerClients.get(account.driver)?.label ?? String(account.driver)}
    </span>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function SegmentPopover({
  account,
  accountName,
  badgeText,
  window,
  reset,
  redeem,
  onRedeem,
}: {
  readonly account: LimitAccount;
  readonly accountName: string;
  readonly badgeText: string | undefined;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly onRedeem: () => void;
}) {
  const { t } = useTranslation();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const now = Date.parse(`${useNowMinute()}Z`);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = localizeResetsIn(formatResetsIn(window, now), t, "in");
  const where =
    account.environments.length > 0
      ? account.environments.map((environment) => environment.label).join(", ")
      : account.sourceLabel;
  const credits =
    redeem && account.limits.resetCredits?.availableCount ? account.limits.resetCredits : null;
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AccountAvatar account={account} badgeText={badgeText} />
          <span dir="auto" className="truncate">
            {accountName}
          </span>
        </span>
        {account.email ? (
          <RedactedSensitiveText
            value={account.email}
            ariaLabel={t("Toggle account email visibility")}
            revealTooltip={t("Click to reveal email")}
            hideTooltip={t("Click to hide email")}
            className="w-fit"
          />
        ) : null}
      </div>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {account.plan ? <Row label={t("Plan")}>{account.plan}</Row> : null}
        {where ? (
          <Row label={t(account.environments.length > 0 ? "Signed in" : "Via")}>{where}</Row>
        ) : null}
      </dl>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row label={t(showUsed ? "Used" : "Left")}>{displayed}%</Row>
        {window.resetsAt ? (
          <Row label={t("Resets")}>
            {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now)}
            {resetsIn ? ` · ${resetsIn}` : ""}
          </Row>
        ) : null}
        {timeLeft !== null ? (
          <Row label={t("Even pace")}>
            {t(showUsed ? "{count}% used by now" : "{count}% left by now", {
              count: usageLimitDisplayPercent(timeLeft, showUsed),
            })}
          </Row>
        ) : null}
        {reset && reset.restoresPercent > 0 ? (
          <Row label={t("Restores")}>
            {t("+{percent}% of pool", { percent: reset.restoresPercent })}
          </Row>
        ) : null}
      </dl>
      {credits && redeem ? (
        <div className="border-t border-border/60 pt-2.5 text-muted-foreground">
          <span className="flex items-center gap-3">
            <span className="tabular-nums">{localizeResetCreditsSummary(credits, now, t)}</span>
            <span className="inline-flex min-w-0 ms-auto">
              <Button
                size="xs"
                variant="outline"
                disabled={redeem.busy || !redeem.canManageProviders}
                onClick={onRedeem}
              >
                {t(redeem.busy ? "Using…" : "Use reset")}
              </Button>
            </span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every segment on the page shares one popover, so hovering or clicking another
 * segment moves it instead of opening a second one. The payload is the segment
 * it currently describes.
 */
type SegmentPayload = Omit<Parameters<typeof SegmentPopover>[0], "onRedeem" | "badgeText">;
const SegmentPopoverContext = createContext<ReturnType<
  typeof PopoverCreateHandle<SegmentPayload>
> | null>(null);

function ActiveSegmentPopover({
  handle,
  actions,
  payload,
  pools,
  presentations,
}: {
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly payload: SegmentPayload;
  readonly pools: readonly LimitPool[];
  readonly presentations: LimitPresentations;
}) {
  const available = pools.some((pool) =>
    displayLimitWindows(pool).some((window) =>
      window.members.some(
        (member) =>
          member.account.key === payload.account.key &&
          member.window.id === payload.window.id &&
          member.window.kind === payload.window.kind &&
          Boolean(member.account.redeem) === Boolean(payload.redeem),
      ),
    ),
  );
  // The trigger is gone, so the popup has nothing to anchor to: an exit transition would
  // slide it to the viewport origin. Unmount it outright, which also clears Base UI's
  // active-trigger bookkeeping so the segment can open again when it comes back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);
  return (
    <PopoverPopup side="top" sideOffset={6}>
      <SegmentPopover
        {...payload}
        badgeText={pickerInitials(payload.account, presentations)}
        onRedeem={() => {
          handle.close();
          payload.redeem?.setConfirming(true);
        }}
      />
    </PopoverPopup>
  );
}

/**
 * The confirm is a sibling of the popover, not a child: dialogs stack under
 * popovers, and the popover closes as the confirm opens.
 */
function PoolSegment({
  account,
  accountName,
  ...props
}: {
  readonly account: LimitAccount;
  readonly accountName: string;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly refillPercent: number;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  return account.redeem ? (
    <RedeemableSegment
      account={account}
      accountName={accountName}
      redeemAt={account.redeem}
      {...props}
    />
  ) : (
    <SegmentTriggers account={account} accountName={accountName} redeem={null} {...props} />
  );
}

function RedeemableSegment({
  redeemAt,
  ...props
}: Omit<Parameters<typeof SegmentTriggers>[0], "redeem"> & {
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
}) {
  const redeem = useResetCredit(redeemAt.environmentId, redeemAt.input);
  const { t } = useTranslation();
  return (
    <>
      <SegmentTriggers redeem={redeem} {...props} />
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
      {/* The popover closed before the confirm, so progress and the outcome need a home outside it. */}
      {redeem.busy || redeem.status ? (
        <span role="status" className="col-span-full text-xs text-muted-foreground">
          <AccountName
            account={props.account}
            name={props.accountName}
            className="font-medium text-foreground"
          />{" "}
          {redeem.busy ? t("Using reset credit…") : redeem.status}
        </span>
      ) : null}
    </>
  );
}

function SegmentTriggers({
  account,
  accountName,
  window,
  reset,
  redeem,
  refillPercent,
  color,
  now,
  index,
  showAccountName,
}: SegmentPayload & {
  readonly refillPercent: number;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  const popover = use(SegmentPopoverContext) ?? undefined;
  const { t } = useTranslation();
  const payload: SegmentPayload = { account, accountName, window, reset, redeem };
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceRemainingPercent(window, now);
  const pacePercent = timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed);
  const [segmentRef, paceMark] = usePaceMark(pacePercent);
  const fullHeightMarker = !showAccountName && pacePercent !== null;
  const resetsIn = formatResetsIn(window, now);
  const resetsInLabel = localizeResetsIn(resetsIn, t, "full");
  const resetsInCompact = localizeResetsIn(resetsIn, t, "arrow");
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const accountLabel =
    account.displayName ?? (account.email ? accountInitials(account.email) : account.driver);
  const segmentLabel = [
    t(showUsed ? "{label}: {count}% used" : "{label}: {count}% left", {
      label: accountLabel,
      count: displayed,
    }),
    resetsInLabel,
    timeLeft === null ? null : t("{count}% of the window left", { count: timeLeft }),
    credits
      ? t(credits === 1 ? "{count} reset credit banked" : "{count} reset credits banked", {
          count: credits,
        })
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");
  return (
    <>
      <PopoverTrigger
        handle={popover}
        payload={payload}
        openOnHover
        render={
          <button
            ref={segmentRef}
            type="button"
            style={{ gridColumn: index, gridRow: 1 }}
            aria-label={segmentLabel}
            className="relative h-5 min-w-0 cursor-pointer rounded-md bg-muted text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[popup-open]:ring-1 data-[popup-open]:ring-inset data-[popup-open]:ring-border @2xl/pool:h-8"
          />
        }
      >
        <div aria-hidden className="absolute inset-0 overflow-hidden rounded-md">
          <div
            aria-hidden
            className="absolute inset-y-0 left-0 rounded-md opacity-35"
            style={{ width: `${displayed}%`, backgroundColor: color }}
          />
          {remaining < 100 && reset && refillPercent > 0 ? (
            <div
              aria-hidden
              className="absolute inset-y-0 opacity-20"
              style={{
                right: showUsed ? `${100 - displayed}%` : 0,
                width: `${Math.min(100 - remaining, refillPercent)}%`,
                // A bare 45° gradient repeats every 5√2px, so some stripes rasterize thinner; a whole-pixel tile doesn't.
                backgroundImage: `repeating-linear-gradient(135deg, transparent 0 1px, ${color} 1px 2px, transparent 2px 50%)`,
                backgroundSize: "7px 7px",
              }}
            />
          ) : null}
          {paceMark ? (
            <span
              className="absolute inset-y-0 flex w-1.5 -translate-x-1/2 flex-col justify-between"
              style={paceMark.tick}
            >
              {/* Keep the middle clear when the bar carries an account name or a segment number. */}
              <span
                className={cn(
                  "flex h-1 justify-center rounded-b-xs bg-background pb-px @2xl/pool:h-1.5 @2xl/pool:py-px",
                  fullHeightMarker && "@2xl/pool:h-full @2xl/pool:rounded-none @2xl/pool:py-0.5",
                )}
              >
                <span className="w-0.5 rounded-full bg-foreground" />
              </span>
              <span
                className={cn(
                  "flex h-1 justify-center rounded-t-xs bg-background pt-px @2xl/pool:h-1.5 @2xl/pool:py-px",
                  fullHeightMarker && "@2xl/pool:hidden",
                )}
              >
                <span className="w-0.5 rounded-full bg-foreground" />
              </span>
            </span>
          ) : null}
        </div>
        <span
          aria-hidden
          className="absolute inset-0 flex items-center justify-center overflow-hidden rounded-md text-3xs leading-none font-semibold text-foreground/80 tabular-nums @2xl/pool:hidden"
        >
          {index}
        </span>
        <div className="relative hidden h-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-2 text-xs @2xl/pool:flex">
          {showAccountName ? (
            <AccountName
              account={account}
              className="min-w-0 truncate font-medium text-foreground"
            />
          ) : null}
          {/* A single-account bar repeats the headline percentage. */}
          {showAccountName ? (
            <span className="shrink-0 font-semibold text-foreground tabular-nums">
              {displayed}%
            </span>
          ) : null}
          {resetsIn || credits ? (
            <span
              className={cn(
                "flex min-w-0 items-center gap-1.5 overflow-hidden rounded-sm bg-background/85 px-1.5 py-0.5 text-2xs whitespace-nowrap text-foreground tabular-nums",
                // The marker uses physical left even in RTL. Keep the badge in the opposite half.
                fullHeightMarker
                  ? ["max-w-[calc(50%-0.5rem)]", pacePercent > 50 ? "mr-auto" : "ml-auto"]
                  : "ms-auto",
              )}
            >
              {resetsInCompact ?? ""}
              {credits ? (
                <>
                  {resetsIn ? (
                    <span aria-hidden className="text-muted-foreground">
                      ·
                    </span>
                  ) : null}
                  <span aria-hidden className="inline-flex items-center gap-0.5 font-semibold">
                    <TicketIcon className="size-3" aria-hidden />
                    {credits}
                  </span>
                </>
              ) : null}
            </span>
          ) : null}
        </div>
      </PopoverTrigger>
      <LegendRow payload={payload} color={color} now={now} index={index} />
    </>
  );
}

function LegendRow({
  payload,
  color,
  now,
  index,
}: {
  readonly payload: SegmentPayload;
  readonly color: string;
  readonly now: number;
  readonly index: number;
}) {
  const { t: translateUi } = useTranslation();
  const popover = use(SegmentPopoverContext) ?? undefined;
  const { account, window } = payload;
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const resetsIn = formatResetsIn(window, now);
  const resetsInCompact = localizeResetsIn(resetsIn, translateUi, "arrow");
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  return (
    <span className="inline-flex min-w-0 @2xl/pool:hidden">
      <PopoverTrigger
        handle={popover}
        payload={payload}
        style={{ gridColumn: "1 / -1", gridRow: index + 1 }}
        render={<Button variant="ghost" size="compact" />}
      >
        <span className="relative inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-3xs leading-none font-semibold text-foreground/80 tabular-nums">
          <span
            aria-hidden
            className="absolute inset-0 rounded-sm opacity-35"
            style={{ backgroundColor: color }}
          />
          <span className="sr-only">{translateUi("Segment")} </span>
          <span className="relative">{index}</span>
        </span>
        <AccountName account={account} className="min-w-0 truncate font-medium text-foreground" />
        <span className="shrink-0 font-semibold text-foreground tabular-nums">{displayed}%</span>
        <span className="ms-auto flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
          {resetsInCompact ?? ""}
          {credits ? (
            <>
              {resetsIn ? <span aria-hidden>·</span> : null}
              <span
                aria-hidden
                className="inline-flex items-center gap-0.5 font-semibold text-foreground"
              >
                <TicketIcon className="size-3" aria-hidden />
                {credits}
              </span>
              <span className="sr-only">
                {translateUi(
                  credits === 1 ? "{count} reset credit banked" : "{count} reset credits banked",
                  { count: credits },
                )}
              </span>
            </>
          ) : null}
        </span>
      </PopoverTrigger>
    </span>
  );
}

function PoolBar({
  pool,
  color,
  now,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
}) {
  const restores = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));
  const names = uniqueLimitAccountNames(pool.columns.map((member) => member.account));
  return (
    <div className="@container/pool min-w-0">
      <div
        className="grid gap-x-1 gap-y-1"
        style={{ gridTemplateColumns: `repeat(${pool.columns.length}, minmax(0, 1fr))` }}
      >
        {pool.columns.map((member, position) =>
          member.window ? (
            <PoolSegment
              key={member.account.key}
              account={member.account}
              accountName={names.get(member.account.key) ?? accountBaseName(member.account)}
              window={member.window}
              reset={restores.get(member.account.key)}
              refillPercent={member.refillPercent}
              color={normalizeProviderAccentColor(member.account.accentColor) ?? color}
              now={now}
              index={position + 1}
              showAccountName={pool.columns.length > 1}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}

function PoolWindowCard({
  pool,
  color,
  now,
  label,
  description,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly label?: string | undefined;
  readonly description?: string | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  const { t } = useTranslation();
  return (
    <div className="grid items-center gap-x-6 gap-y-3 rounded-lg border border-border/60 p-4 md:grid-cols-[11rem_minmax(0,1fr)]">
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium text-foreground">{label ?? pool.label}</span>
        <span className="flex items-baseline gap-2">
          <span className="text-3xl font-semibold text-foreground tabular-nums">
            {usageLimitDisplayPercent(pool.remainingPercent, showUsed)}%
          </span>
          <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <span>{t(showUsed ? "used" : "left")}</span>
            {pool.pace ? <PaceIcon pace={pool.pace} /> : null}
          </span>
        </span>
        {nextRefill && pool.columns.length > 1 ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("↻ +{percent}% in {duration}", {
              percent: nextRefill.restoresPercent,
              duration: formatDuration(nextRefill.at - now),
            })}
          </span>
        ) : null}
      </div>
      <PoolBar pool={pool} color={color} now={now} />
      {description ? (
        <p className="text-xs text-muted-foreground md:col-span-2">{description}</p>
      ) : null}
    </div>
  );
}

type ExternalUsageLink = ReturnType<typeof collectExternalUsageLinks>[number];

function PoolSection({
  pool,
  now,
  links,
}: {
  readonly pool: LimitPool;
  readonly now: number;
  readonly links: readonly ExternalUsageLink[];
}) {
  const { t } = useTranslation();
  const color = barColor(pool.driver);
  const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
  const windows = displayLimitWindows(pool);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
        <ProviderInstanceIcon
          driverKind={pool.driver}
          displayName={label}
          indicatorBackground="var(--background)"
          className="size-5"
          iconClassName="size-4 text-foreground/80"
        />
        {label}
        {links.map((link) => (
          <Popover key={link.url}>
            <PopoverTrigger
              openOnHover
              render={<Button size="icon-micro" variant="ghost-muted" aria-label={t(link.label)} />}
            >
              <InfoIcon className="size-3.5" />
            </PopoverTrigger>
            <PopoverPopup side="bottom" align="start">
              <p>
                {link.url === CHATGPT_USAGE_URL
                  ? t(
                      "Cox cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex CLI subscription login to see limits here.",
                    )
                  : link.message && t(link.message)}
              </p>
              <p>{link.accounts.join(", ")}</p>
              <Button
                variant="ghost-muted"
                size="xs"
                onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
              >
                {t("Manage usage")}
                <ExternalLinkIcon className="size-3.5" />
              </Button>
            </PopoverPopup>
          </Popover>
        ))}
      </h2>
      {windows.map((window) => {
        const details = pool.driver === "cursor" ? cursorUsageWindowDetails(window.id) : undefined;
        return (
          <PoolWindowCard
            key={`${window.kind}:${window.id}`}
            pool={window}
            color={color}
            now={now}
            label={details ? t(details.label) : undefined}
            description={details ? t(details.description) : undefined}
          />
        );
      })}
    </section>
  );
}

function QuotaWindowRow({
  window,
  now,
  showUsed,
}: {
  readonly window: HttpQuotaWindow;
  readonly now: number;
  readonly showUsed: boolean;
}) {
  const { t } = useTranslation();
  const left = remainingPercent(window);
  const tone = limitTone(left);
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const usage = t(showUsed ? "{count}% used" : "{count}% left", { count: displayed });
  const reset = localizeResetsIn(formatResetsIn(window, now), t, "full");
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <span className="min-w-0">
          {window.label}
          {window.badge ? (
            <span className="ms-1.5 inline-block max-w-full rounded bg-muted px-1.5 py-0.5 text-xs font-medium">
              {window.badge}
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1 text-xs tabular-nums">
          <span
            className={cn(
              "font-medium whitespace-nowrap",
              tone === "error" && "text-error-foreground",
              tone === "warning" && "text-warning-foreground",
            )}
          >
            {usage}
          </span>
          {reset ? (
            <span className="whitespace-nowrap text-muted-foreground">
              <span aria-hidden>· </span>
              <span>{reset}</span>
            </span>
          ) : null}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={window.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={displayed}
        aria-valuetext={usage}
        className="h-1.5 overflow-hidden rounded-full bg-muted-foreground/20 forced-colors:outline"
      >
        <div
          className={cn(
            "h-full rounded-full forced-colors:bg-[Highlight]",
            tone === "error" ? "bg-error" : tone === "warning" ? "bg-warning" : "bg-foreground/80",
          )}
          style={{ width: `${displayed}%` }}
        />
      </div>
      {window.status || window.detail ? (
        <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          {window.status ? <span>{window.status}</span> : null}
          {window.detail ? <span className="tabular-nums">{window.detail}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export function UsageLimitsPooled({
  presentations,
  now,
  cursorPrompt,
  emptyActions,
}: {
  readonly emptyActions?: ReactNode;
  readonly presentations: LimitPresentations;
  readonly now: number;
  readonly cursorPrompt?: ReactNode;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const { t } = useTranslation();
  const [segmentPopover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const segmentPopoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const quotaSources = collectHttpQuotaSources(presentations);
  const notices = collectLimitNotices(presentations);
  const externalLinks = collectExternalUsageLinks(presentations);
  const cursorPromptAt =
    Math.max(
      pools.findIndex((pool) => pool.driver === "codex"),
      pools.findIndex((pool) => pool.driver === "claudeAgent"),
    ) + 1;
  return (
    <div className="flex flex-col gap-8">
      {pools.length === 0 &&
      notices.length === 0 &&
      !cursorPrompt &&
      externalLinks.length === 0 &&
      quotaSources.length === 0 ? (
        <div>
          <p className="text-sm text-muted-foreground">
            {t("No provider on the selected environments reports subscription limits.")}
          </p>
          {emptyActions}
        </div>
      ) : null}
      <SegmentPopoverContext value={segmentPopover}>
        {pools.map((pool, index) => (
          <Fragment key={pool.driver}>
            {index === cursorPromptAt ? cursorPrompt : null}
            <PoolSection
              pool={pool}
              now={now}
              links={externalLinks.filter((link) => link.driver === pool.driver)}
            />
          </Fragment>
        ))}
      </SegmentPopoverContext>
      <Popover handle={segmentPopover} actionsRef={segmentPopoverActions}>
        {({ payload }) =>
          payload ? (
            <ActiveSegmentPopover
              handle={segmentPopover}
              actions={segmentPopoverActions}
              payload={payload}
              pools={pools}
              presentations={presentations}
            />
          ) : null
        }
      </Popover>
      {quotaSources.map((source) => (
        <section key={source.key} className="min-w-0 space-y-4 rounded-xl border p-4 wrap-anywhere">
          <h2 className="text-sm font-medium">{source.label}</h2>
          {source.quotaAccounts?.map((account) => (
            <div key={account.id} className="space-y-3">
              <h3 className="text-sm font-medium">{account.label}</h3>
              {account.windows.map((window) => (
                <QuotaWindowRow key={window.id} window={window} now={now} showUsed={showUsed} />
              ))}
            </div>
          ))}
        </section>
      ))}
      {externalLinks
        .filter((link) => !pools.some((pool) => pool.driver === link.driver))
        .map((link) => (
          <section
            key={link.url}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
          >
            <div className="flex min-w-0 flex-1 items-center gap-3">
              {link.url === CHATGPT_USAGE_URL ? (
                <OpenAI className="size-5 shrink-0" aria-hidden="true" />
              ) : null}
              <div className="min-w-0 space-y-1">
                <h2 className="text-sm font-medium">{t(link.label)}</h2>
                <p className="text-xs break-words text-muted-foreground">
                  {link.accounts.join(", ")}
                </p>
                <p className="text-xs font-medium text-muted-foreground">
                  {t("Remaining allowance unavailable")}
                </p>
                {link.message ? (
                  <p className="max-w-xl text-xs text-muted-foreground">{t(link.message)}</p>
                ) : null}
                {link.url === CHATGPT_USAGE_URL ? (
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Cox cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex CLI subscription login to see limits here.",
                    )}
                  </p>
                ) : null}
              </div>
            </div>
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
            >
              {t("Manage usage")}
              <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
            </Button>
          </section>
        ))}
      <LimitNotices notices={notices} />
    </div>
  );
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {notices.map((notice) => (
        <AlertTitle key={notice}>{notice}</AlertTitle>
      ))}
    </Alert>
  );
}
