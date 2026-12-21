// Drives the sidebar's chat menu in a production build (open, Pin, Rename, keyboard, focus return)
// and prints what it saw, to compare two builds by eye: node bench/check-menu.mjs [checkout]

import { spawn } from "node:child_process";
import path from "node:path";
import { chromium } from "playwright-core";
const ROOT = process.argv[2] ?? path.resolve(import.meta.dirname, "..");
const app = spawn("npx", ["next", "start", "-p", "4419", "-H", "127.0.0.1"], { cwd: ROOT, stdio: "ignore" });
const APP = "http://127.0.0.1:4419";
for (let i = 0; i < 100; i++) { try { if ((await fetch(APP)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto(APP + "/icon.svg");
await page.evaluate(async () => {
  const db = await new Promise((res) => { const r = indexedDB.open("chat-app-chats", 1); r.onupgradeneeded = () => { for (const [n, k] of [["chats", "id"], ["projects", "id"], ["pictures", "hash"]]) r.result.createObjectStore(n, { keyPath: k }); }; r.onsuccess = () => res(r.result); });
  const tx = db.transaction("chats", "readwrite");
  const now = Date.now();
  for (let i = 0; i < 5; i++) tx.objectStore("chats").put({ id: "c" + i, updatedAt: now - i * 1000, changedAt: now, data: { id: "c" + i, title: "Chat number " + i, messages: [{ id: "m" + i, role: "user", content: "hi " + i, createdAt: now }], createdAt: now, updatedAt: now - i * 1000 } });
  await new Promise((r) => (tx.oncomplete = r));
});
await page.goto(APP);
const nav = page.locator('nav[aria-label="Chats"]');
await nav.getByText("Chat number 2").waitFor();
const rows = nav.getByRole("button", { name: "Chat options" });
console.log("triggers", await rows.count());
const row2 = nav.locator("div.group", { hasText: "Chat number 2" });
await row2.hover();
await row2.getByRole("button", { name: "Chat options" }).click();
const menu = page.getByRole("menu");
await menu.waitFor();
await page.waitForTimeout(400);
const tb = await row2.getByRole("button", { name: "Chat options" }).boundingBox();
const mb = await menu.boundingBox();
console.log("menu items", await menu.getByRole("menuitem").allTextContents());
console.log("trigger y", Math.round(tb.y + tb.height), "menu y", Math.round(mb.y), "trigger popup-open", await row2.getByRole("button", { name: "Chat options" }).getAttribute("data-popup-open"));
await menu.getByRole("menuitem", { name: "Pin" }).click();
await page.waitForTimeout(300);
console.log("pinned group", await nav.getByText("Pinned").count(), "first pinned text", await nav.locator("div.group").first().textContent());
// rename chat 3
const row3 = nav.locator("div.group", { hasText: "Chat number 3" });
await row3.hover();
await row3.getByRole("button", { name: "Chat options" }).click();
await page.getByRole("menu").getByRole("menuitem", { name: "Rename" }).click();
const input = nav.locator("input");
await input.waitFor();
console.log("rename focused", await input.evaluate((e) => e === document.activeElement), "value", await input.inputValue());
await input.fill("Renamed three");
await input.press("Enter");
await page.waitForTimeout(200);
console.log("renamed", await nav.getByText("Renamed three").count());
// keyboard: focus a trigger and open with Enter
await nav.locator("div.group", { hasText: "Chat number 4" }).getByRole("button", { name: "Chat options" }).focus();
await page.keyboard.press("Enter");
await page.getByRole("menu").waitFor();
await page.waitForTimeout(300);
console.log("keyboard menu focus", await page.evaluate(() => [document.activeElement?.tagName, document.activeElement?.getAttribute("role"), document.activeElement?.textContent?.slice(0, 20)]));
await page.keyboard.press("ArrowDown");
console.log("after ArrowDown", await page.evaluate(() => [document.activeElement?.getAttribute("role"), document.activeElement?.textContent?.slice(0, 20)]));
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
console.log("focus back on", await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "in row", await page.evaluate(() => document.activeElement?.closest("div.group")?.textContent));

await b.close(); app.kill(); process.exit(0);
