// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/SensitiveClipboardTests.swift (the import's token)
// What the page tells the core of a paste. When the core clears by it is the core's
// (core/crates/domain/src/identity/onboarding/clipboard.rs, core/crates/domain/src/api/onboarding_tests.rs); the fake does
// as it does.
import { describe, expect, it } from "vitest";
import { createFakeBackend } from "../../../backend/fake";
import { createPasteTracker } from "./sensitiveClipboard";

// SensitiveClipboardTests.validNsec.
const nsec = {
  a: "nsec1afh3nysthqh47awpdewcw59wvvp499f8dvlyclmnv4gvpxdk56dsa6eqsn",
  b: "nsec12kcgs78l06p30jz7z7h3n2x2cy99nw2z6zspjdp7qc206887mwvs95lnkx",
  c: "nsec1c9wh8xy5eqdzln7n5t0ctgxjcrdug73gp5yj0x03gntn67h83twssdfhel",
};

function pasted(text: string) {
  const backend = createFakeBackend();
  backend.clipboard.copy(text);
  const pastes = createPasteTracker(backend);
  pastes.pasting();
  pastes.changed(text);
  return { backend, pastes };
}

describe("the paste of a key", () => {
  it("is told to the core in order: that it began, then what it made of the field", async () => {
    const { backend, pastes } = pasted(nsec.c);
    // Typing afterwards is not what the paste made.
    pastes.changed(`${nsec.c}x`);
    pastes.changed(nsec.c);
    await pastes.settled();
    expect(backend.calls("keyPasteBegan")).toEqual([[]]);
    expect(backend.calls("keyPasteMade")).toEqual([[nsec.c]]);
  });

  it("is not told of a key that was typed", async () => {
    const backend = createFakeBackend();
    const pastes = createPasteTracker(backend);
    pastes.changed(nsec.a);
    await pastes.settled();
    expect(backend.calls("keyPasteBegan")).toEqual([]);
    expect(backend.calls("keyPasteMade")).toEqual([]);
  });

  it("is used up by the sign-in that took it, which the tracker lets wait for the core", async () => {
    const { backend, pastes } = pasted(nsec.c);
    await pastes.settled();
    await backend.commands.beginOnboarding(nsec.c);
    expect(backend.clipboard.text).toBeNull();
    // Leaving the form afterwards has nothing to clear by.
    backend.clipboard.copy(nsec.c);
    await pastes.dismiss();
    expect(backend.calls("keyFormLeft")).toEqual([[]]);
    expect(backend.clipboard.text).toBe(nsec.c);
  });

  it("of a key edited into another one clears nothing", async () => {
    const { backend, pastes } = pasted(nsec.a);
    await pastes.settled();
    await backend.commands.beginOnboarding(nsec.b);
    expect(backend.clipboard.text).toBe(nsec.a);
  });

  it("goes from the clipboard when the form is left, unless something else was copied since", async () => {
    const left = pasted(nsec.a);
    await left.pastes.dismiss();
    expect(left.backend.clipboard.text).toBeNull();

    const copied = pasted(nsec.a);
    await copied.pastes.settled();
    copied.backend.clipboard.copy("https://example.com/some-link");
    await copied.pastes.dismiss();
    expect(copied.backend.clipboard.text).toBe("https://example.com/some-link");
  });

  it("goes on when the core cannot be told", async () => {
    const backend = createFakeBackend();
    backend.refuse("keyPasteBegan");
    const pastes = createPasteTracker(backend);
    pastes.pasting();
    pastes.changed(nsec.a);
    await pastes.settled();
    expect(backend.calls("keyPasteMade")).toEqual([[nsec.a]]);
  });
});
