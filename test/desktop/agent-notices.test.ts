// When Chat notifies about an agent, and when it keeps the Mac awake.
import { describe, expect, it, vi } from "vitest";

const modulePath = "../../desktop/lib/agent-notices.mjs";
const { noticeFor, lookingAt, keepAwake } = (await import(/* @vite-ignore */ modulePath)) as {
  noticeFor(event: object): string | null;
  lookingAt(at: { focused: boolean; url: string; chatId: string; incognito: boolean }): boolean;
  keepAwake(blocker: object): { set(working: boolean): void };
};

describe("noticeFor", () => {
  it("speaks of finishing, failing, questions and approvals", () => {
    expect(noticeFor({ type: "settled", aborted: false })).toMatch(/finished/);
    expect(noticeFor({ type: "settled", aborted: false, failed: true })).toMatch(/couldn't finish/);
    expect(noticeFor({ type: "exit", busy: true })).toMatch(/couldn't finish/);
    expect(noticeFor({ type: "question", question: "secret" })).not.toContain("secret");
    expect(noticeFor({ type: "approval", command: "secret" })).not.toContain("secret");
  });

  it("says nothing after Stop, or when pi ends between runs", () => {
    expect(noticeFor({ type: "settled", aborted: true })).toBeNull();
    expect(noticeFor({ type: "settled", aborted: false, stopped: true })).toBeNull();
    expect(noticeFor({ type: "exit", busy: true, stopped: true })).toBeNull();
    expect(noticeFor({ type: "exit", busy: false })).toBeNull();
    expect(noticeFor({ type: "text" })).toBeNull();
  });
});

describe("lookingAt", () => {
  const at = { focused: true, url: "http://127.0.0.1:4848/?chat=a", chatId: "a", incognito: false };
  it("is the chat in the window in front", () => {
    expect(lookingAt(at)).toBe(true);
    expect(lookingAt({ ...at, focused: false })).toBe(false);
    expect(lookingAt({ ...at, chatId: "b" })).toBe(false);
  });
  it("takes an incognito chat's window, which has no address", () => {
    const home = { ...at, url: "http://127.0.0.1:4848/", incognito: true };
    expect(lookingAt(home)).toBe(true);
    expect(lookingAt({ ...home, incognito: false })).toBe(false);
    expect(lookingAt({ ...home, url: "http://127.0.0.1:4848/?projects" })).toBe(false);
  });
});

describe("keepAwake", () => {
  it("holds one blocker while anything is at work", () => {
    const blocker = { start: vi.fn(() => 0), stop: vi.fn() };
    const awake = keepAwake(blocker);
    awake.set(false);
    awake.set(true);
    awake.set(true);
    expect(blocker.start.mock.calls).toEqual([["prevent-app-suspension"]]);
    awake.set(false);
    awake.set(false);
    expect(blocker.stop.mock.calls).toEqual([[0]]);
  });
});
