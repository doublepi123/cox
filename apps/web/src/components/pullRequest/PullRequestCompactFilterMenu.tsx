import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";

import {
  PullRequestFilterOptionIcon,
  type PullRequestFilterOption,
} from "./PullRequestListFilters";

export function PullRequestCompactFilterMenu<Value extends string>({
  label,
  triggerIcon,
  triggerLabel,
  outlined = false,
  small = false,
  iconOnly = false,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  triggerIcon?: ReactNode;
  triggerLabel?: string;
  outlined?: boolean;
  small?: boolean;
  iconOnly?: boolean;
  value: Value;
  options: ReadonlyArray<PullRequestFilterOption<Value>>;
  onChange: (value: Value) => void;
  className?: string;
}) {
  const current = options.find((option) => option.value === value) ?? options[0];
  if (!current) return null;
  return (
    <Menu>
      <span className={cn("inline-flex min-w-0", className)}>
        <MenuTrigger
          aria-label={triggerLabel || iconOnly ? `${label}: ${current.label}` : label}
          title={iconOnly ? `${label}: ${current.label}` : undefined}
          render={
            outlined ? (
              <Button variant="outline" size={iconOnly ? "icon" : small ? "xs" : "default"} />
            ) : (
              <Button variant="ghost-muted" size="sm" />
            )
          }
        >
          {iconOnly ? (
            <current.Icon aria-hidden className="size-4" />
          ) : triggerLabel ? (
            <>
              {triggerIcon}
              <span>{triggerLabel}</span>
            </>
          ) : (
            <>
              <span className="truncate">{current.label}</span>
              <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
            </>
          )}
        </MenuTrigger>
      </span>
      <MenuPopup align="start" side="bottom">
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as Value)}>
          {options.map((option) => {
            const item = (
              <MenuRadioItem
                key={option.value}
                value={option.value}
                disabled={option.unavailable !== undefined}
                disabledHover
              >
                <span className="flex min-w-0 items-center gap-2">
                  <PullRequestFilterOptionIcon option={option} />
                  {option.label}
                </span>
              </MenuRadioItem>
            );
            return option.unavailable === undefined ? (
              item
            ) : (
              <SharedTooltipTrigger
                key={option.value}
                render={item}
                side="right"
                label={option.unavailable}
                disabled={false}
              />
            );
          })}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
