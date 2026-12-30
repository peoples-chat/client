// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The page's side of the files pictures were cut from. That the core keeps them on disk, takes
// no key for a path, and removes them with an account and with an erase is the core's to prove
// (core/crates/domain/src/chats/people/originals.rs, identity/accounts/tests.rs); the hand-over of 0.1.16's IndexedDB
// is tried where there is one (tests/browser/originals.spec.ts).
import { describe, expect, it } from "vitest";
import { unwrap } from "./call";
import { createFakeBackend } from "./fake";
import { clearOriginal, loadOriginal, originalsHandedOver, saveOriginal, stampOriginalSrc } from "./originals";

const account = "ab".repeat(32);
const crop = { side: 200, zoom: 2.5, offset: { x: -12.5, y: 4 } };
const bytes = Uint8Array.from({ length: 70_000 }, (_, at) => at % 251);
const file = () => new Blob([bytes], { type: "image/png" });

describe("the file a picture was cut from", () => {
  it("comes back from the core as it was handed over: its bytes, its kind and its cut", async () => {
    const { commands } = createFakeBackend();
    expect(await saveOriginal(commands, account, { blob: file(), crop, src: null, pending: true })).toBe(true);
    const kept = await loadOriginal(commands, account);
    expect(kept).toMatchObject({ crop, src: null, pending: true });
    expect(kept?.blob.type).toBe("image/png");
    expect(new Uint8Array((await kept?.blob.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(bytes);
    expect(await loadOriginal(commands, `group:${account}`)).toBeNull();
  });

  it("is the picture that was on its way, and not one published since", async () => {
    const { commands } = createFakeBackend();
    await saveOriginal(commands, account, { blob: file(), crop, src: null, pending: true });
    await stampOriginalSrc(commands, account, "https://pictures.example/mine.jpg");
    expect(await loadOriginal(commands, account)).toMatchObject({ src: "https://pictures.example/mine.jpg", pending: false });
    await stampOriginalSrc(commands, account, "https://pictures.example/another-device.jpg");
    expect((await loadOriginal(commands, account))?.src).toBe("https://pictures.example/mine.jpg");
  });

  it("is forgotten when the picture is removed", async () => {
    const { commands } = createFakeBackend();
    await saveOriginal(commands, account, { blob: file(), crop, src: null, pending: false });
    await clearOriginal(commands, account);
    expect(await loadOriginal(commands, account)).toBeNull();
  });

  it("is not kept under a key that names nobody", async () => {
    const { commands } = createFakeBackend();
    expect(await saveOriginal(commands, "../settings", { blob: file(), crop, src: null, pending: false })).toBe(false);
    expect(await loadOriginal(commands, "../settings")).toBeNull();
  });

  it("goes with an account, the groups' too, without the page doing anything", async () => {
    const backend = createFakeBackend();
    const { commands } = backend;
    const [first] = (await unwrap(commands.listAccounts())).accounts;
    await saveOriginal(commands, first!.accountIdHex, { blob: file(), crop, src: null, pending: false });
    await saveOriginal(commands, "group:abc", { blob: file(), crop, src: null, pending: false });
    await unwrap(commands.removeAccountLocally(first!.label));
    expect(await loadOriginal(commands, first!.accountIdHex)).toBeNull();
    expect(await loadOriginal(commands, "group:abc")).toBeNull();
  });

  it("is nothing when the core cannot be asked: the picture itself is shown then", async () => {
    const backend = createFakeBackend();
    backend.refuse("keepOriginalPicture");
    backend.refuse("originalPicture");
    expect(await saveOriginal(backend.commands, account, { blob: file(), crop, src: null, pending: false })).toBe(false);
    expect(await loadOriginal(backend.commands, account)).toBeNull();
  });

  it("has nothing to hand over where the web view kept nothing", async () => {
    const backend = createFakeBackend();
    await originalsHandedOver(backend.commands);
    expect(backend.calls("keepOriginalPicture")).toEqual([]);
  });
});

describe("what is asked of the core about a picture", () => {
  it("is asked in the order it was asked for: the address after the file, however long the file takes", async () => {
    const { commands } = createFakeBackend();
    const slow = new Blob([bytes], { type: "image/png" });
    const read = slow.arrayBuffer.bind(slow);
    slow.arrayBuffer = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return read();
    };
    const saved = saveOriginal(commands, account, { blob: slow, crop, src: null, pending: true });
    const stamped = stampOriginalSrc(commands, account, "https://pictures.example/mine.jpg");
    await Promise.all([saved, stamped]);
    expect(await loadOriginal(commands, account)).toMatchObject({ src: "https://pictures.example/mine.jpg", pending: false });
  });
});
