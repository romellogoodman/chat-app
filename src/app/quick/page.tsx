import type { Metadata } from "next";
import { QuickEntry } from "@/components/chat/quick-entry";

export const metadata: Metadata = { title: "Quick entry" };

/** The desktop app's floating message box (⌥Space); desktop/lib/quick-entry.mjs loads it. */
export default function Quick() {
  return <QuickEntry />;
}
