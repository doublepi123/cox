import { ArrowRightIcon } from "lucide-react";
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
import { OMP_SELECT_CLASS_NAME, type OmpRoleModel } from "./OmpRoleRow";
import {
  applyOmpRoleRecommendations,
  concreteOmpRoleRecommendation,
  OMP_CONFIGURABLE_RECOMMENDATION_ROLES,
  ompSelectorRole,
  resolveOmpInheritedRoleModel,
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
  currentAutomaticRecommendations = recommendations,
  roleTitle,
  onClose,
  onConfirm,
}: {
  readonly managed: boolean;
  readonly models: readonly OmpRoleModel[];
  readonly draft: OmpSettingsDraft;
  readonly recommendations: Readonly<Record<string, OmpRecommendedSelector>>;
  readonly currentAutomaticRecommendations?: Readonly<Record<string, OmpRecommendedSelector>>;
  readonly roleTitle: (role: string) => string;
  readonly onClose: () => void;
  readonly onConfirm: (
    mode: OmpRecommendationMode,
    roles: readonly string[],
    manualSelections: Readonly<Record<string, string | undefined>>,
  ) => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<OmpRecommendationMode>("fill-unset");
  const [manualSelections, setManualSelections] = useState<Record<string, string | undefined>>({});
  const precheckedRoles = (nextMode: OmpRecommendationMode) =>
    OMP_CONFIGURABLE_RECOMMENDATION_ROLES.filter(
      (role) =>
        concreteOmpRoleRecommendation(recommendations[role]) !== undefined &&
        (nextMode === "overwrite" || !draft.roleModels[role]?.trim()),
    );
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(precheckedRoles("fill-unset")),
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
  const selectorLabel = (selector: string) =>
    modelLabel(
      models.find((model) => model.slug === selector),
      selector,
    );
  const currentLabel = (role: string) => {
    const selector = draft.roleModels[role]?.trim();
    if (!selector) return undefined;
    const resolved = resolveOmpRoleModel(role, draft.roleModels, modelSlugs);
    if (resolved && !resolved.target.startsWith("@")) return selectorLabel(resolved.target);
    const reference = ompSelectorRole(selector, modelSlugs);
    return reference ? t("Follow {role}", { role: roleTitle(reference) }) : selector;
  };
  const hasAnyRecommendation = roles.some(
    (role) => concreteOmpRoleRecommendation(recommendations[role]) !== undefined,
  );
  const recommendedRoles = OMP_CONFIGURABLE_RECOMMENDATION_ROLES.filter(
    (role) => concreteOmpRoleRecommendation(recommendations[role]) !== undefined,
  );
  const allRecommendationsExplicit =
    recommendedRoles.length > 0 &&
    recommendedRoles.every((role) => draft.roleModels[role] === recommendations[role]?.selector);
  const nextDraft = applyOmpRoleRecommendations(draft, recommendations, {
    mode,
    roles: [...selected],
    manualSelections,
  });
  const changedRoles = [
    ...new Set([...Object.keys(draft.roleModels), ...Object.keys(nextDraft.roleModels)]),
  ].filter((role) => draft.roleModels[role] !== nextDraft.roleModels[role]);
  const changeCount = changedRoles.length;
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogPopup width="2xl" bottomStickOnMobile={false}>
        <DialogHeader>
          <DialogTitle>{t("Preview OMP recommended models")}</DialogTitle>
          <DialogDescription>
            {t(
              "Choose models for these roles from OMP's official recommendations, or pick each one manually.",
            )}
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
              onValueChange={(value) => {
                const nextMode = value === "overwrite" ? "overwrite" : "fill-unset";
                setMode(nextMode);
                const nextSelected = new Set<string>(precheckedRoles(nextMode));
                for (const role of Object.keys(manualSelections)) nextSelected.add(role);
                setSelected(nextSelected);
              }}
              layout="responsive-cards"
            >
              <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-input bg-background px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50 has-data-checked:border-primary has-data-checked:bg-primary/6">
                <Radio value="fill-unset" aria-label={t("Only fill roles that are not set")} />
                <span>{t("Only fill roles that are not set")}</span>
              </label>
              <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-input bg-background px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50 has-data-checked:border-primary has-data-checked:bg-primary/6">
                <Radio value="overwrite" aria-label={t("Overwrite all with recommendations")} />
                <span>{t("Overwrite all with recommendations")}</span>
              </label>
            </RadioGroup>
          </section>
          {!hasAnyRecommendation ? (
            <p
              role="status"
              className="rounded-lg bg-muted/35 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
            >
              {t(
                "No official recommendations match this catalog. You can still choose models manually.",
              )}
            </p>
          ) : allRecommendationsExplicit ? (
            <p
              role="status"
              className="rounded-lg bg-muted/35 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
            >
              {t(
                "All recommended models are already set explicitly. You can choose a different model for any role.",
              )}
            </p>
          ) : null}
          <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
            {roles.map((role) => {
              const title = roleTitle(role);
              const recommendation = concreteOmpRoleRecommendation(recommendations[role]);
              const manual = Object.hasOwn(manualSelections, role);
              const proposedSelector = manual ? manualSelections[role] : recommendation?.selector;
              const proposed = proposedSelector ? selectorLabel(proposedSelector) : undefined;
              const explicit = draft.roleModels[role]?.trim();
              const automatic = resolveOmpInheritedRoleModel(
                role,
                draft.roleModels,
                currentAutomaticRecommendations,
                managed && draft.autoRoleModels !== false,
              );
              const automaticSelector =
                !explicit && automatic?.recommended ? automatic.selector : undefined;
              const automaticLabel = automaticSelector
                ? t("Current: automatic · {model}", {
                    model: selectorLabel(automaticSelector),
                  })
                : undefined;
              const sameAutomaticPick =
                automaticSelector !== undefined && proposedSelector === automaticSelector;
              const current = automaticLabel ?? currentLabel(role);
              const configurable = (
                OMP_CONFIGURABLE_RECOMMENDATION_ROLES as readonly string[]
              ).includes(role);
              const checked = selected.has(role);
              return (
                <li key={role} className="min-w-0 p-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <label className="flex min-h-11 w-11 shrink-0 items-start justify-center pt-1">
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
                    </label>
                    <div className="grid min-w-0 flex-1 gap-1.5">
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                        <h4 className="text-sm font-medium text-foreground">{title}</h4>
                        {!configurable ? (
                          <span className="text-xs text-muted-foreground">
                            {t("Oh My Pi picks this itself")}
                          </span>
                        ) : null}
                      </div>
                      {recommendation ? (
                        <p className="min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">
                          {t("Recommended: {model}", {
                            model: selectorLabel(recommendation.selector),
                          })}
                        </p>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          {t(
                            "No current models match the OMP recommendations. Choose a model below manually.",
                          )}
                        </p>
                      )}
                      {sameAutomaticPick ? (
                        <div className="grid gap-1 text-xs text-muted-foreground">
                          {automaticLabel ? <p>{automaticLabel}</p> : null}
                          <p>{t("Already using the recommended model automatically")}</p>
                        </div>
                      ) : current && proposed ? (
                        <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <span className="[overflow-wrap:anywhere]">{current}</span>
                          <ArrowRightIcon className="size-3 shrink-0" aria-hidden />
                          <span className="text-foreground [overflow-wrap:anywhere]">
                            {proposed}
                          </span>
                        </p>
                      ) : automaticLabel ? (
                        <p className="text-xs text-muted-foreground">{automaticLabel}</p>
                      ) : null}
                      {explicit && mode === "fill-unset" && !manual ? (
                        <p className="text-xs text-muted-foreground">
                          {t("Already customized; this mode keeps the current model.")}
                        </p>
                      ) : null}
                      <label className="grid min-w-0 gap-1 pt-1">
                        <span className="sr-only">{t("Model for {role}", { role: title })}</span>
                        <select
                          aria-label={t("Model for {role}", { role: title })}
                          className={OMP_SELECT_CLASS_NAME}
                          value={proposedSelector ?? ""}
                          onChange={(event) => {
                            const selector = event.target.value;
                            setManualSelections((currentSelections) => ({
                              ...currentSelections,
                              [role]: selector,
                            }));
                            setSelected((currentSelected) => {
                              const updated = new Set(currentSelected);
                              updated.add(role);
                              return updated;
                            });
                          }}
                        >
                          <option value="">{t("Let Oh My Pi decide")}</option>
                          {models.map((model) => (
                            <option key={model.slug} value={model.slug}>
                              {selectorLabel(model.slug)}
                            </option>
                          ))}
                        </select>
                      </label>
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
              ? changeCount === 1
                ? t("1 role will change")
                : t("{count} roles will change", { count: changeCount })
              : t(
                  "Recommendations are already in use, so no changes are needed. You can also choose a model manually for any role above.",
                )}
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <DialogClose render={<Button size="xl" variant="outline" />}>{t("Cancel")}</DialogClose>
            <Button
              size="xl"
              disabled={changeCount === 0}
              onClick={() => {
                onConfirm(mode, [...selected], manualSelections);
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
