"use client";
import {
  Copy,
  Download,
  FileText,
  MoreHorizontal,
  PanelLeft,
  Settings as SettingsIcon,
  SquarePen,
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
      className="no-drag flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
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
        "group relative flex h-[34px] items-center rounded-lg text-sm hover:bg-sidebar-accent",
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
          className="h-full w-full rounded-lg bg-background px-2.5 outline-none ring-1 ring-ring"
        />
      ) : (
        <button
          onClick={onSelect}
          className="h-full w-full truncate rounded-lg px-2.5 pr-8 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {chat.title}
        </button>
      )}
      {!renaming && (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Chat options"
            className="absolute right-1 flex size-7 items-center justify-center rounded-md text-faint opacity-0 outline-none group-hover:opacity-100 group-focus-within:opacity-100 hover:text-foreground focus-visible:opacity-100 data-[popup-open]:opacity-100"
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

/** A row with an icon (New chat, Settings). */
const actionRow =
  "flex h-[34px] w-full items-center gap-2.5 rounded-lg px-2.5 text-sm outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-4 [&_svg]:text-muted-foreground";

export function Sidebar({
  chats,
  activeId,
  onSelect,
  onSettings,
  onNewChat,
  onToggle,
}: {
  chats: Chat[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onSettings: () => void;
  onNewChat: () => void;
  onToggle: () => void;
}) {
  return (
    // Full height, one grey step below the page; no border. Its top row is the window's title bar
    // on desktop, where the traffic lights sit.
    <aside className="flex h-full w-[272px] shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
      <div className="drag desktop-inset flex h-[52px] shrink-0 items-center justify-end pr-2.5 pl-[18px]">
        <SidebarToggle onClick={onToggle} />
      </div>
      <div className="px-2.5 pt-1 pb-2">
        <button onClick={onNewChat} className={actionRow}>
          <SquarePen /> New chat
        </button>
      </div>
      <nav aria-label="Chats" className="flex-1 overflow-y-auto px-2.5 pb-2">
        {chats.length === 0 && (
          <p className="px-2.5 py-2 text-sm text-faint">
            Your chats will show up here.
          </p>
        )}
        {groupChats(chats).map((g) => (
          <div key={g.label}>
            <div className="px-2.5 pt-3.5 pb-1.5 text-xs font-medium text-faint">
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
      <div className="px-2.5 pt-2 pb-2.5">
        <button onClick={onSettings} className={actionRow}>
          <SettingsIcon /> Settings
        </button>
      </div>
    </aside>
  );
}
