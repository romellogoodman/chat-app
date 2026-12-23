import { Check, Copy, X } from "lucide-react";

/** A copy button's icon, for useCopied's state. */
export function CopyIcon({ state, className = "size-4" }: { state: "yes" | "no" | null; className?: string }) {
  const Icon = state === "yes" ? Check : state === "no" ? X : Copy;
  return <Icon className={className} />;
}
