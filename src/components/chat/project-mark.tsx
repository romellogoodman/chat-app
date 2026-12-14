"use client";
// A project's mark: a small tile tinted with its color, holding its icon or its initials.
import { initials, projectColor, projectIcon } from "@/lib/project-theme";
import type { Project } from "@/lib/types";
import { cn } from "@/lib/utils";

const SIZES = {
  sm: { box: "size-[18px] rounded-[5px] text-[9px]", icon: "size-3" },
  md: { box: "size-6 rounded-md text-[11px]", icon: "size-3.5" },
  lg: { box: "size-9 rounded-[9px] text-sm", icon: "size-5" },
  xl: { box: "size-12 rounded-xl text-lg", icon: "size-6" },
} as const;

export function ProjectMark({
  project,
  size = "md",
  className,
}: {
  project: Pick<Project, "name" | "icon" | "color">;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const Icon = projectIcon(project.icon)?.Icon;
  const color = projectColor(project.color)?.id;
  const s = SIZES[size];
  return (
    <span
      aria-hidden
      data-project-color={color}
      className={cn(
        "inline-flex shrink-0 items-center justify-center font-semibold tracking-tight select-none",
        color ? "bg-project-soft text-project-ink" : "bg-foreground/8 text-muted-foreground",
        s.box,
        className,
      )}
    >
      {Icon ? <Icon className={s.icon} strokeWidth={2} /> : initials(project.name)}
    </span>
  );
}
