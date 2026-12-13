"use client";
import { useState } from "react";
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
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const patch = (p: Partial<Settings>) => setDraft((d) => ({ ...d, ...p }));

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      const models = await listModels(draft);
      setTest({
        ok: true,
        text: `Connected. ${models.length} model${models.length === 1 ? "" : "s"} available.`,
      });
      if (!draft.model && models[0]) patch({ model: models[0].id });
    } catch (e) {
      setTest({ ok: false, text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };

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
            placeholder="http://localhost:11434/v1"
            spellCheck={false}
          />
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => patch({ baseUrl: p.baseUrl })}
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
            placeholder="Not needed for Ollama or LM Studio"
            autoComplete="off"
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="model">Model</Label>
          <Input
            id="model"
            value={draft.model}
            onChange={(e) => patch({ model: e.target.value })}
            placeholder="Pick one from the menu under the message box, or type its id"
            spellCheck={false}
          />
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

        {test && (
          <p
            className={cn(
              "text-sm break-words",
              test.ok ? "text-muted-foreground" : "text-destructive",
            )}
          >
            {test.text}
          </p>
        )}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={runTest} disabled={testing}>
          {testing ? "Testing…" : "Test connection"}
        </Button>
        <Button onClick={save}>Save</Button>
      </DialogFooter>
    </>
  );
}
