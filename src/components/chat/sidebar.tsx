"use client";
import {
  Bot,
  ChevronRight,
  Copy,
  Loader,
  Download,
  FileText,
  Folder,
  FolderPlus,
  FolderInput,
  MoreHorizontal,
  PanelLeft,
  Pin,
  PinOff,
  Plus,
  Settings as SettingsIcon,
  SlidersHorizontal,
  SquarePen,
  Trash2,
  Pencil,
} from "lucide-react";
import { useState } from "react";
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
import { actions, type AgentStatus } from "@/lib/store";
import type { Chat, Project } from "@/lib/types";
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
  projects,
  nested,
  aside,
  status,
}: {
  chat: Chat;
  active: boolean;
  onSelect: () => void;
  projects: Project[];
  /** Listed under its project: indented. */
  nested?: boolean;
  /** Quiet text on the right (a pinned chat's project). */
  aside?: string;
  status?: AgentStatus;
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
          className={cn(
            "h-full w-full truncate rounded-lg px-2.5 pr-8 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            nested && "pl-8",
            aside && "pr-28",
          )}
        >
          {chat.title}
        </button>
      )}
      {!renaming && (status || chat.agent || aside) && (
        // Hidden while the row's menu button shows.
        <span className="pointer-events-none absolute right-2.5 flex items-center gap-1 bg-inherit text-xs text-faint group-hover:opacity-0 group-focus-within:opacity-0">
          {status === "waiting" ? (
            <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
              <span className="size-1.5 rounded-full bg-amber-500" /> Waiting
            </span>
          ) : status === "running" ? (
            <Loader className="size-3.5 animate-spin" aria-label="Working" />
          ) : aside ? (
            <span className="max-w-24 truncate">{aside}</span>
          ) : (
            <Bot className="size-3.5" aria-label="Agent chat" />
          )}
        </span>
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
            <DropdownMenuItem onClick={() => actions.pinChat(chat.id, !chat.pinnedAt)}>
              {chat.pinnedAt ? <PinOff className="size-4" /> : <Pin className="size-4" />}
              {chat.pinnedAt ? "Unpin" : "Pin"}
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
                        <Folder className="size-4" />
                        <span className="truncate">{p.name}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                  {chat.projectId && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => actions.moveChatToProject(chat.id, null)}>
                        Remove from project
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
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

const groupLabel = "px-2.5 pt-3.5 pb-1.5 text-xs font-medium text-faint";

/** How many of a project's chats show before "Show all". */
const PROJECT_PREVIEW = 5;

function ProjectRow({
  project,
  chats,
  projects,
  activeId,
  activeProjectId,
  onSelect,
  onOpenProject,
  onNewChatIn,
  onEditProject,
  agentStatus,
}: {
  project: Project;
  chats: Chat[];
  projects: Project[];
  agentStatus: Record<string, AgentStatus>;
  activeId: string | null;
  activeProjectId: string | null;
  onSelect: (id: string) => void;
  onOpenProject: (id: string) => void;
  onNewChatIn: (projectId: string) => void;
  onEditProject: (projectId: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  const shown = all ? chats : chats.slice(0, PROJECT_PREVIEW);
  const isActive = activeProjectId === project.id && activeId === null;
  return (
    <div>
      <div
        className={cn(
          "group relative flex h-[34px] items-center rounded-lg text-sm hover:bg-sidebar-accent",
          isActive && "bg-sidebar-accent",
        )}
      >
        <button
          onClick={() => setOpen((o) => !o)}
          aria-label={open ? `Collapse ${project.name}` : `Expand ${project.name}`}
          aria-expanded={open}
          className="flex h-full w-8 shrink-0 items-center justify-center rounded-lg text-faint outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <Folder className="size-4 group-hover:hidden" />
          <ChevronRight
            className={cn("hidden size-4 transition-transform group-hover:block", open && "rotate-90")}
          />
        </button>
        <button
          onClick={() => onOpenProject(project.id)}
          className="h-full min-w-0 flex-1 truncate rounded-lg pr-14 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {project.name}
        </button>
        <button
          onClick={() => onNewChatIn(project.id)}
          aria-label={`New chat in ${project.name}`}
          className="absolute right-8 flex size-7 items-center justify-center rounded-md text-faint opacity-0 outline-none group-hover:opacity-100 group-focus-within:opacity-100 hover:text-foreground focus-visible:opacity-100"
        >
          <Plus className="size-4" />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Project options"
            className="absolute right-1 flex size-7 items-center justify-center rounded-md text-faint opacity-0 outline-none group-hover:opacity-100 group-focus-within:opacity-100 hover:text-foreground focus-visible:opacity-100 data-[popup-open]:opacity-100"
          >
            <MoreHorizontal className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-auto whitespace-nowrap">
            <DropdownMenuItem onClick={() => onNewChatIn(project.id)}>
              <SquarePen className="size-4" /> New chat
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onEditProject(project.id)}>
              <SlidersHorizontal className="size-4" /> Instructions and files
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => actions.pinProject(project.id, !project.pinnedAt)}
            >
              {project.pinnedAt ? <PinOff className="size-4" /> : <Pin className="size-4" />}
              {project.pinnedAt ? "Unpin" : "Pin"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open && (
        <>
          {shown.map((c) => (
            <ChatRow
              key={c.id}
              chat={c}
              nested
              status={agentStatus[c.id]}
              projects={projects}
              active={c.id === activeId}
              onSelect={() => onSelect(c.id)}
            />
          ))}
          {chats.length > PROJECT_PREVIEW && (
            <button
              onClick={() => setAll((a) => !a)}
              className="h-[30px] w-full rounded-lg pl-8 text-left text-xs text-faint outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {all ? "Show fewer" : `Show all ${chats.length}`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function Sidebar({
  chats,
  projects,
  activeId,
  activeProjectId,
  onSelect,
  onSettings,
  onNewChat,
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
  /** The project the open chat (or the new-chat screen) belongs to. */
  activeProjectId: string | null;
  onSelect: (id: string) => void;
  onSettings: () => void;
  onNewChat: () => void;
  onNewProject: () => void;
  /** The project's own screen: a new chat in it. */
  onOpenProject: (projectId: string) => void;
  onNewChatIn: (projectId: string) => void;
  onEditProject: (projectId: string) => void;
  onToggle: () => void;
}) {
  const projectIds = new Set(projects.map((p) => p.id));
  const inProject = (c: Chat) => c.projectId !== undefined && projectIds.has(c.projectId);
  const byProject = new Map<string, Chat[]>();
  for (const c of chats) {
    if (!inProject(c) || c.pinnedAt) continue;
    const list = byProject.get(c.projectId!) ?? [];
    list.push(c);
    byProject.set(c.projectId!, list);
  }
  const byPin = (a: { pinnedAt?: number }, b: { pinnedAt?: number }) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
  const pinnedProjects = projects.filter((p) => p.pinnedAt).sort(byPin);
  const otherProjects = projects.filter((p) => !p.pinnedAt);
  const pinnedChats = chats.filter((c) => c.pinnedAt).sort(byPin);
  const loose = chats.filter((c) => !c.pinnedAt && !inProject(c));
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const projectRow = (p: Project) => (
    <ProjectRow
      key={p.id}
      project={p}
      chats={byProject.get(p.id) ?? []}
      projects={projects}
      activeId={activeId}
      activeProjectId={activeProjectId}
      onSelect={onSelect}
      onOpenProject={onOpenProject}
      onNewChatIn={onNewChatIn}
      onEditProject={onEditProject}
      agentStatus={agentStatus}
    />
  );
  const chatRow = (c: Chat) => (
    <ChatRow
      key={c.id}
      chat={c}
      status={agentStatus[c.id]}
      aside={c.pinnedAt && c.projectId ? projectName.get(c.projectId) : undefined}
      projects={projects}
      active={c.id === activeId}
      onSelect={() => onSelect(c.id)}
    />
  );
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
        <button onClick={onNewProject} className={actionRow}>
          <FolderPlus /> New project
        </button>
      </div>
      <nav aria-label="Chats" className="flex-1 overflow-y-auto px-2.5 pb-2">
        {chats.length === 0 && projects.length === 0 && (
          <p className="px-2.5 py-2 text-sm text-faint">
            Your chats will show up here.
          </p>
        )}
        {(pinnedProjects.length > 0 || pinnedChats.length > 0) && (
          <div>
            <div className={groupLabel}>Pinned</div>
            {pinnedProjects.map(projectRow)}
            {pinnedChats.map(chatRow)}
          </div>
        )}
        {otherProjects.length > 0 && (
          <div>
            <div className={groupLabel}>Projects</div>
            {otherProjects.map(projectRow)}
          </div>
        )}
        {groupChats(loose).map((g) => (
          <div key={g.label}>
            <div className={groupLabel}>{g.label}</div>
            {g.chats.map(chatRow)}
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
