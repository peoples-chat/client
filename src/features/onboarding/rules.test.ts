// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/AvatarImageCropperTests.swift, SignUpDraftStoreTests.swift,
// CreateIdentityOnboardingTests.swift (the readiness waiter), with the rules of ContentSanitizer.swift and
// PhotoSelectionFailure.swift
import { beforeEach, describe, expect, it } from "vitest";
import { PhotoStorageError } from "./createIdentity";
import {
  byteCountIsAllowed,
  clampedOffset,
  cropRect,
  dimensionsAreAllowed,
  fittedCropSide,
  initialCrop,
  maximumEncodedBytes,
  moved,
  resized,
  zoomed,
} from "./cropper";
import { browserPhotos, canRetry, PhotoError, photoFailure, photoMenu } from "./photo";
import { displayName, imageUrl, multilineText } from "./sanitize";
import { SetupWaitError, type SetupReadiness, type WaitClock, waitForReadiness } from "./service";
import {
  createSignUpDraftStore,
  draftKey,
  initialProfile,
  matchesPublishedProfile,
  newDraft,
  recoveredAccount,
  type SignUpDraft,
} from "./signUpDraft";

const account = (accountIdHex: string, signedOut = false) => ({ accountRef: accountIdHex, accountIdHex, signedOut });
const photo = { data: "AQID", mediaType: "image/jpeg", dim: "1024x1024" };

describe("names and texts", () => {
  it.each([
    ["  Ada \n Lovelace\t", "Ada Lovelace"],
    ["A\u202Eda\u200B", "Ada"],
    ["A\u0000da\u2060", "Ada"],
    ["\u3164\u2800", null],
    [" \n\t ", null],
    ["x".repeat(90), "x".repeat(80)],
  ])("makes %j a name", (raw, name) => {
    expect(displayName(raw)).toBe(name);
  });

  it("counts what one sees, and bounds what it is made of", () => {
    expect(displayName("é".repeat(81))).toBe("é".repeat(80));
    expect([...(displayName(`a${"\u0301".repeat(5000)}`) ?? "")]).toHaveLength(640);
  });

  it.each([
    [" Hi \r\n\r\n\r\n\r\nthere ", "Hi \n\nthere"],
    ["a\rb", "a\nb"],
    [" \n\t", null],
    ["y".repeat(1001), "y".repeat(1000)],
  ])("makes %j a text", (raw, text) => {
    expect(multilineText(raw)).toBe(text);
  });
});

describe("the address of a picture", () => {
  it.each(["https://example.com/a.jpg", "https://example.com:443/a.jpg", "HTTPS://1.1.1.1/a.jpg"])("takes %s", (url) => {
    expect(imageUrl(` ${url} `)).not.toBeNull();
  });

  it.each([
    "", "http://example.com/a.jpg", "data:image/png;base64,AA", "javascript:alert(1)", "https:///a.jpg",
    "https://user:pass@example.com/a", "https://example.com:8443/a", "https://localhost/a", "https://localhost./a",
    "https://127.0.0.1/a", "https://10.1.2.3/a", "https://172.20.0.1/a", "https://192.168.1.1/a", "https://169.254.1.1/a",
    "https://100.64.0.1/a", "https://198.18.0.1/a", "https://203.0.113.9/a", "https://224.0.0.1/a", "https://2130706433/a",
    "https://0x7f.1/a", "https://127.0.0.01/a", "https://134744072/a", "https://%31%32%37.0.0.1/a", "https://[::1]/a",
    `https://example.com/${"a".repeat(2048)}`,
  ])("refuses %s", (url) => {
    expect(imageUrl(url)).toBeNull();
  });
});

