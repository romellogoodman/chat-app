import { useCallback, useEffect, useRef, useState } from "react";
import { copyText } from "./utils";

/** A copy button's state. "Copied" only once the clipboard has taken it; a refusal says so on the
 *  same button, a little longer. Then the button goes back to what it was. */
export function useCopied() {
  const [state, setState] = useState<"yes" | "no" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (text: string) => {
    const ok = await copyText(text);
    clearTimeout(timer.current);
    setState(ok ? "yes" : "no");
    timer.current = setTimeout(() => setState(null), ok ? 1500 : 2500);
    return ok;
  }, []);
  const label = (idle = "Copy") => (state === "yes" ? "Copied" : state === "no" ? "Couldn't copy" : idle);
  return { state, copy, label };
}
