// SPDX-License-Identifier: AGPL-3.0-only
// The account key as a file and on the clipboard (core/crates/domain/src/api/key_export.rs). A computer "saves" under
// the name it was offered; the fake phone hands the file to its share sheet (`phone.share.shared`) and answers as the
// sheet does. The clipboard is the browser's, where it lets the page write; the fake keeps the last copy for tests.
import type { CommandError, CopySecretOutcome, KeyFileOutcome, ProtectedKeyOutcome, RuntimeError } from "../../backend";
import type { KeyInput, KeyInputFrom } from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { fakeLimits } from "./app";

/**
 * The protected copy the fake makes: as long as a real one (NIP-49 is 162 characters), of its letters, and plainly not a
 * key. The fake opens it with `fakeKeyPassword`, as `openProtectedKey`.
 */
export const fakeProtectedKey = `ncryptsec1${"thefakesecret".repeat(13)}`.slice(0, 162);
/** The password that opens `fakeProtectedKey`, whatever it was saved with. */
export const fakeKeyPassword = "correct horse battery";
/** A protected copy that asks more of the device than it gives (NIP-49's LOG_N too high). */
export const fakeCostlyKey = `ncryptsec1${"thecqstlycqpy".repeat(13)}`.slice(0, 162);
/** What `fakeProtectedKey` opens to: NIP-19's example. */
export const fakeOpenedKey = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";

/** As the back end: spaces, a `nostr:` in front and the case do not matter. */
const copyIn = (text: string) => text.replace(/\s+/g, "").toLowerCase().replace(/^nostr:/, "");
const protectedShape = /^ncryptsec1[ac-hj-np-z02-9]{50,300}$/;

/** What a text of the key form is (`classifyKeyInput`), by its shape only: the fake checks no key's checksum. */
export function fakeKeyInput(text: string, from: KeyInputFrom): KeyInput {
  const copy = copyIn(text);
  const nsec = from === "field" ? text.trim().toLowerCase() : copy;
  if (/^nsec1[ac-hj-np-z02-9]{58}$/.test(nsec)) return { type: "privateKey", nsec };
  if (protectedShape.test(copy)) return { type: "protectedKey", copy };
  return from === "field" && /^bunker:\/\//i.test(text.trim()) ? { type: "bunkerLink" } : { type: "none" };
}

/** As the back end refuses a password for a protected copy. The fake counts letters, not what a reader sees as one. */
export function tooShort(passphrase: string) {
  if (passphrase === "") return fail({ code: "EmptyPassphrase" });
  const minimum = fakeLimits.keyPasswordMinimum;
  return [...passphrase].length < minimum ? fail({ code: "PassphraseTooShort", minimum }) : null;
}

/** As the back end names the file: no folders, not hidden, `.txt` at the end. */
export function fakeKeyFileName(offered: string): string {
  const last =
    offered
      .split(/[/\\]/)
      .filter((piece) => piece.trim() !== "")
      .pop() ?? "";
  const name = last.trim().replace(/^\.+/, "").replace(/[.\s]+$/, "") || "account-key";
  return /\.txt$/i.test(name) ? name : `${name}.txt`;
}

/** What a test can see of the clipboard. */
export const fakeClipboard = { last: null as string | null, copies: 0 };

export const key_export = (({ accounts: state, runtime, phone }: FakeContext) => {
  type Failed = { status: "error"; error: CommandError | RuntimeError };
  const whileOpen = <Answer>(answer: () => Answer): Answer | Failed => {
    const { phase } = runtime.state();
    if (phase === "failed" || phase === "closed") return { status: "error", error: { code: "runtimeUnavailable" } };
    return answer();
  };
  return {
    saveAccountKey: async (accountRef: string, passphrase: string, fileName: string, title: string) =>
      whileOpen(() => {
        if (!state.find(accountRef)) return fail({ code: "UnknownAccount", accountRef });
        const refused = tooShort(passphrase);
        if (refused) return refused;
        const name = fakeKeyFileName(fileName);
        if (!phone) return ok<KeyFileOutcome>({ type: "saved", fileName: name });
        const sheet = phone.share;
        sheet.shared.push({ text: null, leases: [], title, files: [{ fileName: name, mediaType: "text/plain" }] });
        const answer = sheet.answer;
        if (answer.type === "shared") return ok<KeyFileOutcome>({ type: "shared", completed: answer.completed });
        if (answer.type === "noTarget") return ok<KeyFileOutcome>({ type: "noTarget" });
        return ok<KeyFileOutcome>({ type: "failed" });
      }),
    /** Opens only its own copy; any other one is "made with another password". */
    openProtectedKey: async (text: string, password: string): Promise<ProtectedKeyOutcome> => {
      const copy = copyIn(text);
      if (!protectedShape.test(copy)) return { type: "notAKey" };
      if (copy === fakeCostlyKey) return { type: "unsupported" };
      if (copy === fakeProtectedKey && password === fakeKeyPassword) return { type: "opened", nsec: fakeOpenedKey };
      return { type: "wrongPassword" };
    },
    copySecretText: async (text: string): Promise<CopySecretOutcome> => {
      if (text.trim() === "") return { type: "failed" };
      fakeClipboard.last = text;
      fakeClipboard.copies += 1;
      // The browser build copies for real, where the browser lets it.
      await globalThis.navigator?.clipboard?.writeText(text).catch(() => {});
      return { type: "copied", seconds: 120 };
    },
  };
}) satisfies FakeArea;
