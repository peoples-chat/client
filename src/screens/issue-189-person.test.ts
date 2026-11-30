// #189: a link or scanned code opens the person's profile, with Add to contacts and Message. The
// same in the real app: e2e/issue-189-person.spec.ts.
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createMockCore } from "../core/mockCore";
import { createTauriCore, type Ipc } from "../core/tauriCore";
import { OWN_LINK, type Chat, type Contact, type Invitation } from "../core/types";
import { screenForLink, screenKey, type Screen } from "../navigation/screens";
import { createStore } from "../state/store";
import { contactRows } from "./NewChat";
import { messageNote, messagePerson, Person, personFrom, PersonUnusable, PersonView, type KnownPerson } from "./Person";

const state = vi.hoisted(() => ({ chats: [] as Chat[], invitations: [] as Invitation[], contacts: [] as Contact[] }));
vi.mock("../navigation/Navigator", () => ({ useNavigation: () => ({ back() {}, replace() {}, reset() {} }) }));
vi.mock("../state", () => ({ useAppState: () => state }));

const NPUB = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
const LINK = `https://on.peoples.chat/${NPUB}`;
const TOKEN = "3f9a0c2e7b5d1a8c4e6f";

const PHOTO = "data:image/jpeg;base64,/9j/4AAQ";
const emil: Contact = { publicKey: "e".repeat(64), npub: "npub1emil", name: "Emil Dahl", photo: PHOTO };
const chatWithEmil: Chat = { id: "chat-1", contact: emil, messages: [], reach: "internet" };
const requestFromEmil: Invitation = { id: "request-1", from: emil, receivedAt: 1, messages: [] };
const nobody = { chats: [], invitations: [], contacts: [] };

type Props = { children?: ReactNode; "data-testid"?: string; onClick?: () => void; disabled?: boolean };

/** The element with the test id `id` in what a component without hooks returned. */
function find(node: ReactNode, id: string): ReactElement<Props> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, id);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Props>(node)) return null;
  return node.props["data-testid"] === id ? node : find(node.props.children, id);
}

function view(person: KnownPerson, busy: "adding" | "messaging" | null = null) {
  const onAdd = vi.fn();
  const onMessage = vi.fn();
  return { tree: PersonView({ person, busy, error: null, onAdd, onMessage }), onAdd, onMessage };
}

const stranger: KnownPerson = { contact: emil, saved: false, open: null };

describe("issue 189: what a link or code opens", () => {
  it("is the person's profile, or the invited person's start without an account", () => {
    expect(screenForLink(LINK, true)).toEqual({ name: "person", link: LINK });
    expect(screenForLink(LINK, false)).toEqual({ name: "invitedStart", link: LINK });
  });

  it("starts over for another person's link", () => {
    const other: Screen = { name: "person", link: `${LINK}x` };
    expect(screenKey(other)).not.toBe(screenKey({ name: "person", link: LINK }));
  });

  it("shows the photo, name and key, with Add to contacts and Message", () => {
    const html = renderToStaticMarkup(createElement(Person, { link: LINK, contact: emil }));
    expect(html).toContain(PHOTO);
    expect(html).toMatch(/data-testid="person-name"[^>]*>Emil Dahl</);
    expect(html).toMatch(new RegExp(`data-testid="person-key"[^>]*>${emil.npub}<`));
    expect(html).toContain('data-testid="person-add"');
    expect(html).toContain('data-testid="person-message"');
  });

  it("waits for the lookup without offering anything", () => {
    const html = renderToStaticMarkup(createElement(Person, { link: LINK }));
    expect(html).toContain('data-testid="person-loading"');
    expect(html).not.toContain('data-testid="person-add"');
    expect(html).not.toContain('data-testid="person-message"');
  });
});

describe("issue 189: Add to contacts and Message", () => {
  it("are what their buttons do, and are off while one runs", () => {
    const { tree, onAdd, onMessage } = view(stranger);
    find(tree, "person-add")?.props.onClick?.();
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onMessage).not.toHaveBeenCalled();
    find(tree, "person-message")?.props.onClick?.();
    expect(onMessage).toHaveBeenCalledTimes(1);

    const busy = view(stranger, "adding").tree;
    expect(find(busy, "person-add")?.props.disabled).toBe(true);
    expect(find(busy, "person-message")?.props.disabled).toBe(true);
  });

  it("saves the person without a chat, and Message then starts it once", async () => {
    const core = createMockCore({ storage: null, delays: { sent: 1, reply: 1 } });
    const store = createStore(core);
    await store.start();
    await core.createAccount("Ada Lund");
    const chats = store.getState().chats.length;
    const found = await core.previewInvite(LINK);

    await core.saveContact(LINK);
    expect(store.getState().contacts).toEqual([found]);
    expect(store.getState().chats).toHaveLength(chats);
    expect(personFrom(store.getState(), found)).toEqual({ contact: found, saved: true, open: null });

    const reset = vi.fn();
    await messagePerson(core, { reset }, LINK);
    expect(store.getState().chats).toHaveLength(chats + 1);
    const started = store.getState().chats[chats];
    expect(started.contact).toEqual(found);
    expect(reset).toHaveBeenLastCalledWith([{ name: "chats" }, { name: "chat", chatId: started.id }]);

    await messagePerson(core, { reset }, LINK);
    expect(store.getState().chats).toHaveLength(chats + 1);
    expect(reset).toHaveBeenLastCalledWith([{ name: "chats" }, { name: "chat", chatId: started.id }]);
  });

  it("opens the chat there is, also when it was started from New chat", async () => {
    const core = createMockCore({ storage: null, delays: { sent: 1, reply: 1 } });
    await core.createAccount("Ada Lund");
    const saved = await core.saveContact(LINK);
    const chat = await core.messageContact(saved.publicKey);
    const reset = vi.fn();
    await messagePerson(core, { reset }, LINK);
    expect(reset).toHaveBeenCalledWith([{ name: "chats" }, { name: "chat", chatId: chat.id }]);
  });

  it("stays on the profile when the chat can't start", async () => {
    const reset = vi.fn();
    const addContact = async () => Promise.reject(new Error("Could not find this person's account."));
    await expect(messagePerson({ addContact }, { reset }, LINK)).rejects.toThrow("Could not find");
    expect(reset).not.toHaveBeenCalled();
  });

  it("lists a saved contact without a chat under New chat's contacts", () => {
    const bea: Contact = { publicKey: "b".repeat(64), npub: "npub1bea", name: "Bea Holm" };
    expect(contactRows([chatWithEmil], [emil, bea])).toEqual([
      { contact: bea },
      { contact: emil, chatId: "chat-1" },
    ]);
    const ended: Chat = { ...chatWithEmil, state: "contactLeft" };
    expect(contactRows([ended], [emil])).toEqual([{ contact: emil, chatId: "chat-1" }, { contact: emil }]);
  });
});

