// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/SensitiveClipboardTests.swift (the import's token)
import { describe, expect, it } from "vitest";
import { createFakeBackend } from "../../../backend/fake";
import { createPasteTracker, generationFor, recordPaste } from "./sensitiveClipboard";

// SensitiveClipboardTests.validNsec.
const nsec = {
  a: "nsec1afh3nysthqh47awpdewcw59wvvp499f8dvlyclmnv4gvpxdk56dsa6eqsn",
  b: "nsec12kcgs78l06p30jz7z7h3n2x2cy99nw2z6zspjdp7qc206887mwvs95lnkx",
  c: "nsec1c9wh8xy5eqdzln7n5t0ctgxjcrdug73gp5yj0x03gntn67h83twssdfhel",
};

describe("the paste of a key", () => {
  it("is not recorded without a generation, or for what is not a key", () => {
    expect(recordPaste(null, nsec.a)).toBeNull();
    expect(recordPaste(3, "https://example.com/unrelated")).toBeNull();
    expect(recordPaste(3, "nsec-fragment-from-clipboard")).toBeNull();
  });

  it("clears only for the key that was pasted, also with spaces around it", () => {
    const pasted = recordPaste(4, ` \n${nsec.c}\n `);
    expect(generationFor(pasted, nsec.c)).toBe(4);
    expect(generationFor(pasted, nsec.b)).toBeNull();
    expect(generationFor(null, nsec.c)).toBeNull();
    expect(generationFor(recordPaste(4, "https://example.com/unrelated"), nsec.a)).toBeNull();
  });

  it("is used up by the sign-in that took it", async () => {
    const backend = createFakeBackend();
    backend.clipboard.copy(nsec.c);
    const pastes = createPasteTracker(backend);
    pastes.pasting();
    pastes.changed(nsec.c);
    // Typing afterwards does not replace what the paste made.
    pastes.changed(`${nsec.c}x`);
    pastes.changed(nsec.c);
    const clear = pastes.consume(nsec.c);
    expect(await pastes.consume(nsec.c)()).toBeUndefined();
    await pastes.dismiss();
    expect(backend.calls("clearPastedKey")).toEqual([]);
    await clear();
    expect(backend.calls("clearPastedKey")).toEqual([[1]]);
    expect(backend.clipboard.text).toBeNull();
  });

  it("of a key edited into another one clears nothing", async () => {
    const backend = createFakeBackend();
    backend.clipboard.copy(nsec.a);
    const pastes = createPasteTracker(backend);
    pastes.pasting();
    pastes.changed(nsec.a);
    await pastes.consume(nsec.b)();
    expect(backend.calls("clearPastedKey")).toEqual([]);
    expect(backend.clipboard.text).toBe(nsec.a);
  });

  it("clears nothing where the system does not count the clipboard's changes", async () => {
    const backend = createFakeBackend({ pastedKeyGeneration: async () => null });
    backend.clipboard.copy(nsec.a);
    const pastes = createPasteTracker(backend);
    pastes.pasting();
    pastes.changed(nsec.a);
    await pastes.consume(nsec.a)();
    expect(backend.calls("clearPastedKey")).toEqual([]);
  });
});
