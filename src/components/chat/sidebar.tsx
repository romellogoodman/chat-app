"use client";
import {
  Copy,
  Download,
  FileText,
  MoreHorizontal,
  PanelLeft,
  Settings as SettingsIcon,
  Trash2,
  Pencil,
} from "lucide-react";
import { useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { copyMarkdown, downloadMarkdown, exportChat } from "@/lib/files";
import { actions } from "@/lib/store";
import type { Chat } from "@/lib/types";
import { cn } from "@/lib/utils";

function groupChats(chats: Chat[]) {
  if (chats.length === 0) return []; // also keeps the clock out of the server prerender
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const day = 86_400_000;
  const groups: { label: string; chats: Chat[] }[] = [
    { label: "Today", chats: [] },
    { label: "Yesterday", chats: [] },
    { label: "Previous 7 days", chats: [] },
    { label: "Previous 30 days", chats: [] },
    { label: "Older", chats: [] },
  ];
  for (const c of chats) {
    const t = c.updatedAt;
    const i =
      t >= startOfToday
        ? 0
        : t >= startOfToday - day
          ? 1
          : t >= startOfToday - 7 * day
            ? 2
            : t >= startOfToday - 30 * day
              ? 3
              : 4;
    groups[i].chats.push(c);
  }
  return groups.filter((g) => g.chats.length);
}

export function SidebarToggle({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-label="Toggle sidebar"
      className="no-drag flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/6 hover:text-foreground"
    >
      <PanelLeft className="size-[17px]" />
    </button>
  );
}

function ChatRow({
  chat,
  active,
  onSelect,
}: {
  chat: Chat;
  active: boolean;
  onSelect: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const finish = () => {
    setRenaming(false);
    const t = title.trim();
    if (t && t !== chat.title)
      actions.updateChat(chat.id, (c) => ({ ...c, title: t }));
    else setTitle(chat.title);
  };
  return (
    <div
      className={cn(
        "group relative flex items-center rounded-lg text-sm hover:bg-sidebar-accent",
        active && "bg-sidebar-accent",
      )}
    >
      {renaming ? (
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === "Enter") finish();
            if (e.key === "Escape") {
              setTitle(chat.title);
              setRenaming(false);
            }
          }}
          className="w-full rounded-lg bg-background px-2.5 py-2 outline-none ring-1 ring-ring"
        />
      ) : (
        <button
          onClick={onSelect}
          className="w-full truncate px-2.5 py-2 pr-8 text-left"
        >
          {chat.title}
        </button>
      )}
      {!renaming && (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Chat options"
            className="absolute right-1 flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100 data-[popup-open]:opacity-100"
          >
            <MoreHorizontal className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-auto whitespace-nowrap">
            <DropdownMenuItem onClick={() => setRenaming(true)}>
              <Pencil className="size-4" /> Rename
            </DropdownMenuItem>
            {/* The list's Chat may hold stale messages; these read the stored one by id. */}
            <DropdownMenuItem onClick={() => void exportChat(chat.id)}>
              <Download className="size-4" /> Export chat
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void copyMarkdown(chat.id)}>
              <Copy className="size-4" /> Copy as Markdown
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void downloadMarkdown(chat.id)}>
              <FileText className="size-4" /> Download .md
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => actions.deleteChat(chat.id)}
            >
              <Trash2 className="size-4" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

export function Sidebar({
  chats,
  activeId,
  onSelect,
  onSettings,
}: {
  chats: Chat[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onSettings: () => void;
}) {
  return (
    <aside className="flex h-full w-[260px] shrink-0 flex-col overflow-hidden rounded-[10px] border bg-background text-sidebar-foreground">
      <nav aria-label="Chats" className="flex-1 overflow-y-auto px-2 py-2">
        {chats.length === 0 && (
          <p className="px-2.5 py-2 text-sm text-muted-foreground">
            Your chats will show up here.
          </p>
        )}
        {groupChats(chats).map((g) => (
          <div key={g.label} className="mb-3">
            <div className="px-2.5 pt-2 pb-1 text-xs font-medium text-muted-foreground">
              {g.label}
            </div>
            {g.chats.map((c) => (
              <ChatRow
                key={c.id}
                chat={c}
                active={c.id === activeId}
                onSelect={() => onSelect(c.id)}
              />
            ))}
          </div>
        ))}
      </nav>
      <div className="border-t p-2">
        <button
          onClick={onSettings}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm hover:bg-sidebar-accent"
        >
          <SettingsIcon className="size-4" /> Settings
        </button>
      </div>
    </aside>
  );
}
