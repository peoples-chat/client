import { useEffect, useRef, useState } from "react";
import { Button } from "./Button";

/** Copy for a public key shown as an npub: the user's own (#129) and another person's (#195). */
export function CopyKey({ npub, testId }: { npub: string; testId: string }) {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);

  async function copyNpub() {
    setCopy(await copyPublicKey(npub, navigator.clipboard));
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopy("idle"), 2000);
  }

  return (
    <Button size="small" variant="secondary" onClick={copyNpub} aria-live="polite" data-testid={testId}>
      {copy === "copied" ? "Copied" : copy === "failed" ? "Could not copy" : "Copy"}
    </Button>
  );
}

/** Hands the plain npub, and nothing else, to the clipboard (#129). */
export async function copyPublicKey(
  npub: string,
  clipboard: Pick<Clipboard, "writeText">,
): Promise<"copied" | "failed"> {
  try {
    await clipboard.writeText(npub);
    return "copied";
  } catch {
    return "failed";
  }
}
