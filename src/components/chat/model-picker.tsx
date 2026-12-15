"use client";
import { useMemo, useState } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, Search } from "lucide-react";
import { listModels } from "@/lib/client";
import { chatModels, type ModelInfo } from "@/lib/openai";
import { actions, getState } from "@/lib/store";
import { needsModel, providerInfo, type Chat, type Settings } from "@/lib/types";

type Option = { value: string; label: string };
type Group = { label: string; items: Option[] };

const LOADED: Option = { value: "", label: "Loaded model" };
const RECENT_COUNT = 4;

/** Every word of the query is in the text, or (one word) its letters are, in order: "qwen 32"
 *  and "q3coder" both find "qwen3-coder-32b". */
function matchesModel(text: string, query: string) {
  const hay = text.toLowerCase();
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  if (words.every((w) => hay.includes(w))) return true;
  if (words.length > 1 || words[0].length < 2) return false;
  let i = 0;
  for (const ch of hay) if (ch === words[0][i] && ++i === words[0].length) return true;
  return false;
}

/** Models that answered lately, newest first: each recent chat's last reply's model. */
function recentModels(chats: Chat[], count: number) {
  const out: string[] = [];
  const byRecent = [...chats].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const c of byRecent) {
    const model = c.messages.findLast((m) => m.role === "assistant" && m.model)?.model;
    if (model && !out.includes(model)) out.push(model);
    if (out.length >= count) break;
  }
  return out;
}

/** The model to use when none is chosen and the server needs a name (Ollama): one already in
 *  memory, the most recently used of them if several; with none loaded, the last one used that
 *  the server still has. Null when the server can't be asked or has nothing to offer. */
export async function defaultModel(settings: Settings): Promise<string | null> {
  const models = chatModels(await listModels(settings).catch(() => []));
  if (!models.length) return null;
  const recent = recentModels(getState().chats, 20);
  const loaded = models.filter((m) => m.loaded).map((m) => m.id);
  const ids = loaded.length ? loaded : models.map((m) => m.id);
  return recent.find((id) => ids.includes(id)) ?? (loaded.length ? loaded[0] : null);
}

/**
 * The composer's model menu: a search field over the server's chat models (embedding models left
 * out), the ones used lately first. Type to filter, arrows and Return to pick.
 */
export function ModelPicker({
  settings,
  onOpenSettings,
}: {
  settings: Settings;
  onOpenSettings: () => void;
}) {
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [open, setOpen] = useState(false);

  const refresh = () => {
    setError(null);
    setRecent(recentModels(getState().chats, RECENT_COUNT + 1));
    listModels(settings)
      .then((list) => setModels(chatModels(list)))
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

  const groups = useMemo<Group[]>(() => {
    if (!models) return [];
    const options = models.map((m) => ({ value: m.id, label: m.name ?? m.id }));
    const byId = new Map(options.map((o) => [o.value, o]));
    // In the server's memory now, so they answer without a wait.
    const loaded = models.filter((m) => m.loaded).map((m) => byId.get(m.id)!);
    const recents = recent
      .map((id) => byId.get(id))
      .filter((o): o is Option => !!o && !loaded.includes(o))
      .slice(0, RECENT_COUNT);
    // Only worth a group when the list is long enough to search.
    const showRecent = recents.length > 0 && options.length > RECENT_COUNT + 2;
    const grouped = loaded.length > 0 || showRecent;
    const rest = options.filter((o) => !loaded.includes(o) && !(showRecent && recents.includes(o)));
    // "Loaded model" (whichever the server has) sits with the loaded ones when they're known.
    const auto = optional ? [LOADED] : [];
    const all = loaded.length ? rest : [...auto, ...rest];
    const provider = providerInfo(settings.provider).name;
    return [
      ...(loaded.length ? [{ label: "Loaded", items: [...auto, ...loaded] }] : []),
      ...(showRecent ? [{ label: "Recent", items: recents }] : []),
      ...(all.length ? [{ label: grouped ? "All models" : provider, items: all }] : []),
    ];
  }, [models, recent, optional, settings.provider]);

  const selected =
    groups.flatMap((g) => g.items).find((o) => o.value === settings.model) ??
    (optional && !settings.model ? LOADED : null);

  return (
    <Combobox.Root<Option>
      items={groups}
      value={selected}
      onValueChange={(o) => {
        if (o) actions.setSettings({ model: o.value });
      }}
      isItemEqualToValue={(a, b) => a.value === b.value}
      itemToStringLabel={(o) => o.label}
      filter={(o, query) => matchesModel(`${o.value} ${o.label}`, query)}
      autoHighlight
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refresh();
      }}
    >
      <Combobox.Trigger className="no-drag flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-lg px-[9px] text-sm text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[popup-open]:bg-foreground/6 data-[popup-open]:text-foreground">
        <span className="truncate">{label}</span>
        <ChevronDown className="size-3.5 shrink-0" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner className="isolate z-50 outline-none" align="start" sideOffset={4}>
          <Combobox.Popup
            aria-label="Choose a model"
            className="flex max-h-[min(20rem,var(--available-height))] w-72 origin-(--transform-origin) flex-col rounded-xl bg-popover text-popover-foreground shadow-[0_8px_28px_var(--lift)] ring-1 ring-foreground/10 outline-none data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0 transition-[scale,opacity] duration-100 dark:shadow-[0_8px_28px_rgb(0_0_0/0.35)]"
          >
            <div className="flex items-center gap-2 border-b border-foreground/8 px-3">
              <Search className="size-3.5 shrink-0 text-faint" />
              <Combobox.Input
                placeholder="Search models"
                aria-label="Search models"
                className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
              />
            </div>
            {models === null && <div className="px-3.5 py-2 text-sm text-muted-foreground">Loading…</div>}
            {error && (
              <div role="alert" className="px-3.5 py-2 text-sm break-words text-destructive">
                {error}
              </div>
            )}
            {models?.length === 0 && !error && (
              <div className="px-3.5 py-2 text-sm text-muted-foreground">No chat models found on this server.</div>
            )}
            {!!models?.length && (
              <Combobox.Empty className="px-3.5 py-2 text-sm text-muted-foreground empty:hidden">
                No models match.
              </Combobox.Empty>
            )}
            <Combobox.List className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 scroll-py-1.5 empty:hidden">
              {(group: Group) => (
                <Combobox.Group key={group.label} items={group.items} className="not-first:mt-1.5">
                  <Combobox.GroupLabel className="truncate px-2 py-1 text-xs font-medium text-faint">
                    {group.label}
                  </Combobox.GroupLabel>
                  <Combobox.Collection>
                    {(o: Option) => (
                      <Combobox.Item
                        key={o.value || "loaded"}
                        value={o}
                        className="flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                      >
                        <span className="truncate">{o.label}</span>
                        <Combobox.ItemIndicator className="ml-auto">
                          <Check className="size-4" />
                        </Combobox.ItemIndicator>
                      </Combobox.Item>
                    )}
                  </Combobox.Collection>
                </Combobox.Group>
              )}
            </Combobox.List>
            <div className="border-t border-foreground/8 p-1.5">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
                className="flex w-full items-center rounded-lg px-2 py-1.5 text-left text-sm text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent"
              >
                Server settings…
              </button>
            </div>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
