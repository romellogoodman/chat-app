"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square } from "lucide-react";
import { insertIntoDraft, setDraft, useDraft } from "@/lib/drafts";
import type { Dictation } from "@/lib/transcribe";
import { cn } from "@/lib/utils";
import { DictateControls, useVoice } from "./voice";

/**
 * ready: nothing running. submitted: sent, no token yet. streaming: tokens arriving.
 * error: the last reply failed (or the message couldn't be sent).
 */
export type ComposerStatus = "ready" | "submitted" | "streaming" | "error";

// Chromium (so the desktop app too) and Safari 26 size the field from its content in CSS.
const cssAutosize =
  typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

/** The draft, then dictated words: on a new line after a line break, else after a space. */
function joinDraft(draft: string, words: string) {
  if (!draft.trim()) return words;
  return draft + (/\s$/.test(draft) ? "" : " ") + words;
}

/** The composer on a saved draft (src/lib/drafts.ts). It alone reads the text, so a keystroke
 *  redraws the box and nothing else. */
export function DraftComposer({
  draftKey,
  onType,
  ...props
}: Omit<React.ComponentProps<typeof Composer>, "value" | "onChange"> & { draftKey: string; onType?: () => void }) {
  const value = useDraft(draftKey);
  return (
    <Composer
      {...props}
      draftKey={draftKey}
      value={value}
      onChange={(v) => {
        setDraft(draftKey, v);
        onType?.();
      }}
    />
  );
}

/**
 * The message box: the page's one raised card. Attachments, then the words, then a row of quiet
 * controls (`controls`: Attach and the model; Dictate, or the recording state) and a round Send.
 * The empty state and the thread use this same component.
 */
export function Composer({
  draftKey = "",
  value,
  onChange,
  onSend,
  onStop,
  status,
  disabled,
  placeholder,
  attachments,
  hasAttachments,
  dictation,
  onNotice,
  controls,
  trailing,
  steer,
  onPaste,
}: {
  /** Which draft the box holds, so dictated words go to the one they were spoken into. */
  draftKey?: string;
  value: string;
  onChange: (v: string) => void;
  /** Sends the draft. Return false if it couldn't be sent; the draft stays either way until the
   *  caller clears it. */
  onSend: () => boolean | void;
  onStop: () => void;
  status: ComposerStatus;
  disabled?: boolean;
  placeholder: string;
  /** Drawn at the top of the card, above the words. */
  attachments?: React.ReactNode;
  /** Something is attached, so the message can go without words. */
  hasAttachments?: boolean;
  /** Where Dictate's words come from, or why it's off. */
  dictation: Dictation;
  /** Something to tell the user under the box (a refused microphone, a failed transcription). */
  onNotice: (message: string | null) => void;
  /** The bottom row's left side: Attach and the model. */
  controls?: React.ReactNode;
  /** The bottom row's right side, before Dictate (the context meter). */
  trailing?: React.ReactNode;
  /** Agent chats: words typed while it runs are sent (to steer it); Stop shows when the box is
   *  empty. */
  steer?: boolean;
  onPaste?: React.ClipboardEventHandler<HTMLTextAreaElement>;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // IME: Enter picks a candidate while composing. Safari fires compositionend before the keydown
  // of that same Enter (with isComposing already false), so also check the 229 keyCode it uses.
  const composing = useRef(false);

  // Grow with the text, up to about ten lines, then scroll (fallback for browsers without
  // field-sizing).
  useEffect(() => {
    const el = ref.current;
    if (!el || cssAutosize) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 240) + "px";
  }, [value]);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  // The draft a take was started in: follows the box only while nothing is being recorded.
  const [spokenInto, setSpokenInto] = useState(draftKey);
  // Done puts the words after the draft as ordinary, editable text; nothing is sent.
  const voice = useVoice(
    dictation,
    (text) => {
      // Still transcribing when the person moved on: the words stay with their own chat.
      if (spokenInto !== draftKey) return insertIntoDraft(spokenInto, text);
      onChange(joinDraft(value, text));
      onNotice(null);
      ref.current?.focus();
    },
    onNotice,
  );
  // Opening another chat drops a take that's still recording.
  const { state: voiceState, discard } = voice;
  if (voiceState === "idle" && spokenInto !== draftKey) setSpokenInto(draftKey);
  useEffect(() => {
    if (voiceState === "recording" && spokenInto !== draftKey) discard();
  }, [draftKey, spokenInto, voiceState, discard]);
  // While recording (and the last pass), the words so far show muted after the draft.
  const live = voice.state !== "idle" && spokenInto === draftKey;
  const shown = live && voice.live ? joinDraft(value, voice.live) : value;

  const running = status === "submitted" || status === "streaming";
  const canSend =
    (value.trim().length > 0 || !!hasAttachments) && !disabled && !live;
  // While recording, the round button stops the recording (the words stay in the box).
  const recording = voice.state === "recording";
  return (
    <form
      data-status={status}
      data-live={live || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (recording) voice.finish();
        else if (running && !(steer && canSend)) onStop();
        else if (canSend) onSend();
      }}
      className="rounded-[24px] bg-card pt-3.5 pr-3 pb-2.5 pl-[18px] text-card-foreground shadow-[0_0_0_1px_var(--raise-line),0_4px_20px_var(--lift)] transition-shadow focus-within:shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_14%,transparent),0_4px_20px_var(--lift)]"
    >
      {attachments}
      <textarea
        ref={ref}
        rows={1}
        name="message"
        aria-label="Message"
        value={shown}
        readOnly={live}
        placeholder={live ? "Listening…" : placeholder}
        onChange={(e) => onChange(e.target.value)}
        onPaste={onPaste}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey) return;
          if (
            composing.current ||
            e.nativeEvent.isComposing ||
            e.keyCode === 229
          )
            return;
          e.preventDefault();
          // Enter sends but never stops; one path through the form's submit for both.
          if ((!running || steer) && canSend) e.currentTarget.form?.requestSubmit();
        }}
        className={cn(
          "block max-h-60 min-h-11 w-full resize-none bg-transparent pr-1.5 text-base leading-6 outline-none [field-sizing:content] placeholder:text-faint",
          live && "text-muted-foreground",
        )}
      />
      <div className="mt-1 -ml-[9px] flex items-center gap-0.5 text-sm text-muted-foreground">
        <div className="flex min-w-0 items-center gap-0.5">{controls}</div>
        <span className="flex-1" />
        {trailing}
        <DictateControls voice={voice} dictation={dictation} />
        <button
          type="submit"
          aria-label={recording ? "Stop recording" : running && !(steer && canSend) ? "Stop" : "Send"}
          disabled={!recording && !running && !canSend}
          className={cn(
            "ml-1.5 flex size-[34px] shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-card",
            !recording && !running && !canSend && "opacity-25",
          )}
        >
          {recording || (running && !(steer && canSend)) ? (
            <Square className="size-3 fill-current" />
          ) : (
            <ArrowUp className="size-4" />
          )}
        </button>
      </div>
    </form>
  );
}
