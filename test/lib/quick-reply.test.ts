import { describe, expect, it } from "vitest";
import { quickReplyRoute } from "@/lib/quick-reply";
import type { Chat } from "@/lib/types";

const chat: Chat = { id: "c", title: "t", messages: [], createdAt: 1, updatedAt: 1 };
const free = { hasModel: true, mustWait: false };

describe("a quick entry reply", () => {
  it("is sent, or queued behind a reply", () => {
    expect(quickReplyRoute(chat, free)).toBe("send");
    expect(quickReplyRoute(chat, { hasModel: true, mustWait: true })).toBe("queue");
  });
  it("never goes to a deleted, agent or incognito chat", () => {
    expect(quickReplyRoute(undefined, free)).toBe("gone");
    expect(quickReplyRoute({ ...chat, agent: { mode: "ask" } }, free)).toBe("gone");
    expect(quickReplyRoute({ ...chat, private: true }, free)).toBe("gone");
  });
  it("waits in the draft with no model chosen", () => {
    expect(quickReplyRoute(chat, { hasModel: false, mustWait: true })).toBe("no-model");
  });
});
