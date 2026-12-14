"use client";
import { useState } from "react";
import { ChevronDown, Check } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { listModels } from "@/lib/client";
import type { ModelInfo } from "@/lib/openai";
import { actions } from "@/lib/store";
import { needsModel, providerInfo, type Settings } from "@/lib/types";

export function ModelPicker({
  settings,
  onOpenSettings,
}: {
  settings: Settings;
  onOpenSettings: () => void;
}) {
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    setError(null);
    listModels(settings)
      .then(setModels)
      .catch((e) => {
        setModels([]);
        setError((e as Error).message);
      });
  };

  const optional = !needsModel(settings);
  // Anthropic lists display names; keep the chosen one's name once the list has loaded.
  const current = models?.find((m) => m.id === settings.model);
  const label = settings.model
    ? (current?.name ?? settings.model)
    : optional
      ? "Loaded model"
      : "Choose a model";

  return (
    <DropdownMenu onOpenChange={(open) => open && refresh()}>
      <DropdownMenuTrigger className="flex h-[30px] max-w-full min-w-0 items-center gap-1 rounded-full px-2.5 text-sm text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[popup-open]:bg-foreground/6 data-[popup-open]:text-foreground">
        <span className="truncate">{label}</span>
        <ChevronDown className="size-3.5 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-72">
        <div className="truncate px-1.5 py-1 text-xs font-medium text-muted-foreground">{providerInfo(settings.provider).name}</div>
        {models === null && (
          <div className="px-2 py-1.5 text-sm text-muted-foreground">
            Loading…
          </div>
        )}
        {error && (
          <div className="px-2 py-1.5 text-sm break-words text-destructive">
            {error}
          </div>
        )}
        {models?.length === 0 && !error && (
          <div className="px-2 py-1.5 text-sm text-muted-foreground">
            No models found on this server.
          </div>
        )}
        {optional && models !== null && !error && (
          <DropdownMenuItem onClick={() => actions.setSettings({ model: "" })}>
            <span className="truncate">Loaded model</span>
            {!settings.model && <Check className="ml-auto size-4" />}
          </DropdownMenuItem>
        )}
        {models?.map((m) => (
          <DropdownMenuItem
            key={m.id}
            onClick={() => actions.setSettings({ model: m.id })}
          >
            <span className="truncate">{m.name ?? m.id}</span>
            {m.id === settings.model && <Check className="ml-auto size-4" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={onOpenSettings}
          className="text-muted-foreground"
        >
          Server settings…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
