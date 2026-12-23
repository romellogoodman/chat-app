"use client";
// Small controls for agent chats: the Chat | Agent switch on a project's home, the approval-mode
// menu and folder chip in the composer, and the pre-flight line (pi, git, the model's context).
import { useEffect, useState } from "react";
import { Bot, ChevronDown, FolderOpen, GitBranch, Globe, MessageSquare, Shield, TriangleAlert } from "lucide-react";
import type { AgentPreflight } from "../../../desktop/bridge";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { MODE_ABOUT, MODE_LABELS } from "@/lib/agent";
import { shortTokens } from "@/lib/context";
import { CANT_OPEN_FOLDER, NO_ANTHROPIC_KEY, NO_MODEL } from "@/lib/messages";
import type { ApprovalMode, Project, Settings } from "@/lib/types";
import { cn } from "@/lib/utils";

const control =
  "no-drag flex h-8 min-w-0 shrink items-center gap-1.5 rounded-lg px-[9px] text-sm whitespace-nowrap text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-[15px]";

export function ChatAgentSwitch({ agent, onChange }: { agent: boolean; onChange: (agent: boolean) => void }) {
  const seg = (on: boolean) =>
    cn(
      "flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-3.5",
      on ? "bg-card text-foreground shadow-[0_0_0_1px_var(--raise-line),0_1px_3px_var(--lift)]" : "text-muted-foreground hover:text-foreground",
    );
  return (
    <RadioGroup
      aria-label="Kind of chat"
      value={agent}
      onValueChange={(v) => onChange(v)}
      className="ml-2 flex rounded-[9px] bg-muted p-0.5"
    >
      <RadioGroupItem value={false} className={seg(!agent)}>
        <MessageSquare /> Chat
      </RadioGroupItem>
      <RadioGroupItem value={true} className={seg(agent)}>
        <Bot /> Agent
      </RadioGroupItem>
    </RadioGroup>
  );
}

export function ModeMenu({
  mode,
  onChange,
  network,
  onNetworkChange,
}: {
  mode: ApprovalMode;
  onChange: (mode: ApprovalMode) => void;
  network: boolean;
  onNetworkChange: (network: boolean) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(control, "shrink-0")}>
        <Shield className="shrink-0" /> <span className="truncate">{MODE_LABELS[mode]}</span>
        {network && <Globe aria-label="Network allowed" />} <ChevronDown className="!size-3.5 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Before the agent acts</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={mode} onValueChange={(v) => onChange(v as ApprovalMode)}>
            {(Object.keys(MODE_LABELS) as ApprovalMode[]).map((m) => (
              <DropdownMenuRadioItem key={m} value={m}>
                <span className="flex flex-col">
                  <span>{MODE_LABELS[m]}</span>
                  <span className="text-xs text-muted-foreground">{MODE_ABOUT[m]}</span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuCheckboxItem checked={network} onCheckedChange={(on) => onNetworkChange(on)}>
            <span className="flex flex-col">
              <span>Allow network</span>
              <span className="text-xs text-muted-foreground">Shell commands can download and connect</span>
            </span>
          </DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FolderChip({ project, onError }: { project: Project; onError: (message: string) => void }) {
  return (
    <button
      type="button"
      title={project.folder}
      // A folder that's gone says so under the message box.
      onClick={() => void window.chatAppDesktop?.openProjectFolder?.(project.id).catch(() => onError(CANT_OPEN_FOLDER))}
      // The header names the project and opens the folder too, so this goes first when space is short.
      className={cn(control, "@max-xl:hidden")}
    >
      <FolderOpen className="shrink-0" /> <span className="max-w-32 truncate">{project.name}</span>
    </button>
  );
}

/** Checks what an agent chat in this project needs; null while checking or off the desktop. */
export function usePreflight(project: Project | undefined, settings: Settings, enabled: boolean) {
  const [result, setResult] = useState<AgentPreflight | null>(null);
  const projectId = project?.id;
  const folder = project?.folder;
  const { provider, baseUrl, apiKey, model } = settings;
  useEffect(() => {
    const check = window.chatAppDesktop?.agentPreflight;
    if (!enabled || !projectId || !folder || !check) return;
    let live = true;
    check(projectId, { provider: provider === "anthropic" ? "anthropic" : "openai", baseUrl, apiKey, model }).then(
      (r) => live && setResult(r),
      () => live && setResult(null),
    );
    return () => {
      live = false;
    };
  }, [enabled, projectId, folder, provider, baseUrl, apiKey, model]);
  return enabled ? result : null;
}

/** Agents need room: below this, warn (pi's prompt and tools come first). */
const SMALL_CONTEXT = 16_384;

/** One quiet line under the composer: what the agent will work with, or what's missing. */
export function PreflightLine({ preflight, settings }: { preflight: AgentPreflight | null; settings: Settings }) {
  if (!preflight) return null;
  const warn = (text: React.ReactNode) => (
    <p className="mt-2 flex items-start gap-1.5 px-1 text-xs text-amber-700 dark:text-amber-300">
      <TriangleAlert className="mt-px size-3.5 shrink-0" /> <span>{text}</span>
    </p>
  );
  if (!preflight.pi)
    return warn(
      <>
        Agent chats run pi, which isn&apos;t installed. In Terminal: <code className="font-mono">{preflight.installHint}</code>
      </>,
    );
  if (!settings.model && settings.provider !== "anthropic") return warn(NO_MODEL);
  if (settings.provider === "anthropic" && !settings.apiKey) return warn(NO_ANTHROPIC_KEY);
  const lines: React.ReactNode[] = [];
  const g = preflight.git;
  const info = (
    <p className="mt-2 flex items-center gap-1.5 px-1 text-xs text-faint">
      <GitBranch className="size-3.5" />
      {g.repo
        ? `${g.branch ?? "detached"} · ${g.changed ? `${g.changed} uncommitted` : "clean"} · ${g.files} files${g.ignored ? ` (${g.ignored} ignored)` : ""}`
        : "Not a git repository: changes can't be undone"}
      {preflight.context ? ` · ${shortTokens(preflight.context)} context` : ""}
    </p>
  );
  lines.push(info);
  if (preflight.context && preflight.context < SMALL_CONTEXT) {
    const bigger = preflight.larger[0];
    lines.push(
      warn(
        `${settings.model} has ${shortTokens(preflight.context)} of context, tight for an agent (its prompt and tools come first).${bigger ? ` ${bigger.id} is loaded with ${shortTokens(bigger.context)}.` : ""}`,
      ),
    );
  }
  return <>{lines.map((l, i) => <div key={i}>{l}</div>)}</>;
}
