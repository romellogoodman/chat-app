"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PickedAttachment } from "../../../desktop/bridge";
import { Camera, FileText, Folder, Paperclip, X } from "lucide-react";
import {
  ACCEPT,
  folderAttachment,
  formatSize,
  LIMITS_NOTE,
  listEntry,
  MAX_ATTACHMENTS,
  readFiles,
  refusal,
} from "@/lib/attachments";
import { bridgeText } from "@/lib/messages";
import type { Attachment } from "@/lib/types";
import { cn } from "@/lib/utils";
import { controlButton, controlLabel } from "./control";

const never = () => () => {};
const SCREENSHOT_FAILED = "Chat couldn't take the screenshot. Try again.";
/** In the desktop app with its attach dialog (false while rendering on the server). */
function useDesktopPicker() {
  return useSyncExternalStore(
    never,
    () => typeof window.chatAppDesktop?.pickAttachments === "function",
    () => false,
  );
}
function useDesktopScreenshot() {
  return useSyncExternalStore(
    never,
    () => typeof window.chatAppDesktop?.captureScreen === "function",
    () => false,
  );
}

/**
 * The draft's attachments: files from the picker, a paste or a drop, and (in the desktop app)
 * folders. `error` says what couldn't be attached; the rest still is.
 */
export function useAttachments() {
  const [items, setItems] = useState<Attachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const count = useRef(0);
  useEffect(() => {
    count.current = items.length;
  }, [items]);

  const add = useCallback((more: Attachment[], why: string | null) => {
    setItems((list) => [...list, ...more].slice(0, MAX_ATTACHMENTS));
    setError(why);
  }, []);

  const addFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const { added, error } = await readFiles(files, MAX_ATTACHMENTS - count.current);
      add(added, error);
    },
    [add],
  );

  /** A drop: files are read; folders attach as their name (and path, in the desktop app) and
   *  their top-level names. */
  const addDrop = useCallback(
    async (data: DataTransfer) => {
      const files: File[] = [];
      const folders: Attachment[] = [];
      const pathFor = window.chatAppDesktop?.getPathForFile;
      const items = [...data.items].filter((i) => i.kind === "file");
      // Entries and files must be taken before the first await: the DataTransfer empties after.
      const taken = items.map((i) => ({ entry: i.webkitGetAsEntry?.() ?? null, file: i.getAsFile() }));
      for (const { entry, file } of taken) {
        if (entry?.isDirectory) {
          const names = await listEntry(entry as FileSystemDirectoryEntry).catch(() => []);
          let path = "";
          try {
            path = file && pathFor ? pathFor(file) : "";
          } catch {}
          folders.push(folderAttachment(entry.name, names, path || undefined));
        } else if (file) {
          files.push(file);
        }
      }
      const { added, error } = await readFiles(files, MAX_ATTACHMENTS - count.current - folders.length);
      add([...folders, ...added], error);
    },
    [add],
  );

  /** Files and folders the desktop app read for the page: from its dialog, or sent from Finder. */
  const addPicked = useCallback(async (picked: PickedAttachment[]) => {
    const files: File[] = [];
    const folders: Attachment[] = [];
    const refused: string[] = [];
    for (const p of picked) {
      if (p.kind === "folder") folders.push(folderAttachment(p.name, p.entries, p.path, p.more));
      else if (p.kind === "file")
        files.push(new File([new Uint8Array(p.bytes)], p.name, { type: mimeFromName(p.name) }));
      else refused.push(`${p.name} ${p.reason}`);
    }
    const { added, failed } = await readFiles(files, MAX_ATTACHMENTS - count.current - folders.length);
    // One sentence for both: what the app wouldn't read and what the page wouldn't take.
    add([...folders, ...added], refusal([...refused, ...failed]));
  }, [add]);

  /** The desktop app's dialog: files and folders together. */
  const pickDesktop = useCallback(async () => {
    try {
      await addPicked((await window.chatAppDesktop?.pickAttachments?.()) ?? []);
    } catch {
      setError("Chat couldn't open the Attach dialog. Try again, or drag the files onto the window.");
    }
  }, [addPicked]);

  /** A screenshot from the desktop app (a PNG data URL), attached like a pasted picture. */
  const addScreenshot = useCallback(
    async (dataUrl: string) => {
      try {
        const blob = await (await fetch(dataUrl)).blob();
        const time = new Date().toTimeString().slice(0, 8).replaceAll(":", ".");
        await addFiles([new File([blob], `Screenshot ${time}.png`, { type: "image/png" })]);
      } catch {
        setError(SCREENSHOT_FAILED);
      }
    },
    [addFiles],
  );

  const remove = useCallback((id: string) => {
    setItems((list) => list.filter((a) => a.id !== id));
    setError(null);
  }, []);
  const clear = useCallback(() => {
    setItems([]);
    setError(null);
  }, []);

  return { items, error, setError, addFiles, addDrop, addPicked, pickDesktop, addScreenshot, remove, clear };
}

