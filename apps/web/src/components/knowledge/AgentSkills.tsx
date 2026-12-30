import {
  TASK_PINNED_SKILL_LIMIT,
  type ServerProviderSkill,
  type TaskRole,
} from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, PuzzleIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export function AgentSkills({
  available,
  value,
  disabled,
  change,
}: {
  available: readonly ServerProviderSkill[];
  value: TaskRole["skills"];
  disabled: boolean;
  change: (skills: TaskRole["skills"]) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [previous, setPrevious] = useState<readonly string[]>([]);
  const all = value === "all";
  const pinned = all ? [] : value;
  const catalog = new Map(available.map((skill) => [skill.name, skill]));
  const missing = pinned.filter((name) => !catalog.has(name));
  const names = [...missing, ...catalog.keys()];
  const term = query.trim().toLowerCase();
  const matches = names.filter((name) => {
    const item = catalog.get(name);
    return [name, item?.displayName, item?.shortDescription, item?.description].some((field) =>
      field?.toLowerCase().includes(term),
    );
  });
  return (
    <section className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-medium">
          <PuzzleIcon className="size-4 text-muted-foreground" /> {t("Skills")}
        </span>
        <ToggleGroup
          size="default"
          aria-label={t("Skills")}
          value={[all ? "all" : "pinned"]}
          disabled={disabled}
          onValueChange={([mode]) => {
            if (!mode) return;
            if (mode === "all") setPrevious(pinned);
            change(mode === "all" ? "all" : previous);
            setQuery("");
            setExpanded(false);
          }}
        >
          <Toggle value="all">{t("All skills")}</Toggle>
          <Toggle value="pinned">{t("Pick skills")}</Toggle>
        </ToggleGroup>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs leading-relaxed text-muted-foreground">
        {all ? (
          <>
            <span>{t("Use skills as needed, including newly added skills.")}</span>
            {catalog.size > 0 && (
              <Button
                size="sm-touch"
                variant="ghost"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {t("{count} available", { count: catalog.size })}
                <ChevronDownIcon className={expanded ? "size-4 rotate-180" : "size-4"} />
              </Button>
            )}
          </>
        ) : (
          <>
            <span>
              {t("Include these skills in every request. {count}/{limit}", {
                count: pinned.length,
                limit: TASK_PINNED_SKILL_LIMIT,
              })}
            </span>
            {pinned.length > 0 && (
              <Button size="sm-touch" variant="ghost" onClick={() => change([])}>
                {t("Clear")}
              </Button>
            )}
          </>
        )}
      </div>
      {(!all || expanded) &&
        (names.length ? (
          <>
            <Input
              type="search"
              aria-label={t("Search skills")}
              placeholder={t("Search skills")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="max-h-48 min-w-0 overflow-y-auto overscroll-contain rounded-lg border">
              {matches.map((name) => {
                const item = catalog.get(name);
                const selected = pinned.includes(name);
                const description = item?.shortDescription ?? item?.description;
                return (
                  <label
                    key={name}
                    className="flex min-h-11 items-center gap-2 px-3 py-2 text-sm wrap-anywhere hover:bg-muted/60 has-enabled:cursor-pointer"
                  >
                    {all ? (
                      <CheckIcon className="size-4 shrink-0 text-primary" />
                    ) : (
                      <Checkbox
                        aria-label={name}
                        checked={selected}
                        disabled={
                          disabled ||
                          (!selected &&
                            (pinned.length >= TASK_PINNED_SKILL_LIMIT || name.length > 512))
                        }
                        onCheckedChange={(checked) =>
                          change(checked ? [...pinned, name] : pinned.filter((s) => s !== name))
                        }
                      />
                    )}
                    <span className="grid min-w-0 gap-0.5">
                      {name}
                      {!item ? (
                        <span className="text-xs text-warning-foreground">{t("Unavailable")}</span>
                      ) : description ? (
                        <span className="line-clamp-2 text-xs text-muted-foreground">
                          {description}
                        </span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
              {!matches.length && (
                <p className="p-3 text-sm text-muted-foreground">{t("No matching skills")}</p>
              )}
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t("No skills available")}</p>
        ))}
    </section>
  );
}
