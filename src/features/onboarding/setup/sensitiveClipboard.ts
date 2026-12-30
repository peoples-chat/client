// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/ImportIdentityViewModel.swift
// (recordPastedClipboardToken, scrubDismissedImportState)
// A private key that was pasted is taken off the clipboard after the sign-in, whatever became of it, or when the form is
// left. The core keeps the paste and clears by it (core/crates/domain/src/identity/onboarding/clipboard.rs): the page says
// when a paste begins, what it made of the field, and when the form is left. It keeps no key to compare.
import type { Backend } from "../../../backend/backend";

export type PasteTracker = ReturnType<typeof createPasteTracker>;

/** What the core is told of the pastes into a form's key field, in order. */
export function createPasteTracker(backend: Pick<Backend, "commands">) {
  const { commands } = backend;
  /** A paste has begun, and the next change is what it made. */
  let pasting = false;
  let told: Promise<void> = Promise.resolve();
  const tell = (say: () => Promise<unknown>) => {
    told = told.then(say).then(
      () => {},
      () => {},
    );
    return told;
  };

  return {
    /** A paste begins. The core takes the clipboard's generation before the paste's text is used. */
    pasting() {
      pasting = true;
      void tell(() => commands.keyPasteBegan());
    },
    /** The field's text changed. After a paste, this is what the paste made of it; anything else leaves the paste. */
    changed(text: string) {
      if (!pasting) return;
      pasting = false;
      void tell(() => commands.keyPasteMade(text));
    },
    /** The core knows of every paste so far. A sign-in waits for this: it clears by the paste it used. */
    settled: () => told,
    /** The form is left without a sign-in: a pasted key goes from the clipboard too. */
    dismiss() {
      pasting = false;
      return tell(() => commands.keyFormLeft());
    },
  };
}
