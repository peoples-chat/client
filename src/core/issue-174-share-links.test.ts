// #174: the link to share is https://on.peoples.chat/npub1…, and every link form, the new ones
// and the older ones, reaches the core as it was given. The real core's parser is tested in
// `core/src/invite.rs`.
import { describe, expect, it } from "vitest";
import { createMockCore } from "./mockCore";
import { createTauriCore, type Ipc } from "./tauriCore";

const NPUB = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
const NPROFILE =
  "nprofile1qqsrhuxx8l9ex335q7he0f09aej04zpazpl0ne2cgukyawd24mayt8gpp4mhxue69uhhytnc9e3k7mgpz4mhxue69uhkg6nzv9ejuumpv34kytnrdaksjlyr9p";
const TOKEN = "3f9a0c2e7b5d1a8c4e6f";

/** Every form a link can take: the new ones (#174), the older web links (#72, #95) and the rest. */
const FORMS = [
  `https://on.peoples.chat/${NPUB}`,
  `https://on.peoples.chat/${NPROFILE}`,
  `https://on.peoples.chat/${NPUB}#${TOKEN}`,
  `https://on.peoples.chat/${NPROFILE}#${TOKEN}`,
  `https://peoples.chat/i#${NPROFILE}`,
  `https://peoples.chat/i#${NPROFILE}/${TOKEN}`,
  `http://peoples.chat/i/#${NPROFILE}`,
  `nostr:${NPROFILE}`,
  `nostr:${NPUB}`,
  `marmot://profile/${NPUB}`,
];

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

describe("issue 174: share links on on.peoples.chat", () => {
  it("gives a new account the npub on on.peoples.chat as its link to share", async () => {
    const core = createMockCore({ storage: null });
    const account = await core.createAccount("Emil Dahl");
    expect(account.shareLink).toBe(`https://on.peoples.chat/${account.npub}`);
    expect(account.shareLink).toMatch(/^https:\/\/on\.peoples\.chat\/npub1[02-9ac-hj-np-z]{58}$/);
    expect((await core.load()).account?.shareLink).toBe(account.shareLink);
  });

  it("gives an account saved with the older link the new one", async () => {
    const storage = memoryStorage();
    const first = createMockCore({ storage });
    const account = await first.createAccount("Emil Dahl");
    const saved = JSON.parse(storage.getItem("peoples-chat.mock-core")!);
    saved.state.account.shareLink = "https://peoples.chat/i#demo-invite-abc123";
    storage.setItem("peoples-chat.mock-core", JSON.stringify(saved));

    const restored = (await createMockCore({ storage }).load()).account;
    expect(restored?.shareLink).toBe(`https://on.peoples.chat/${account.npub}`);
  });

  it("issue 188: makes personal invitations on the share link, with the token after the #", async () => {
    const core = createMockCore({ storage: null });
    const account = await core.createAccount("Emil Dahl");
    const invite = await core.createInvite("Sofie");
    expect(invite.link).toBe(`${account.shareLink}#${invite.id}`);
    expect(invite.link).toMatch(/^https:\/\/on\.peoples\.chat\/npub1[02-9ac-hj-np-z]{58}#[0-9a-f]{20}$/);
  });

  it("previews and starts a chat from every form in the demo", async () => {
    const core = createMockCore({ storage: null });
    await core.createAccount("Sofie");
    for (const form of FORMS) {
      const from = await core.previewInvite(form);
      expect(from.name, form).toBeTruthy();
      expect((await core.addContact(form)).contact, form).toEqual(from);
    }
  });

  it("hands every form to the real core as it is", async () => {
    const calls: string[] = [];
    const ipc: Ipc = {
      async invoke<T>(command: string, args?: Record<string, unknown>) {
        calls.push(`${command} ${JSON.stringify(args)}`);
        return {} as T;
      },
      async listen() {
        return () => {};
      },
    };
    const core = createTauriCore(ipc);
    for (const form of FORMS) {
      await core.previewInvite(form);
      await core.addContact(form);
    }
    expect(calls).toEqual(
      FORMS.flatMap((form) => [
        `preview_invite ${JSON.stringify({ inviteLink: form })}`,
        `add_contact ${JSON.stringify({ inviteLink: form })}`,
      ]),
    );
  });
});