describe("the crop", () => {
  const wide = { width: 800, height: 400 };

  it("never shows beside the picture", () => {
    expect(clampedOffset({ x: 500, y: -500 }, wide, { side: 200, zoom: 1 })).toEqual({ x: 100, y: 0 });
    expect(moved(initialCrop(200), wide, { x: -500, y: 9 }).offset).toEqual({ x: -100, y: 0 });
  });

  it("is zoomed from 1 to 6 times, around its middle", () => {
    const near = zoomed({ ...initialCrop(200), offset: { x: 50, y: 0 } }, wide, 2);
    expect(near).toEqual({ side: 200, zoom: 2, offset: { x: 100, y: 0 } });
    expect(zoomed(near, wide, 99).zoom).toBe(6);
    expect(zoomed(near, wide, 0.1).zoom).toBe(1);
    expect(zoomed(near, wide, Number.NaN).zoom).toBe(1);
  });

  it("keeps its framing in a square of another size", () => {
    const large = { side: 300, zoom: 1, offset: { x: 60, y: 0 } };
    const small = resized(large, wide, 150);
    expect(small.offset).toEqual({ x: 30, y: 0 });
    expect(cropRect(wide, small)).toEqual(cropRect(wide, large));
    expect(resized({ side: 300, zoom: 1, offset: { x: 400, y: 400 } }, wide, 150).offset).toEqual({ x: 75, y: 0 });
  });

  it("is a square of the picture", () => {
    expect(cropRect(wide, initialCrop(200))).toEqual({ x: 200, y: 0, side: 400 });
    expect(cropRect(wide, { side: 200, zoom: 2, offset: { x: 300, y: 100 } })).toEqual({ x: 0, y: 0, side: 200 });
    expect(cropRect({ width: 1, height: 1 }, { side: 300, zoom: 6, offset: { x: 0, y: 0 } })).toEqual({ x: 0, y: 0, side: 1 });
  });

  it("fits a low window", () => {
    expect(fittedCropSide({ width: 393, height: 300 })).toBe(300);
    expect(fittedCropSide({ width: 874, height: 248 })).toBe(248);
    expect(fittedCropSide({ width: 640, height: 60 })).toBe(140);
    expect(fittedCropSide({ width: 0, height: 0 })).toBe(140);
  });

  it("refuses empty, oversized and extreme pictures", () => {
    expect([0, 1, maximumEncodedBytes, maximumEncodedBytes + 1].map(byteCountIsAllowed)).toEqual([false, true, true, false]);
    expect(dimensionsAreAllowed({ width: 8064, height: 6048 })).toBe(true);
    expect(dimensionsAreAllowed({ width: 0, height: 100 })).toBe(false);
    expect(dimensionsAreAllowed({ width: 100_000, height: 100_000 })).toBe(false);
  });
});

describe("a file that is no photo", () => {
  const file = (size: number, type: string) => {
    const made = new File(["x"], "a", { type });
    Object.defineProperty(made, "size", { value: size });
    return made;
  };

  it.each([
    [maximumEncodedBytes + 1, "image/jpeg", "tooLarge"],
    [0, "image/jpeg", "unsupported"],
    [10, "image/svg+xml", "unsupported"],
  ])("of %d bytes of %s is %s", async (size, type, failure) => {
    await expect(browserPhotos.open(file(size, type))).rejects.toMatchObject({ failure });
  });

  it("is told apart from one to try again", () => {
    expect(photoFailure(new PhotoError("unsupported"))).toBe("unsupported");
    expect(photoFailure(new PhotoStorageError())).toBe("storage");
    expect(photoFailure(new Error("anything"))).toBe("preparation");
    expect((["tooLarge", "unsupported", "preparation", "storage"] as const).map(canRetry)).toEqual([false, false, true, true]);
  });
});

describe("the photo menu (WNPhotoMenuAction.available)", () => {
  it("has the camera where there is one, and Remove only for a photo", () => {
    expect(photoMenu({ camera: true, hasPhoto: true })).toEqual(["camera", "choose", "remove"]);
    expect(photoMenu({ camera: true, hasPhoto: false })).toEqual(["camera", "choose"]);
    expect(photoMenu({ camera: false, hasPhoto: true })).toEqual(["choose", "remove"]);
    expect(photoMenu({ camera: false, hasPhoto: false })).toEqual(["choose"]);
  });
});

