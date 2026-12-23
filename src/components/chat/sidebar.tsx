"use client";
// Claude's sidebar: New chat, Search and Projects at the top, then Pinned (projects and chats) and
// Recents (every other chat, newest first). Projects have their own pages, opened from the
// Projects row; the list here has no dates, so nothing in it reads the clock.
import {
  Bot,
  ChevronDown,
  Copy,
  Download,
  FileText,
  Folder,
  FolderInput,
  Folders,
  Loader,
  Mail,
  MailOpen,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings as SettingsIcon,
  SlidersHorizontal,
  SquarePen,
  Trash2,
} from "lucide-react";
import { memo, useState } from "react";
import { Menu } from "@base-ui/react/menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { copyMarkdown, downloadMarkdown, exportChat } from "@/lib/files";
import { note } from "@/lib/notices";
import { actions, getState, type AgentStatus } from "@/lib/store";
import type { Chat, Project } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ProjectMark } from "./project-mark";
import { CANT_COPY, CANT_SAVE_FILE } from "@/lib/messages";
import { iconButton } from "./control";

export function SidebarToggle({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-label="Toggle sidebar"
      className={iconButton}
    >
      <PanelLeft className="size-[17px]" />
    </button>
  );
}

/** A file being saved from the menu, which has closed by the time it fails. */
const saved = (file: Promise<unknown>) => void file.catch(() => note(CANT_SAVE_FILE));

/** Deletes a chat and offers it back for a few seconds. Reads the stored chat by id: the list's
 *  copy may hold stale messages. */
function deleteChat(id: string) {
  const chats = getState().chats;
  const index = chats.findIndex((c) => c.id === id);
  if (index < 0) return;
  const chat = chats[index];
  actions.deleteChat(id);
  note(`Deleted “${chat.title}”`, { label: "Undo", run: () => actions.restoreChat(chat, index) });
}

const rowBase = "group relative flex h-[34px] items-center rounded-lg text-sm hover:bg-sidebar-accent";
const rowButton =
  "flex h-full w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 pr-8 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50";
const menuTrigger =
  "absolute right-1 flex size-7 items-center justify-center rounded-md text-faint opacity-0 outline-none group-hover:opacity-100 group-focus-within:opacity-100 hover:text-foreground focus-visible:opacity-100 data-[popup-open]:opacity-100";

/** A chat in Pinned (with an icon) or Recents (without). Its ⋯ menu shows on hover. Memoized,
 *  with only stable props, so opening a chat or a new message in one redraws that row alone. */
const ChatRow = memo(function ChatRow({
  chat,
  active,
  onSelect,
  menu,
  renaming,
  onRenamed,
  icon,
  status,
}: {
  chat: Chat;
  active: boolean;
  onSelect: (id: string) => void;
  /** The sidebar's one chat menu, which this row's ⋯ button opens for its chat. */
  menu: ChatMenuHandle;
  /** Rename was picked in the menu: the title is an input until Enter, Escape or a click away. */
  renaming: boolean;
  onRenamed: () => void;
  icon?: boolean;
  status?: AgentStatus;
}) {
  const [title, setTitle] = useState(chat.title);
  const finish = () => {
    onRenamed();
    const t = title.trim();
    if (t && t !== chat.title) actions.updateChat(chat.id, (c) => ({ ...c, title: t }));
    else setTitle(chat.title);
  };
  return (
    <div className={cn(rowBase, active && "bg-sidebar-accent")}>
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
              onRenamed();
            }
          }}
          className="h-full w-full rounded-lg bg-background px-2.5 outline-none ring-1 ring-ring"
        />
      ) : (
        <button onClick={() => onSelect(chat.id)} aria-current={active ? "page" : undefined} className={cn(rowButton, status === "waiting" && "pr-20")}>
          {icon &&
            (chat.agent ? (
              <Bot className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <MessageSquare className="size-4 shrink-0 text-muted-foreground" />
            ))}
          <span className={cn("truncate", chat.unread && "font-medium")}>{chat.title}</span>
        </button>
      )}
      {!renaming && chat.unread && !status && (
        // Hidden while the row's menu button shows.
        <span
          role="img"
          aria-label="Unread"
          className="pointer-events-none absolute right-3.5 size-2 rounded-full bg-sky-500 group-hover:opacity-0 group-focus-within:opacity-0"
        />
      )}
      {!renaming && !(chat.unread && !status) && (status || (chat.agent && !icon)) && (
        // Hidden while the row's menu button shows.
        <span className="pointer-events-none absolute right-2.5 flex items-center gap-1 bg-inherit text-xs text-faint group-hover:opacity-0 group-focus-within:opacity-0">
          {status === "waiting" ? (
            <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
              <span className="size-1.5 rounded-full bg-amber-500" /> Waiting
            </span>
          ) : status === "running" ? (
            <Loader className="size-3.5 animate-spin" aria-label="Working" />
          ) : (
            <Bot className="size-3.5" aria-label="Agent chat" />
          )}
        </span>
      )}
      {!renaming && (
        <DropdownMenuTrigger handle={menu} payload={chat.id} aria-label="Chat options" className={menuTrigger}>
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
      )}
    </div>
  );
});

