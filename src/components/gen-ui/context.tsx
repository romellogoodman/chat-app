"use client";
// What a widget can do from inside a reply: send the reader's pick as the next message, and keep
// its own state on the message it lives in.
import { createContext, use, type ReactNode } from "react";

export type GenUIActions = {
  /** Sends text as the reader's next message. */
  send: (text: string) => void;
  /** False while a reply is streaming, or in a chat that isn't open. */
  canSend: boolean;
  setWidgetState: (messageId: string, key: string, value: unknown) => void;
};

export const GenUIContext = createContext<GenUIActions | null>(null);

/** The reply a widget sits in. */
export type WidgetHost = { messageId: string; state?: Record<string, unknown>; streaming: boolean };

export const WidgetHostContext = createContext<WidgetHost | null>(null);

/** A widget's saved state (by `key`), and the actions it may take. */
export function useWidget<T>(key: string) {
  const actions = use(GenUIContext);
  const host = use(WidgetHostContext);
  return {
    state: host?.state?.[key] as T | undefined,
    setState: (value: T) => host && actions?.setWidgetState(host.messageId, key, value),
    send: actions?.send ?? (() => {}),
    canSend: Boolean(actions?.canSend) && !host?.streaming,
    /** True while the reply it sits in is still being written. */
    streaming: Boolean(host?.streaming),
  };
}

/** The element around one widget: the agent bridge reports and acts only on what's inside one
 *  (src/lib/gen-ui/bridge.ts), and reads which reply, which saved state and which kind it is. */
export function WidgetRoot({ type, widgetKey, children }: { type: string; widgetKey: string; children: ReactNode }) {
  const host = use(WidgetHostContext);
  return (
    <div data-gen-ui={type} data-message-id={host?.messageId} data-widget-key={widgetKey}>
      {children}
    </div>
  );
}