describe("the draft", () => {
  beforeEach(() => localStorage.clear());
  const submitted = (change: Partial<SignUpDraft> = {}): SignUpDraft => ({ ...newDraft(), stage: "creating", ...change });

  it("comes back, and an old or late write does not undo what came after", () => {
    const store = createSignUpDraftStore();
    const old = submitted({ displayName: "Alice", photo });
    const draft = { ...old, revision: 2, displayName: "New name" };
    store.save(draft);
    store.save(old);
    expect(createSignUpDraftStore().load()).toEqual(draft);
    store.clear(draft.id);
    store.save({ ...draft, revision: 3 });
    expect(createSignUpDraftStore().load()).toBeNull();
  });

  it("is not kept before it is submitted", () => {
    const store = createSignUpDraftStore();
    const draft = { ...newDraft(), displayName: "Alice", photo };
    store.save(draft);
    expect(localStorage.getItem(draftKey)).toBeNull();
    localStorage.setItem(draftKey, JSON.stringify(draft));
    expect(store.load()).toBeNull();
    expect(localStorage.getItem(draftKey)).toBeNull();
  });

  it.each([
    "broken", "", "null", "[]",
    JSON.stringify({ ...newDraft(), version: 2 }),
    JSON.stringify({ ...newDraft(), stage: "unknown" }),
    JSON.stringify({ ...newDraft(), photo: { data: 1 } }),
  ])("that cannot be read stays (%j)", (text) => {
    localStorage.setItem(draftKey, text);
    const store = createSignUpDraftStore();
    expect(() => store.load()).toThrow("unreadable");
    expect(localStorage.getItem(draftKey)).toBe(text);
    store.discardUnrestorable();
    expect(localStorage.getItem(draftKey)).toBeNull();
  });

  it("says when it could not be written", () => {
    const refused = () => {
      throw new Error("quota");
    };
    const store = createSignUpDraftStore(() => ({ getItem: () => null, setItem: refused, removeItem: refused }));
    expect(() => store.save(submitted())).toThrow("writeFailed");
  });

  it("never takes a new account for its own", () => {
    const before = submitted({ baselineAccountIds: ["existing"] });
    expect(recoveredAccount(before, [account("existing"), account("other", true)])).toBeNull();
    for (const accounts of [[account("existing"), account("imported")], [account("imported"), account("another")]]) {
      expect(() => recoveredAccount(before, accounts)).toThrow("ambiguousAccount");
    }
    const created = submitted({ accountIdHex: "created" });
    expect(recoveredAccount(created, [account("created"), account("imported")])?.accountIdHex).toBe("created");
    expect(() => recoveredAccount(created, [account("imported")])).toThrow("accountUnavailable");
    expect(() => recoveredAccount(created, [account("created", true)])).toThrow("accountUnavailable");
    expect(recoveredAccount({ ...created, stage: "resetting" }, [account("imported")])).toBeNull();
  });

  it("is published when every detail is", () => {
    const draft = submitted({ displayName: " Alice ", uploadedPhotoUrl: "https://example.com/photo.jpg" });
    const first = initialProfile(draft);
    if (!first) throw new Error("no profile");
    expect(first).toMatchObject({ name: "Alice", displayName: "Alice", about: null, picture: null });
    const matching = { ...first, picture: draft.uploadedPhotoUrl };
    expect(matchesPublishedProfile(draft, matching)).toBe(true);
    expect(matchesPublishedProfile(draft, first)).toBe(false);
    // The form has no About: one published by an earlier version is not a difference.
    expect(matchesPublishedProfile(draft, { ...matching, about: "Old bio" })).toBe(true);
    expect(matchesPublishedProfile(draft, { ...matching, name: "Other" })).toBe(false);
    expect(initialProfile(submitted({ displayName: " " }))).toBeNull();
  });
});

describe("waiting for the setup", () => {
  function immediateClock(): WaitClock {
    let now = 0;
    return {
      now: () => now,
      sleep: async (milliseconds) => {
        now += milliseconds;
      },
    };
  }
  const { signal } = new AbortController();

  it("ends when the account is ready on the network", async () => {
    const states: SetupReadiness[] = ["initializing", "localReady", "publishing", "networkReady"];
    const clock = immediateClock();
    await waitForReadiness(async () => states.shift() ?? "publishing", { signal, clock });
    expect(states).toEqual([]);
    expect(clock.now()).toBe(750);
  });

  it("asks every quarter of a second, for a minute", async () => {
    const clock = immediateClock();
    let asked = 0;
    const waiting = waitForReadiness(
      async () => {
        asked += 1;
        return "publishing";
      },
      { signal, clock },
    );
    await expect(waiting).rejects.toEqual(new SetupWaitError("timedOut"));
    expect(asked).toBe(241);
    expect(clock.now()).toBe(60_000);
  });

  it("ends when the setup needs the user, and when it is cancelled", async () => {
    await expect(waitForReadiness(async () => "recoveryRequired", { signal })).rejects.toThrow("recoveryRequired");
    const abort = new AbortController();
    const waiting = waitForReadiness(async () => "publishing", { signal: abort.signal });
    setTimeout(() => abort.abort(), 5);
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  });
});
