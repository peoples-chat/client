// SPDX-License-Identifier: AGPL-3.0-only
// The note to self (#395): made once, pinned, and known by its name and its one member, over the fake back end.
import { describe, expect, it } from "vitest";
import { unwrap } from "../../backend/call";
import { createFakeBackend, fakePeople } from "../../backend/fake";
import { findNoteToSelf, isNoteToSelf, makeNoteToSelf, noteStoreOf, noteToSelfName } from "./noteToSelf";

const [ava, bo] = fakePeople;
if (!ava || !bo) throw new Error("the fake knows too few people");

/** A new profile: no chats yet. */
async function fresh() {
  const backend = createFakeBackend({}, { seedChats: () => [] });
  const { commands } = backend;
  const { scopeId } = await unwrap(commands.activateAccountScope(ava?.accountIdHex ?? ""));
  const ids = () => unwrap(commands.chatListIds(scopeId, { view: "chats", filter: [] }));
  return { backend, commands, scopeId, ids };
}

describe("recognising it", () => {
  it("is by the stored name exactly and the account alone", () => {
    const own = ava.accountIdHex;
    expect(isNoteToSelf("Note to self", [own], own)).toBe(true);
    expect(isNoteToSelf("Note to self", [own.toUpperCase()], own)).toBe(true);
    expect(isNoteToSelf("Note to self", [own, bo.accountIdHex], own)).toBe(false);
    expect(isNoteToSelf("Note to self", [bo.accountIdHex], own)).toBe(false);
    expect(isNoteToSelf("Note to self", [], own)).toBe(false);
    expect(isNoteToSelf("note to self", [own], own)).toBe(false);
    expect(isNoteToSelf("Note to self ", [own], own)).toBe(false);
    expect(isNoteToSelf("Notes", [own], own)).toBe(false);
  });

  it("reads the members of the rows that have the name, and of no other", async () => {
    const { backend, commands, scopeId } = await fresh();
    const alone = await unwrap(commands.createGroup(scopeId, noteToSelfName, [], {}));
    const withBo = await unwrap(commands.createGroup(scopeId, noteToSelfName, [bo.accountIdHex], {}));
    const store = noteStoreOf(backend, scopeId, ava.accountIdHex);
    const id = (created: typeof alone) => created.created?.groupIdHex ?? "";
    store.check([id(alone), id(withBo)]);
    await new Promise<void>((done) => {
      const stop = store.subscribe(() => {
        stop();
        done();
      });
    });
    expect(store.is(id(alone))).toBe(true);
    expect(store.is(id(withBo))).toBe(false);
  });
});

describe("making it", () => {
  it("makes a pinned group of the account alone, named Note to self", async () => {
    const { commands, scopeId, ids } = await fresh();
    const groupIdHex = await makeNoteToSelf(commands, scopeId, ava.accountIdHex);
    expect(await ids()).toEqual([groupIdHex]);
    const chat = await unwrap(commands.presentedChatListRow(scopeId, groupIdHex));
    expect(chat?.row).toMatchObject({ groupName: "Note to self", conversationKind: "group", pinned: true });
    const [members] = await unwrap(commands.groupMemberIdsPage(scopeId, [groupIdHex]));
    expect(members?.memberIdsHex).toEqual([ava.accountIdHex]);
  });

  it("is once: asked again, as a resumed sign-up does, it keeps the one there is", async () => {
    const { commands, scopeId, ids } = await fresh();
    const first = await makeNoteToSelf(commands, scopeId, ava.accountIdHex);
    expect(await makeNoteToSelf(commands, scopeId, ava.accountIdHex)).toBe(first);
    expect(await ids()).toEqual([first]);
  });

  it("pins one that was made before but not pinned", async () => {
    const { commands, scopeId } = await fresh();
    const made = await unwrap(commands.createGroup(scopeId, noteToSelfName, [], {}));
    const id = made.created?.groupIdHex ?? "";
    expect(await makeNoteToSelf(commands, scopeId, ava.accountIdHex)).toBe(id);
    expect((await unwrap(commands.presentedChatListRow(scopeId, id)))?.row.pinned).toBe(true);
  });

  it("does not take a group with somebody else, or of another name, for it", async () => {
    const { commands, scopeId, ids } = await fresh();
    await unwrap(commands.createGroup(scopeId, noteToSelfName, [bo.accountIdHex], {}));
    await unwrap(commands.createGroup(scopeId, "Notes", [], {}));
    expect(await findNoteToSelf(commands, scopeId, ava.accountIdHex)).toBeNull();
    await makeNoteToSelf(commands, scopeId, ava.accountIdHex);
    expect(await ids()).toHaveLength(3);
  });

  it("fails when the group cannot be made", async () => {
    const { backend, commands, scopeId, ids } = await fresh();
    backend.fail("createGroup", { code: "RuntimeBusy" });
    await expect(makeNoteToSelf(commands, scopeId, ava.accountIdHex)).rejects.toBeTruthy();
    expect(await ids()).toEqual([]);
  });
});
