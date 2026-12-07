import { useTranslation } from "../../i18n";

import { useNowMinute } from "../../hooks/useNowMinute";
import { scheduledRelativeLabel } from "./scheduledTasksSettings.logic";

export function ScheduledRelativeLabel(props: { value: string | null }) {
  const { t } = useTranslation();
  const nowMinute = useNowMinute();
  return scheduledRelativeLabel(props.value, Date.parse(`${nowMinute}:00.000Z`), t);
}