type ChatMenuHandle = Menu.Handle<string>;

/** The ⋯ menu of the chat a row's button opened it for. One menu serves every row (Base UI's
 *  detached triggers): a closed menu per row cost more to mount than the rows themselves. */
function ChatMenu({
  menu,
  chats,
  projects,
  onRename,
}: {
  menu: ChatMenuHandle;
  chats: Chat[];
  projects: Project[];
  onRename: (id: string) => void;
}) {
  return (
    <DropdownMenu handle={menu}>
      {({ payload }) => {
        const chat = payload === undefined ? undefined : chats.find((c) => c.id === payload);
        if (!chat) return null;
        return (
          <DropdownMenuContent align="start" className="w-auto whitespace-nowrap">
            <DropdownMenuItem onClick={() => onRename(chat.id)}>
              <Pencil className="size-4" /> Rename
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => actions.pinChat(chat.id, !chat.pinnedAt)}>
              {chat.pinnedAt ? <PinOff className="size-4" /> : <Pin className="size-4" />}
              {chat.pinnedAt ? "Unpin" : "Pin"}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => actions.setUnread(chat.id, !chat.unread)}>
              {chat.unread ? <MailOpen className="size-4" /> : <Mail className="size-4" />}
              {chat.unread ? "Mark as read" : "Mark as unread"}
            </DropdownMenuItem>
            {(projects.length > 0 || chat.projectId) && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <FolderInput className="size-4" /> Move to project
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-auto max-w-64">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Projects</DropdownMenuLabel>
                    {projects.map((p) => (
                      <DropdownMenuItem
                        key={p.id}
                        disabled={p.id === chat.projectId}
                        onClick={() => actions.moveChatToProject(chat.id, p.id)}
                      >
                        <ProjectMark project={p} size="sm" />
                        <span className="truncate">{p.name}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                  {chat.projectId && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => actions.moveChatToProject(chat.id, null)}>
                        <Folder className="size-4" /> Remove from project
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            {/* The list's Chat may hold stale messages; these read the stored one by id. */}
            <DropdownMenuItem onClick={() => saved(exportChat(chat.id))}>
              <Download className="size-4" /> Export chat
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void copyMarkdown(chat.id).then((ok) => ok || note(CANT_COPY))}>
              <Copy className="size-4" /> Copy as Markdown
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => saved(downloadMarkdown(chat.id))}>
              <FileText className="size-4" /> Download .md
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => deleteChat(chat.id)}>
              <Trash2 className="size-4" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        );
      }}
    </DropdownMenu>
  );
}

/** A pinned project: its mark and name; opens its page. */
function ProjectRow({
  project,
  active,
  onOpen,
  onNewChatIn,
  onEdit,
}: {
  project: Project;
  active: boolean;
  onOpen: () => void;
  onNewChatIn: () => void;
  onEdit: () => void;
}) {
  return (
    <div className={cn(rowBase, active && "bg-sidebar-accent")}>
      <button onClick={onOpen} aria-current={active ? "page" : undefined} className={rowButton}>
        <ProjectMark project={project} size="sm" className="-mx-px" />
        <span className="truncate">{project.name}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="Project options" className={menuTrigger}>
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto whitespace-nowrap">
          <DropdownMenuItem onClick={onNewChatIn}>
            <SquarePen className="size-4" /> New chat
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onEdit}>
            <SlidersHorizontal className="size-4" /> Edit project
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => actions.pinProject(project.id, false)}>
            <PinOff className="size-4" /> Unpin
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** A row with an icon (New chat, Search, Projects, Settings). */
const actionRow =
  "flex h-[34px] w-full items-center gap-2.5 rounded-lg px-2.5 text-sm outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="group/label flex items-center gap-1 rounded-md px-2.5 pt-4 pb-1.5 text-xs font-medium text-faint outline-none hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {label}
        <ChevronDown
          className={cn(
            "size-3 opacity-0 transition group-hover/label:opacity-100 group-focus-visible/label:opacity-100",
            !open && "-rotate-90 opacity-100",
          )}
        />
      </button>
      {open && children}
    </div>
  );
}

