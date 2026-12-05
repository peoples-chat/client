// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/ImportIdentityViewModel.swift
// (recordPastedClipboardToken, clipboardTokenForImportedIdentity, consumeClipboardTokenForImportedIdentity, the clear in
// runImport's defer, scrubDismissedImportState) and SensitiveClipboard.swift (capture at a paste, clear(matching:))
// A private key that was pasted is taken off the clipboard after the sign-in, whatever became of it, or when the form is
// left. Only while the clipboard has not changed since the paste: the back end compares its generation, and never reads it.
import type { Backend } from "../../../backend/backend";
import { normalizedNsec } from "./nsec";

/** A paste that put a private key in the field, and the clipboard's generation at that paste. */
export interface PastedKey {
  generation: number;
  nsec: string;
}

/** What a paste left in the field. Nothing when that is not a key, or the system does not count the clipboard's changes. */
export function recordPaste(generation: number | null, resulting: string): PastedKey | null {
  const nsec = normalizedNsec(resulting);
  return generation === null || nsec === null ? null : { generation, nsec };
}

/** The generation to clear by after `imported` was used: only when it is the key that was pasted, not one edited since. */
export function generationFor(pasted: PastedKey | null, imported: string): number | null {
  const nsec = normalizedNsec(imported);
  return pasted !== null && nsec !== null && nsec === pasted.nsec ? pasted.generation : null;
}

export type PasteTracker = ReturnType<typeof createPasteTracker>;

/** The last paste of a form's key field, and the clear by it. */
export function createPasteTracker(backend: Pick<Backend, "commands">) {
  const { commands } = backend;
  const none = Promise.resolve<PastedKey | null>(null);
  let pasted = none;
  /** A paste has begun: its generation is on its way, and the next change is what it made. */
  let capturing: Promise<number | null> | null = null;

  const clear = async (generation: number | null) => {
    if (generation !== null) await commands.clearPastedKey(generation).catch(() => false);
  };

  return {
    /** A paste begins. The generation is taken before its text is used. */
    pasting() {
      capturing = commands.pastedKeyGeneration().catch(() => null);
    },
    /** The field's text changed. After a paste, this is what the paste made of it; anything else leaves the paste. */
    changed(text: string) {
      if (!capturing) return;
      const taken = capturing;
      capturing = null;
      pasted = taken.then((generation) => recordPaste(generation, text));
    },
    /**
     * The sign-in starts with `key`, so the paste is used up now. The returned function clears the clipboard; call it once
     * the sign-in ended, however it ended.
     */
    consume(key: string): () => Promise<void> {
      const mine = pasted;
      pasted = none;
      return async () => clear(generationFor(await mine, key));
    },
    /** The form is left without a sign-in: a pasted key goes from the clipboard too. */
    async dismiss() {
      const mine = pasted;
      pasted = none;
      capturing = null;
      await clear((await mine)?.generation ?? null);
    },
  };
}
