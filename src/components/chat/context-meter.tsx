"use client";
// Under the composer in a project chat: how much of the project the next send carries
// ("3 of 7 files · 5.2k of 8k tokens"), and the context size it's fitted to, per model.
import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CONTEXT_CHOICES, contextLength, shortTokens, type ContextPlan } from "@/lib/context";
import { historyTokens, projectContext } from "@/lib/projects";
import { actions } from "@/lib/store";
import type { Message, Project, Settings } from "@/lib/types";

export function ContextMeter({
  project,
  settings,
  messages,
  onEditProject,
}: {
  project: Project;
  settings: Settings;
  messages: Message[];
  onEditProject: () => void;
}) {
  const [plan, setPlan] = useState<ContextPlan | null>(null);
  const context = contextLength(settings);
  // Recount when the project, the model's context or the conversation's length changes.
  const count = messages.length;
  useEffect(() => {
    let live = true;
    projectContext(project, settings, messages).then(
      (p) => live && setPlan(p),
      () => live && setPlan(null),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- messages are counted, not watched
  }, [project, settings.model, settings.systemPrompt, context, count]);

  if (!plan || (!plan.files && !project.instructions.trim())) return null;
  // The conversation's share too, so the number is what the next send fills.
  const used = plan.tokens + historyTokens(settings, messages);
  const label = plan.files
    ? `${plan.sent.length} of ${plan.files} ${plan.files === 1 ? "file" : "files"} sent`
    : "Instructions sent";

  return (
    <div className="mt-2 flex items-center gap-1 px-1 text-xs text-faint">
      <button
        type="button"
        onClick={onEditProject}
        title={plan.left.length ? `Not sent: ${plan.left.join(", ")}` : undefined}
        className="rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {project.name} · {label}
      </button>
      <span>·</span>
      <DropdownMenu>
        <DropdownMenuTrigger className="flex items-center gap-0.5 rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
          {shortTokens(used)} of {shortTokens(context)} tokens
          <ChevronDown className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Context size of {settings.model || "the loaded model"}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={String(context)}
              onValueChange={(v) =>
                actions.setSettings({
                  contextLengths: { ...settings.contextLengths, [settings.model || "*"]: Number(v) },
                })
              }
            >
              {CONTEXT_CHOICES.map((n) => (
                <DropdownMenuRadioItem key={n} value={String(n)}>
                  {shortTokens(n)} tokens
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