export function Sidebar({
  chats,
  projects,
  activeId,
  activeProjectId,
  onProjectsPage,
  onSelect,
  onSettings,
  onNewChat,
  onSearch,
  onProjects,
  onNewProject,
  onOpenProject,
  onNewChatIn,
  onEditProject,
  onToggle,
  agentStatus,
}: {
  chats: Chat[];
  projects: Project[];
  agentStatus: Record<string, AgentStatus>;
  activeId: string | null;
  /** The project whose page is open (no chat), for its pinned row. */
  activeProjectId: string | null;
  /** A Projects page (the list, a project, its form) is open: the Projects row is highlighted,
   *  unless it's a pinned project's page, whose own row is. */
  onProjectsPage: boolean;
  onSelect: (id: string) => void;
  onSettings: () => void;
  onNewChat: () => void;
  onSearch: () => void;
  onProjects: () => void;
  onNewProject: () => void;
  onOpenProject: (projectId: string) => void;
  onNewChatIn: (projectId: string) => void;
  onEditProject: (projectId: string) => void;
  onToggle: () => void;
}) {
  // Pinned projects and chats together, most recently pinned first.
  const pinned = [
    ...projects.filter((p) => p.pinnedAt).map((p) => ({ at: p.pinnedAt!, project: p, chat: null })),
    ...chats.filter((c) => c.pinnedAt).map((c) => ({ at: c.pinnedAt!, project: null, chat: c })),
  ].sort((a, b) => b.at - a.at);
  const recents = chats.filter((c) => !c.pinnedAt).sort((a, b) => b.updatedAt - a.updatedAt);
  // One row is highlighted: a pinned project's own row on its page, otherwise Projects.
  const projectRowActive = activeId === null && projects.some((p) => p.id === activeProjectId && p.pinnedAt);
  const projectsActive = onProjectsPage && !projectRowActive;
  const [menu] = useState(() => Menu.createHandle<string>());
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [onRenamed] = useState(() => () => setRenamingId(null));
  const chatRow = (c: Chat, icon?: boolean) => (
    <ChatRow
      key={c.id}
      chat={c}
      icon={icon}
      status={agentStatus[c.id]}
      menu={menu}
      renaming={renamingId === c.id}
      onRenamed={onRenamed}
      active={c.id === activeId}
      onSelect={onSelect}
    />
  );
  return (
    // Full height, one grey step below the page; no border. Its top row is the window's title bar
    // on desktop, where the traffic lights sit.
    <aside className="flex h-full w-[272px] shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
      <div className="drag desktop-inset flex h-[52px] shrink-0 items-center justify-end pr-2.5 pl-[18px]">
        <SidebarToggle onClick={onToggle} />
      </div>
      <div className="px-2.5 pt-1 pb-1">
        <button onClick={onNewChat} className={cn(actionRow, "group")} aria-keyshortcuts="Meta+Shift+O">
          <Plus /> New chat
          {/* ⌘N is the browser's own on the website; the desktop app's menu has it. */}
          <kbd className="ml-auto font-sans text-xs text-faint opacity-0 group-hover:opacity-100">
            <span className="desktop-only">⌘N</span>
            <span className="web-only">⌘⇧O</span>
          </kbd>
        </button>
        <button onClick={onSearch} className={cn(actionRow, "group")} aria-keyshortcuts="Meta+K">
          <Search /> Search
          <kbd className="ml-auto font-sans text-xs text-faint opacity-0 group-hover:opacity-100">⌘K</kbd>
        </button>
        <div className={cn("group relative rounded-lg", projectsActive && "bg-sidebar-accent")}>
          <button
            onClick={onProjects}
            aria-current={projectsActive ? "page" : undefined}
            className={cn(actionRow, "pr-9")}
          >
            <Folders /> Projects
          </button>
          <button
            onClick={onNewProject}
            aria-label="New project"
            title="New project"
            className="absolute top-[3px] right-1 flex size-7 items-center justify-center rounded-md text-faint opacity-0 outline-none group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Plus className="size-4" />
          </button>
        </div>
      </div>
      <nav aria-label="Chats" className="flex-1 overflow-y-auto px-2.5 pb-2">
        {pinned.length > 0 && (
          <Group label="Pinned">
            {pinned.map(({ project: p, chat: c }) =>
              p ? (
                <ProjectRow
                  key={p.id}
                  project={p}
                  active={activeId === null && activeProjectId === p.id}
                  onOpen={() => onOpenProject(p.id)}
                  onNewChatIn={() => onNewChatIn(p.id)}
                  onEdit={() => onEditProject(p.id)}
                />
              ) : (
                chatRow(c!, true)
              ),
            )}
          </Group>
        )}
        {recents.length > 0 ? (
          <Group label="Recents">{recents.map((c) => chatRow(c))}</Group>
        ) : (
          pinned.length === 0 && <p className="px-2.5 py-4 text-sm text-faint">Your chats will show up here.</p>
        )}
      </nav>
      {chats.length > 0 && <ChatMenu menu={menu} chats={chats} projects={projects} onRename={setRenamingId} />}
      <div className="px-2.5 pt-2 pb-2.5">
        <button onClick={onSettings} className={actionRow}>
          <SettingsIcon /> Settings
        </button>
      </div>
    </aside>
  );
}
