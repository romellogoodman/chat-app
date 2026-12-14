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
import type { Settings } from "@/lib/types";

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

  return (
    <DropdownMenu onOpenChange={(open) => open && refresh()}>
      <DropdownMenuTrigger className="flex max-w-full items-center gap-1 rounded-lg px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">
        <span className="truncate">{settings.model || "Choose a model"}</span>
        <ChevronDown className="size-3.5 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-72">
        <div className="truncate px-1.5 py-1 text-xs font-medium text-muted-foreground">{settings.baseUrl}</div>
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
        {models?.map((m) => (
          <DropdownMenuItem
            key={m.id}
            onClick={() => actions.setSettings({ model: m.id })}
          >
            <span className="truncate">{m.id}</span>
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
