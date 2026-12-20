import type { Metadata } from "next";
import { DictateHud } from "@/components/chat/dictate-hud";

export const metadata: Metadata = { title: "Dictate anywhere" };

/** The desktop app's dictate-anywhere pill (hold Right ⌥); desktop/lib/dictate-anywhere.mjs loads it. */
export default function Dictate() {
  return <DictateHud />;
}
