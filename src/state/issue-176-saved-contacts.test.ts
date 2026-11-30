// #176: contacts without a chat. The interface follows the core's saved contacts, and removing
// one leaves the chat; the demo core behaves as the real one does.
import { describe, expect, it } from "vitest";
import { createMockCore } from "../core/mockCore";
import type { Chat, Contact } from "../core/types";
import { applyEvent, createStore, fromSnapshot } from "./store";

const bea: Contact = { publicKey: "b".repeat(64), npub: "npub1bea", name: "Bea Holm" };
const emil: Contact = { publicKey: "e".repeat(64), npub: "npub1emil", name: "Emil Dahl" };
const chatWithBea: Chat = { id: "chat-1", contact: bea, messages: [], reach: "internet" };

const ready = (contacts: Contact[], chats: Chat[] = []) =>
  fromSnapshot({ account: null, chats, invitations: [], relays: [], invites: [], contacts, radio: { forced: false } });

describe("issue #176: saved contacts", () => {
  it("adds a saved contact, replaces one saved again, and applies each event once", () => {
    const state = ready([bea]);
    const saved = applyEvent(state, { type: "contactSaved", contact: emil });
    expect(saved.contacts).toEqual([bea, emil]);
    expect(applyEvent(saved, { type: "contactSaved", contact: emil })).toBe(saved);
    const renamed = applyEvent(saved, { type: "contactSaved", contact: { ...emil, name: "Emil D." } });
    expect(renamed.contacts.map((c) => c.name)).toEqual(["Bea Holm", "Emil D."]);
  });

  it("removes a saved contact and keeps their chat", () => {
    const state = ready([bea, emil], [chatWithBea]);
    const removed = applyEvent(state, { type: "contactRemoved", publicKey: bea.publicKey });
    expect(removed.contacts).toEqual([emil]);
    expect(removed.chats).toEqual([chatWithBea]);
    expect(applyEvent(removed, { type: "contactRemoved", publicKey: bea.publicKey })).toBe(removed);
  });

  it("gives a saved contact their new profile, as their chat", () => {
    const state = ready([bea], [chatWithBea]);
    const next = applyEvent(state, { type: "contactChanged", contact: { ...bea, name: "Bea H.", meshes: ["meshCore"] } });
    expect(next.contacts[0]).toEqual({ ...bea, name: "Bea H.", meshes: ["meshCore"] });
    expect(next.chats[0].contact.name).toBe("Bea H.");
  });

  it("forgets the saved contacts with the account", () => {
    expect(applyEvent(ready([bea]), { type: "accountDeleted" }).contacts).toEqual([]);
  });

  it("saves, messages and removes a contact in the demo core", async () => {
    const core = createMockCore({ storage: null, delays: { sent: 1, reply: 1 } });
    const store = createStore(core);
    await store.start();
    await core.createAccount("Ada Lund");
    const chatsBefore = store.getState().chats.length;

    const contact = await core.saveContact("https://peoples.chat/i#nprofile1bea");
    expect(store.getState().contacts).toEqual([contact]);
    expect(store.getState().chats).toHaveLength(chatsBefore);

    const chat = await core.messageContact(contact.publicKey);
    expect(chat.contact).toEqual(contact);
    expect((await core.messageContact(contact.publicKey)).id).toBe(chat.id);
    expect(store.getState().chats).toHaveLength(chatsBefore + 1);

    await core.removeContact(contact.publicKey);
    expect(store.getState().contacts).toEqual([]);
    expect(store.getState().chats.map((c) => c.id)).toContain(chat.id);
    await expect(core.messageContact("f".repeat(64))).rejects.toThrow("This person is not in your contacts.");
    expect((await core.load()).contacts).toEqual([]);
  });
});
