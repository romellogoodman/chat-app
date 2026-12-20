"use client";
// The pieces Settings is made of: a row (label and grey hint on the left, the control on the
// right), the menu, field and button styles of its controls, and the search highlight.
import { Fragment, type ReactNode } from "react";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/** One setting. Sections build a list of these, so search can filter them across sections. */
export type RowSpec = {
  id: string;
  label: string;
  /** Grey text under the label; searched. */
  hint?: string;
  /** Under the hint, not searched: a result, a status or an error about this row's control. */
  note?: ReactNode;
  noteTone?: "error" | "ok";
  /** More words search should find this row by. */
  keywords?: string;
  /** Right side. */
  control?: ReactNode;
  /** Full width, under the row (a prompt's text). */
  below?: ReactNode;
  /** A sub-heading shown before this row. */
  sub?: string;
};

/** Every word of the query is somewhere in the row (or its section's name). */
export function rowMatches(row: RowSpec, section: string, words: string[]) {
  const hay = `${row.label} ${row.hint ?? ""} ${row.keywords ?? ""} ${section}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** The query's words marked in the text. */
export function Highlight({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  const parts = text.split(pattern);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 ? (
          <mark key={i} className="rounded-[3px] bg-amber-200/70 px-0.5 text-inherit dark:bg-amber-400/25">
            {part}
          </mark>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

export function Row({ row, words }: { row: RowSpec; words: string[] }) {
  return (
    <div data-row className="border-b border-border py-3.5 last:border-b-0">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
        <div className="min-w-0 flex-1">
          <div className="text-sm">
            <Highlight text={row.label} words={words} />
          </div>
          {row.hint && (
            <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">
              <Highlight text={row.hint} words={words} />
            </p>
          )}
          {row.note && (
            <div
              role={row.noteTone === "error" ? "alert" : "status"}
              className={cn(
                "mt-1.5 text-[13px] leading-snug break-words",
                row.noteTone === "error" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {row.note}
            </div>
          )}
        </div>
        {row.control && <div className="flex shrink-0 items-center gap-1.5 sm:max-w-[55%]">{row.control}</div>}
      </div>
      {row.below && <div className="mt-3">{row.below}</div>}
    </div>
  );
}

/** Quiet controls: a filled field, no border, a ring only when the keyboard is on it. */
export const field =
  "h-8 rounded-lg bg-foreground/[0.045] px-2.5 text-sm outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/50 dark:bg-foreground/[0.07]";

export const button =
  "inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-sm whitespace-nowrap outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 dark:border-input [&_svg]:size-3.5";

export type Choice<T extends string> = { value: T; label: string; detail?: string; disabled?: boolean };

/** A menu that opens on the current choice, which is ticked. */
export function Select<T extends string>({
  value,
  choices,
  onChange,
  label,
  className,
  mono,
  footer,
}: {
  value: T;
  choices: Choice<T>[];
  onChange: (value: T) => void;
  /** For screen readers: what this menu sets. */
  label: string;
  className?: string;
  /** Model ids read better in the mono face. */
  mono?: boolean;
  footer?: ReactNode;
}) {
  const current = choices.find((c) => c.value === value);
  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={(v) => v !== null && onChange(v as T)}
      items={choices.map((c) => ({ value: c.value, label: c.label }))}
    >
      <SelectPrimitive.Trigger
        aria-label={label}
        className={cn(
          field,
          "flex max-w-full min-w-0 items-center gap-2 text-left hover:bg-foreground/[0.07] data-[popup-open]:bg-foreground/[0.07] dark:hover:bg-foreground/10",
          mono && "font-mono text-[13px]",
          className,
        )}
      >
        <span className="min-w-0 flex-1 truncate">{current?.label ?? value}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Positioner className="z-[60] outline-none" sideOffset={4} alignItemWithTrigger={false} align="end">
          <SelectPrimitive.Popup className="max-h-[min(var(--available-height),22rem)] min-w-[max(var(--anchor-width),12rem)] max-w-[min(28rem,calc(100vw-2rem))] origin-(--transform-origin) overflow-y-auto rounded-xl bg-popover p-1.5 text-popover-foreground shadow-[0_8px_28px_var(--lift)] ring-1 ring-foreground/10 outline-none dark:shadow-[0_8px_28px_rgb(0_0_0/0.35)]">
            <SelectPrimitive.List>
              {choices.map((c) => (
                <SelectPrimitive.Item
                  key={c.value}
                  value={c.value}
                  disabled={c.disabled}
                  className="flex cursor-default items-center gap-2 rounded-lg py-1.5 pr-2 pl-2.5 text-sm outline-none select-none data-disabled:opacity-50 data-highlighted:bg-accent"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <SelectPrimitive.ItemText className={cn("truncate", mono && c.value && "font-mono text-[13px]")}>
                      {c.label}
                    </SelectPrimitive.ItemText>
                    {c.detail && <span className="text-xs text-muted-foreground">{c.detail}</span>}
                  </span>
                  <SelectPrimitive.ItemIndicator className="shrink-0">
                    <Check className="size-4" />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.List>
            {footer && <div className="mt-1 border-t border-border pt-1">{footer}</div>}
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

/** Two to four choices side by side (Theme). */
export function Segmented<T extends string>({
  value,
  choices,
  onChange,
  label,
}: {
  value: T;
  choices: Choice<T>[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-lg bg-foreground/[0.045] p-0.5 dark:bg-foreground/[0.07]">
      {choices.map((c) => (
        <button
          key={c.value}
          type="button"
          role="radio"
          aria-checked={c.value === value}
          onClick={() => onChange(c.value)}
          className="h-7 rounded-md px-3 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-[0_1px_2px_rgb(0_0_0/0.08)] dark:aria-checked:bg-foreground/15"
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-sans text-xs text-foreground dark:bg-foreground/10">
      {children}
    </kbd>
  );
}

/** On or off (Dictate anywhere). */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative h-[22px] w-[38px] shrink-0 rounded-full bg-foreground/15 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 aria-checked:bg-primary"
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-[2px] left-[2px] size-[18px] rounded-full bg-background shadow-[0_1px_2px_rgb(0_0_0/0.2)] transition-transform motion-reduce:transition-none",
          checked && "translate-x-4",
        )}
      />
    </button>
  );
}