// The desktop dialog's files have no type; pictures need theirs to be read as pictures.
function mimeFromName(name: string) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  const types: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic" };
  return (ext && types[ext]) || "";
}

/** Attach, in the composer: the desktop app's dialog (files and folders), else the file picker. */
export function AttachButton({
  onFiles,
  onPickDesktop,
  disabled,
}: {
  onFiles: (files: File[]) => void;
  onPickDesktop: () => void;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const desktop = useDesktopPicker();
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        title={`${desktop ? "Attach files or folders" : "Attach pictures or text files"}. ${LIMITS_NOTE}`}
        onClick={() => (desktop ? onPickDesktop() : input.current?.click())}
        className={controlButton}
      >
        <Paperclip />
        <span className={controlLabel}>Attach</span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        hidden
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
    </>
  );
}

/** Desktop only: drag out an area of the screen (or Space for a window) to attach it. The app's
 *  ⌘⇧2 does the same from anywhere. */
export function ScreenshotButton({
  onShot,
  onError,
}: {
  onShot: (dataUrl: string) => void;
  /** Why there's no screenshot (macOS refused it), for the line under the message box. */
  onError: (message: string) => void;
}) {
  const available = useDesktopScreenshot();
  if (!available) return null;
  return (
    <button
      type="button"
      title="Attach a screenshot: drag over an area, or press Space to pick a window (⌘⇧2 from anywhere)"
      onClick={async () => {
        try {
          // null: the person pressed Escape, which needs no message.
          const shot = await window.chatAppDesktop?.captureScreen?.();
          if (shot) onShot(shot);
        } catch (e) {
          // The app's own sentence when it has one (desktop/lib/screenshot.mjs).
          const said = bridgeText(e);
          onError(/^(Chat couldn't|That screenshot)/.test(said) ? said : SCREENSHOT_FAILED);
        }
      }}
      className={controlButton}
    >
      <Camera />
      <span className={controlLabel}>Screenshot</span>
    </button>
  );
}

function iconFor(a: Attachment) {
  return a.kind === "folder" ? <Folder /> : <FileText />;
}

function detail(a: Attachment) {
  if (a.kind === "folder") return a.path ?? a.name;
  return `${a.name} · ${formatSize(a.size)}${a.truncated ? " · cut short" : ""}`;
}

/** The draft's attachments at the top of the composer's card: pictures as thumbnails, the rest
 *  as tiles with an icon and a name. */
export function DraftAttachments({
  items,
  onRemove,
}: {
  items: Attachment[];
  onRemove: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pb-2.5">
      {items.map((a) =>
        a.kind === "image" ? (
          <figure key={a.id} title={detail(a)} className="group/att relative m-0 size-12 overflow-hidden rounded-xl ring-1 ring-foreground/10">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={a.dataUrl} alt={a.name} className="size-full object-cover" />
            <RemoveButton
              name={a.name}
              onClick={() => onRemove(a.id)}
              className="top-1 right-1 bg-background/85 text-foreground opacity-0 group-hover/att:opacity-100"
            />
          </figure>
        ) : (
          <span
            key={a.id}
            title={detail(a)}
            className="relative inline-flex h-12 max-w-64 items-center gap-2 rounded-xl bg-foreground/5 pr-8 pl-1.5 text-sm font-medium ring-1 ring-foreground/6"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-background text-muted-foreground [&_svg]:size-4">
              {iconFor(a)}
            </span>
            <span className="truncate">{a.name}</span>
            <RemoveButton
              name={a.name}
              onClick={() => onRemove(a.id)}
              className="top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            />
          </span>
        ),
      )}
    </div>
  );
}

function RemoveButton({ name, onClick, className }: { name: string; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-label={`Remove ${name}`}
      onClick={onClick}
      className={cn(
        "absolute grid size-5 place-items-center rounded-full outline-none transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-3",
        className,
      )}
    >
      <X />
    </button>
  );
}

/** What a sent user message carried, above its bubble: pictures in a row, then file chips. */
export function SentAttachments({ items }: { items: Attachment[] }) {
  const images = items.filter((a) => a.kind === "image");
  const others = items.filter((a) => a.kind !== "image");
  return (
    <>
      {images.length > 0 && (
        <div className="flex max-w-[80%] flex-wrap justify-end gap-2">
          {images.map((a) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={a.id}
              src={a.dataUrl}
              alt={a.name}
              title={a.name}
              className="max-h-48 max-w-full rounded-2xl ring-1 ring-foreground/8 object-contain"
            />
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {others.map((a) => (
            <span
              key={a.id}
              title={detail(a)}
              className="inline-flex h-8 max-w-64 items-center gap-1.5 rounded-xl bg-muted px-3 text-sm [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
            >
              {iconFor(a)}
              <span className="truncate">{a.name}</span>
            </span>
          ))}
        </div>
      )}
    </>
  );
}
