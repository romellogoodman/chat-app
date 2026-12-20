// Small builders for test data: a chat or message with only the fields a test cares about.
import type { Attachment, Chat, Message, Project } from "@/lib/types";

let n = 0;
const next = () => `${++n}`;

export function msg(fields: Partial<Message> & Pick<Message, "role">): Message {
  return { id: `m${next()}`, content: "", createdAt: 1_700_000_000_000, ...fields };
}

export function chat(fields: Partial<Chat> = {}): Chat {
  return { id: `c${next()}`, title: "A chat", messages: [], createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000, ...fields };
}

export function project(fields: Partial<Project> = {}): Project {
  return {
    id: `p${next()}`,
    name: "A project",
    instructions: "",
    files: [],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...fields,
  };
}

/** A 1×1 PNG as a data URL; `variant` changes one byte so each variant is a different picture. */
export function pngDataUrl(variant = 0): string {
  const bytes = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  bytes[bytes.length - 1] = (bytes[bytes.length - 1] + variant) & 0xff;
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

export function picture(dataUrl: string, name = "photo.png"): Attachment {
  return { id: `a${next()}`, name, kind: "image", mime: "image/png", size: 70, dataUrl };
}
