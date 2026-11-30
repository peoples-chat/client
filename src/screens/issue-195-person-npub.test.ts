// #195: a person's profile shows their key as the npub their own Profile shows, with Copy. The same
// in the real app: e2e/issue-195-person-npub.spec.ts.
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import fixture from "../../core/tests/fixtures/interface.json";
import { createMockCore } from "../core/mockCore";
import type { Contact, CoreEvent, Snapshot } from "../core/types";
import { applyEvent, fromSnapshot } from "../state/store";
import { copyPublicKey, CopyKey } from "../ui/CopyKey";
import { PersonView } from "./Person";

const NPUB = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
const HEX = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
const LINK = `https://on.peoples.chat/${NPUB}`;
const SHOWN = /^npub1[02-9ac-hj-np-z]{58}$/;

const bea: Contact = { publicKey: HEX, npub: NPUB, name: "Bea Holm" };

function profile(contact: Contact, known: { saved: boolean; open: "chat" | "invitation" | null }) {
  return PersonView({ person: { contact, ...known }, busy: null, error: null, onAdd() {}, onMessage() {} });
}

/** The Copy button in what PersonView returned. */
function copyKeyIn(node: ReactNode): ReactElement<{ npub: string; testId: string }> | null {
  if (Array.isArray(node)) return node.map(copyKeyIn).find(Boolean) ?? null;
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (node.type === CopyKey) return node as ReactElement<{ npub: string; testId: string }>;
  return copyKeyIn(node.props.children);
}

describe("issue 195: the npub on a person's profile", () => {
  it.each([
    ["a stranger's", { saved: false, open: null }],
    ["a saved contact's", { saved: true, open: null }],
    ["that of someone with a chat", { saved: false, open: "chat" as const }],
    ["that of someone who sent a request", { saved: false, open: "invitation" as const }],
  ])("is on %s profile, with Copy, and the hex key isn't", (_, known) => {
    const html = renderToStaticMarkup(createElement("div", null, profile(bea, known)));
    expect(html).toMatch(new RegExp(`data-testid="person-key"[^>]*>${NPUB}<`));
    expect(html).toMatch(/data-testid="person-key-copy"[^>]*>Copy</);
    expect(html).not.toContain(HEX);
  });

  it("is what Copy hands to the clipboard", async () => {
    const button = copyKeyIn(profile(bea, { saved: false, open: null }));
    expect(button?.props.npub).toBe(NPUB);
    const written: string[] = [];
    await copyPublicKey(button!.props.npub, { writeText: async (text) => void written.push(text) });
    expect(written).toEqual([NPUB]);
  });
});

describe("issue 195: the npub in the interface", () => {
  it("is with every contact of the JSON shared with the core", () => {
    const snapshot = fixture.snapshot as unknown as Snapshot;
    const contacts = [
      ...snapshot.contacts,
      ...snapshot.chats.map((c) => c.contact),
      ...snapshot.invitations.map((i) => i.from),
    ];
    let state = fromSnapshot(snapshot);
    for (const event of fixture.events as unknown as CoreEvent[]) {
      if (event.type === "accountDeleted") break;
      state = applyEvent(state, event);
    }
    contacts.push(...state.contacts, ...state.chats.map((c) => c.contact), ...state.invitations.map((i) => i.from));
    expect(contacts.length).toBeGreaterThan(5);
    for (const contact of contacts) expect(contact.npub, contact.name).toMatch(SHOWN);
  });

  it("is with every contact of the demo core, also ones saved before", async () => {
    const items = new Map<string, string>();
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    };
    const core = createMockCore({ storage });
    await core.createAccount("Ada Lund");
    const found = await core.previewInvite(LINK);
    expect(found.npub).toMatch(SHOWN);
    expect((await core.saveContact(LINK)).npub).toBe(found.npub);
    expect((await core.addContact(LINK)).contact.npub).toBe(found.npub);
    expect((await core.addContact("https://peoples.chat/i#nprofile1other")).contact.npub).toMatch(SHOWN);

    const everyone = ({ contacts, chats, invitations }: Snapshot) => [
      ...contacts,
      ...chats.map((c) => c.contact),
      ...invitations.map((i) => i.from),
    ];
    for (const contact of everyone(await core.load())) expect(contact.npub, contact.name).toMatch(SHOWN);

    // As the demo saved it before contacts had an npub.
    for (const [key, value] of items) {
      items.set(key, value.replace(/"npub":"npub1[a-z0-9]+",/g, ""));
      expect(items.get(key)).not.toContain('"npub"');
    }
    const restored = everyone(await createMockCore({ storage }).load());
    for (const contact of restored) expect(contact.npub, contact.name).toMatch(SHOWN);
    const founds = restored.filter((contact) => contact.publicKey === found.publicKey);
    expect(founds).toHaveLength(2);
    expect(founds[0].npub).toBe(founds[1].npub);
  });

  it("is taken from the core's contactChanged", () => {
    const state = fromSnapshot({
      account: null,
      chats: [],
      invitations: [],
      relays: [],
      invites: [],
      contacts: [{ ...bea, npub: "npub1other" }],
      radio: { forced: false },
    });
    const next = applyEvent(state, { type: "contactChanged", contact: bea });
    expect(next.contacts).toEqual([bea]);
  });
});
