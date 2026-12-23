import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, HostPressureLevel } from "@t3tools/contracts";
import { useTranslation } from "../../i18n";
import { useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { percentOf, summarizeHostStorage } from "@t3tools/client-runtime/host-storage";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { UsageRow, type UsageTone } from "./ThreadDetailsUsage";

const toneOf = (level: HostPressureLevel | undefined): UsageTone =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;

/** CPU, memory and disk on the machine the thread runs on, colored by whether work there stalls. */
export function ThreadDetailsMachineLoad({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const { t } = useTranslation();
  const result = useAtomValue(serverEnvironment.liveHostResources({ environmentId, input: {} }));
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  // A reconnecting query keeps its last sample, also briefly after it reconnects. Live gauges
  // stay hidden until a sample newer than the one held when the connection dropped arrives.
  const sample = result._tag === "Success" ? result.value : null;
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  if (!connected || sample === null || sample === staleSample) return null;
  const snapshot = sample;
  const usedMemory = snapshot.totalMemoryBytes - snapshot.availableMemoryBytes;
  const storage = summarizeHostStorage(snapshot);
  const cpuTone = toneOf(pressure?.cpu);
  const ioTone = toneOf(pressure?.io);
  const ioDetail = t("Some tasks are waiting for disk reads or writes.");
  return (
    <ThreadDetailsSection
      headingId="thread-details-machine-load-heading"
      title={t("Machine load")}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(1.5rem,1fr)_auto] gap-x-3 text-xs">
        <UsageRow
          label={t("CPU")}
          fill={snapshot.cpuUtilization === null ? null : percentOf(snapshot.cpuUtilization)}
          tone={cpuTone}
          muted
          value={
            snapshot.cpuUtilization === null
              ? t("Unavailable")
              : `${percentOf(snapshot.cpuUtilization)}%`
          }
          tooltip={
            <span className="text-foreground">
              {cpuTone === null
                ? t(snapshot.cpuCount === 1 ? "{count} CPU" : "{count} CPUs", {
                    count: snapshot.cpuCount,
                  })
                : t("Some tasks are waiting for a free CPU.")}
            </span>
          }
        />
        <UsageRow
          label={t("Memory")}
          fill={
            snapshot.totalMemoryBytes > 0 ? percentOf(usedMemory / snapshot.totalMemoryBytes) : null
          }
          tone={toneOf(pressure?.memory)}
          muted
          value={`${formatBytes(usedMemory)} / ${formatBytes(snapshot.totalMemoryBytes)}`}
          tooltip={
            <span className="text-foreground">
              {pressure?.memory === undefined || pressure.memory === "none"
                ? t("{available} available", {
                    available: formatBytes(snapshot.availableMemoryBytes),
                  })
                : t("Agents keep waiting while the system frees up memory.")}
            </span>
          }
        />
        {storage !== null ? (
          <UsageRow
            label={t("Disk")}
            fill={storage.primary.usedPercent}
            tone={toneOf(pressure?.disk)}
            muted
            value={t("{free} free", { free: formatBytes(storage.primary.freeBytes) })}
            tooltip={
              <span className="text-foreground">{t("Where Cox keeps its data and worktrees")}</span>
            }
          />
        ) : null}
        {ioTone !== null ? (
          <UsageRow
            label={t("Disk I/O")}
            fill={null}
            tone={ioTone}
            muted
            value={ioTone === "error" ? t("High wait time") : t("Elevated wait time")}
            description={[ioDetail]}
            tooltip={<span className="text-foreground">{ioDetail}</span>}
          />
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
