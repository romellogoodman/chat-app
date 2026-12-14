"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { listModels } from "@/lib/client";
import type { ModelInfo } from "@/lib/openai";
import { actions } from "@/lib/store";
import { PRESETS, type Connection, type Settings } from "@/lib/types";
import { cn } from "@/lib/utils";

export function SettingsDialog({
  open,
  onOpenChange,
  settings,
  proxy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: Settings;
  proxy: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {/* Mounted only while open, so each opening starts from the saved settings. */}
        <SettingsForm
          settings={settings}
          proxy={proxy}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function SettingsForm({
  settings,
  proxy,
  onDone,
}: {
  settings: Settings;
  proxy: boolean;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(settings);
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);

  const patch = (p: Partial<Settings>) => setDraft((d) => ({ ...d, ...p }));

  // Asks the server in the form (not the saved one) for its models; the newest request wins.
  const load = useCallback((target: Settings) => {
    const id = ++request.current;
    listModels(target)
      .then((list) => {
        if (id !== request.current) return;
        setModels(list);
        setError(null);
        setDraft((d) =>
          d.model || !list.length
            ? d
            : {
                ...d,
                model: (list.find((m) => !/embed/i.test(m.id)) ?? list[0]).id,
              },
        );
      })
      .catch((e) => {
        if (id !== request.current) return;
        setModels(null);
        setError((e as Error).message);
      })
      .finally(() => id === request.current && setLoading(false));
  }, []);

  const reload = (target = draft) => {
    setLoading(true);
    load(target);
  };

  useEffect(() => load(settings), [load, settings]);

  const save = () => {
    actions.setSettings({ ...draft, baseUrl: draft.baseUrl.trim() });
    onDone();
  };

  const connections: { value: Connection; label: string }[] = [
    { value: "auto", label: "Automatic" },
    { value: "server", label: "Through this app" },
    { value: "browser", label: "From the browser" },
  ];

  return (
    <>
      <DialogHeader>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription>
          Point the app at any server that speaks the OpenAI API.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-5">
        <div className="grid gap-2">
          <Label htmlFor="baseUrl">Server URL</Label>
          <Input
            id="baseUrl"
            value={draft.baseUrl}
            onChange={(e) => patch({ baseUrl: e.target.value })}
            onBlur={() => draft.baseUrl !== settings.baseUrl && reload()}
            placeholder="http://localhost:11434/v1"
            spellCheck={false}
          />
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => {
                  const next = { ...draft, baseUrl: p.baseUrl };
                  setDraft(next);
                  reload(next);
                }}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
                  draft.baseUrl === p.baseUrl &&
                    "border-foreground/40 text-foreground",
                )}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="apiKey">API key</Label>
          <Input
            id="apiKey"
            type="password"
            value={draft.apiKey}
            onChange={(e) => patch({ apiKey: e.target.value })}
            onBlur={() => draft.apiKey !== settings.apiKey && reload()}
            placeholder="Not needed for Ollama or LM Studio"
            autoComplete="off"
          />
        </div>

        <div className="grid gap-2">
          <div className="flex items-center justify-between">
            <Label>Model</Label>
            <button
              type="button"
              onClick={() => reload()}
              disabled={loading}
              aria-label="Reload models"
              className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60"
            >
              <RotateCw className={cn("size-3.5", loading && "animate-spin")} />
              Reload
            </button>
          </div>
          {models && models.length > 0 && (
            <div
              role="listbox"
              aria-label="Models"
              className="max-h-48 overflow-y-auto rounded-lg border p-1"
            >
              {models.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={draft.model === m.id}
                  onClick={() => patch({ model: m.id })}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted",
                    draft.model === m.id && "bg-muted",
                  )}
                >
                  <span className="truncate">{m.id}</span>
                  {draft.model === m.id && (
                    <Check className="ml-auto size-4 shrink-0" />
                  )}
                </button>
              ))}
            </div>
          )}
          {models?.length === 0 && (
            <p className="text-sm text-muted-foreground">
              This server has no models loaded.
            </p>
          )}
          {error && (
            <p className="text-sm break-words text-destructive">{error}</p>
          )}
          {(error || models?.length === 0) && (
            <Input
              aria-label="Model id"
              value={draft.model}
              onChange={(e) => patch({ model: e.target.value })}
              placeholder="Or type a model id"
              spellCheck={false}
            />
          )}
        </div>

        <div className="grid gap-2">
          <Label htmlFor="system">System prompt</Label>
          <Textarea
            id="system"
            value={draft.systemPrompt}
            onChange={(e) => patch({ systemPrompt: e.target.value })}
            placeholder="Optional"
            rows={3}
          />
        </div>

        <div className="grid gap-2">
          <Label>Send requests</Label>
          <div className="flex flex-wrap gap-1.5">
            {connections.map((c) => (
              <button
                key={c.value}
                type="button"
                disabled={c.value === "server" && !proxy}
                onClick={() => patch({ connection: c.value })}
                className={cn(
                  "rounded-lg border px-3 py-1 text-sm hover:bg-muted disabled:opacity-40",
                  draft.connection === c.value &&
                    "border-foreground/40 bg-muted",
                )}
              >
                {c.label}
              </button>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {proxy
              ? "Automatic sends requests through this app, so local servers work with no extra setup."
              : "This hosted page can't forward requests, so your browser calls the server directly. For Ollama, start it with OLLAMA_ORIGINS set to this site; in LM Studio, turn on CORS."}
          </p>
        </div>
      </div>

      <DialogFooter>
        <Button onClick={save}>Save</Button>
      </DialogFooter>
    </>
  );
}
