import { ArrowRightIcon, InfoIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import type { OmpRoleModel } from "./OmpRoleRow";
import {
  applyOmpRoleRecommendations,
  concreteOmpRoleRecommendation,
  OMP_CONFIGURABLE_RECOMMENDATION_ROLES,
  ompSelectorRole,
  resolveOmpRoleModel,
  type OmpRecommendationMode,
  type OmpRecommendedSelector,
  type OmpSettingsDraft,
} from "./ompSettings.logic";

const STANDALONE_INFORMATION_ROLES = ["image", "web"] as const;

export function OmpRecommendationDialog({
  managed,
  models,
  draft,
  recommendations,
  roleTitle,
  onClose,
  onConfirm,
}: {
  readonly managed: boolean;
  readonly models: readonly OmpRoleModel[];
  readonly draft: OmpSettingsDraft;
  readonly recommendations: Readonly<Record<string, OmpRecommendedSelector>>;
  readonly roleTitle: (role: string) => string;
  readonly onClose: () => void;
  readonly onConfirm: (mode: OmpRecommendationMode, roles: readonly string[]) => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<OmpRecommendationMode>("fill-unset");
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        OMP_CONFIGURABLE_RECOMMENDATION_ROLES.filter(
          (role) => concreteOmpRoleRecommendation(recommendations[role]) !== undefined,
        ),
      ),
  );
  const roles = managed
    ? OMP_CONFIGURABLE_RECOMMENDATION_ROLES
    : [...OMP_CONFIGURABLE_RECOMMENDATION_ROLES, ...STANDALONE_INFORMATION_ROLES];
  const modelSlugs = models.map((model) => model.slug);
  const modelLabel = (model: OmpRoleModel | undefined, fallback: string) => {
    if (!model) return fallback;
    const name = model.recommendationName ?? model.name;
    return model.serviceName
      ? t("{model} ({service})", { model: name, service: model.serviceName })
      : name;
  };
  const recommendationLabel = (role: string) => {
    const recommendation = concreteOmpRoleRecommendation(recommendations[role]);
    if (!recommendation) return undefined;
    return modelLabel(
      models.find((model) => model.slug === recommendation.selector),
      recommendation.selector,
    );
  };
  const currentLabel = (role: string) => {
    const selector = draft.roleModels[role]?.trim();
    if (!selector) return undefined;
    const resolved = resolveOmpRoleModel(role, draft.roleModels, modelSlugs);
    if (resolved && !resolved.target.startsWith("@")) {
      return modelLabel(
        models.find((model) => model.slug === resolved.target),
        resolved.target,
      );
    }
    const reference = ompSelectorRole(selector, modelSlugs);
    return reference ? t("Follow {role}", { role: roleTitle(reference) }) : selector;
  };
  const nextDraft = applyOmpRoleRecommendations(draft, recommendations, {
    mode,
    roles: [...selected],
  });
  const changeCount = OMP_CONFIGURABLE_RECOMMENDATION_ROLES.filter(
    (role) => nextDraft.roleModels[role] !== draft.roleModels[role],
  ).length;
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogPopup width="2xl" bottomStickOnMobile={false}>
        <DialogHeader>
          <DialogTitle>{t("Preview OMP recommended models")}</DialogTitle>
          <DialogDescription>
            {managed
              ? t(
                  "Without Cox's picks, these roles use Oh My Pi's own inheritance, which usually ends at the main model on bound instances.",
                )
              : t("On independent instances, Oh My Pi picks these recommendations itself.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <section className="grid gap-2" aria-label={t("How to apply recommendations")}>
            <h3 className="text-xs font-medium text-foreground">
              {t("How to apply recommendations")}
            </h3>
            <RadioGroup
              aria-label={t("How to apply recommendations")}
              value={mode}
              onValueChange={(value) => setMode(value === "overwrite" ? "overwrite" : "fill-unset")}
              layout="responsive-cards"
            >
              <label className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-input bg-background px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50 has-data-checked:border-primary has-data-checked:bg-primary/6">
                <Radio value="fill-unset" aria-label={t("Only fill roles that are not set")} />
                <span>{t("Only fill roles that are not set")}</span>
              </label>
              <label className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-input bg-background px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50 has-data-checked:border-primary has-data-checked:bg-primary/6">
                <Radio value="overwrite" aria-label={t("Overwrite all with recommendations")} />
                <span>{t("Overwrite all with recommendations")}</span>
              </label>
            </RadioGroup>
          </section>
          <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
            {roles.map((role) => {
              const title = roleTitle(role);
              const proposed = recommendationLabel(role);
              const current = currentLabel(role);
              const configurable = (
                OMP_CONFIGURABLE_RECOMMENDATION_ROLES as readonly string[]
              ).includes(role);
              const checked = selected.has(role);
              return (
                <li key={role} className="min-w-0 p-3">
                  <div className="flex min-w-0 items-start gap-3">
                    {configurable && proposed ? (
                      <span className="mt-0.5 inline-flex">
                        <Checkbox
                          aria-label={t("Use recommendation for {role}", { role: title })}
                          checked={checked}
                          onCheckedChange={(next) => {
                            const updated = new Set(selected);
                            if (next === true) updated.add(role);
                            else updated.delete(role);
                            setSelected(updated);
                          }}
                        />
                      </span>
                    ) : (
                      <InfoIcon
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                    )}
                    <div className="grid min-w-0 flex-1 gap-1.5">
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                        <h4 className="text-sm font-medium text-foreground">{title}</h4>
                        {!configurable ? (
                          <span className="text-xs text-muted-foreground">
                            {t("Oh My Pi picks this itself")}
                          </span>
                        ) : null}
                      </div>
                      {proposed ? (
                        <p className="min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">
                          {proposed}
                        </p>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          {t("No suitable model found; inherit Oh My Pi instead.")}
                        </p>
                      )}
                      {configurable && current && proposed ? (
                        <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <span className="[overflow-wrap:anywhere]">{current}</span>
                          <ArrowRightIcon className="size-3 shrink-0" aria-hidden />
                          <span className="text-foreground [overflow-wrap:anywhere]">
                            {proposed}
                          </span>
                        </p>
                      ) : null}
                      {configurable && current && mode === "fill-unset" ? (
                        <p className="text-xs text-muted-foreground">
                          {t("Already customized; this mode keeps the current model.")}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="rounded-lg bg-muted/45 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
            {t("This only changes the draft. Click Apply Oh My Pi settings afterwards to save it.")}
          </p>
        </DialogPanel>
        <DialogFooter layout="between">
          <p className="self-center text-xs text-muted-foreground" role="status">
            {changeCount > 0
              ? t("{count} role models will change", { count: changeCount })
              : t("No role models will change")}
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <DialogClose render={<Button size="sm" variant="outline" />}>{t("Cancel")}</DialogClose>
            <Button
              size="sm"
              disabled={changeCount === 0}
              onClick={() => {
                onConfirm(mode, [...selected]);
                onClose();
              }}
            >
              {t("Add recommendations to draft")}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