describe("issue 189: a personal invitation's token", () => {
  it.each([`${LINK}#${TOKEN}`, `https://peoples.chat/i#${NPUB}/${TOKEN}`])("reaches the core with Message: %s", async (link) => {
    const calls: unknown[] = [];
    const ipc: Ipc = {
      async invoke<T>(command: string, args?: unknown) {
        calls.push([command, args]);
        return { id: "chat-1" } as T;
      },
      async listen() {
        return () => {};
      },
    };
    const screen = screenForLink(link, true);
    if (screen.name !== "person") throw new Error("not the profile");
    const core = createTauriCore(ipc);
    // Also after the person was saved, which keeps no token.
    await core.saveContact(screen.link);
    await messagePerson(core, { reset() {} }, screen.link);
    expect(calls).toEqual([
      ["save_contact", { inviteLink: link }],
      ["add_contact", { inviteLink: link }],
    ]);
  });
});

describe("issue 189: someone the user knows, and the user", () => {
  it("says that a contact is one, and offers only Message", () => {
    const person = personFrom({ ...nobody, contacts: [emil] }, { ...emil, photo: undefined });
    expect(person).toEqual({ contact: emil, saved: true, open: null });
    const { tree } = view(person);
    expect(find(tree, "person-saved")).not.toBeNull();
    expect(find(tree, "person-add")).toBeNull();
    expect(find(tree, "person-message")).not.toBeNull();
  });

  it("uses the name the device knows when the relays gave none", () => {
    const pseudonym = { publicKey: emil.publicKey, npub: emil.npub, name: "Brave Otter" };
    expect(personFrom({ ...nobody, chats: [chatWithEmil] }, pseudonym).contact).toEqual(emil);
    expect(personFrom({ ...nobody, invitations: [requestFromEmil] }, pseudonym).contact).toEqual(emil);
    expect(personFrom(nobody, pseudonym).contact).toEqual(pseudonym);
  });

  it("says what Message does: start, open, or accept their request", () => {
    expect(messageNote(stranger)).toBe(
      "Message sends Emil an invitation. Adding them to your contacts tells them nothing.",
    );
    expect(messageNote({ ...stranger, saved: true })).toBe("Message sends Emil an invitation.");
    expect(messageNote(personFrom({ ...nobody, chats: [chatWithEmil] }, emil))).toBe("You have a chat with Emil.");
    expect(messageNote(personFrom({ ...nobody, invitations: [requestFromEmil] }, emil))).toBe(
      "Emil sent you a message request. Message accepts it.",
    );
    // An ended chat doesn't count: Message starts a new one.
    const ended: Chat = { ...chatWithEmil, state: "contactLeft" };
    expect(personFrom({ ...nobody, chats: [ended] }, emil).open).toBeNull();
  });

  it("knows the user's own link, and leads to the user's profile", async () => {
    const core = createMockCore({ storage: null });
    const account = await core.createAccount("Ada Lund");
    for (const own of [account.inviteLink, account.shareLink, `${account.shareLink}#${TOKEN}`]) {
      await expect(core.previewInvite(own), own).rejects.toThrow(OWN_LINK);
    }
    const onOwnProfile = vi.fn();
    const tree = PersonUnusable({ reason: OWN_LINK, onOwnProfile, onTryAgain() {} });
    expect(find(tree, "person-own")).not.toBeNull();
    find(tree, "person-own-profile")?.props.onClick?.();
    expect(onOwnProfile).toHaveBeenCalled();
  });

  it("says why another link can't be used, with another try", () => {
    const onTryAgain = vi.fn();
    const tree = PersonUnusable({ reason: "That is not an invite link.", onOwnProfile() {}, onTryAgain });
    expect(find(tree, "person-unusable")).not.toBeNull();
    expect(find(tree, "person-own-profile")).toBeNull();
    find(tree, "person-try-again")?.props.onClick?.();
    expect(onTryAgain).toHaveBeenCalled();
  });
});
