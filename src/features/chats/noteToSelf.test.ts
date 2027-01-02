// SPDX-License-Identifier: AGPL-3.0-only
// The note to self (#395): known by its name and its one member, over the fake back end.
import { describe, expect, it } from "vitest";
import { unwrap } from "../../backend/call";
import { createFakeBackend, fakePeople } from "../../backend/fake";
import { makeNoteToSelf } from "../../backend/fake/noteToSelf";
import { isNoteToSelf, noteToSelfName } from "./noteToSelf";

const [ava, bo] = fakePeople;
if (!ava || !bo) throw new Error("the fake knows too few people");

/** A new profile: no chats yet. */
async function fresh() {
  const backend = createFakeBackend({}, { seedChats: () => [] });
  const { commands } = backend;
  const { scopeId } = await unwrap(commands.activateAccountScope(ava?.accountIdHex ?? ""));
  return { commands, scopeId };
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

  it("is what a row says, in a window and alone, as the core's `notes.rs` marks it", async () => {
    const { commands, scopeId } = await fresh();
    const alone = await makeNoteToSelf(commands, scopeId);
    const made = async (name: string, members: string[]) =>
      (await unwrap(commands.createGroup(scopeId, name, members, {}))).created?.groupIdHex ?? "";
    const withBo = await made(noteToSelfName, [bo.accountIdHex]);
    const named = await made("Notes", []);
    const row = async (id: string) => (await unwrap(commands.presentedChatListRow(scopeId, id)))?.noteToSelf;
    expect([await row(alone), await row(withBo), await row(named)]).toEqual([true, false, false]);
  });
});
