// SPDX-License-Identifier: AGPL-3.0-only
// The chat list on its own account, for the browser tests:
//   ?chats=none        a new account; ?chats=archived one with everything archived; ?chats=500 that many groups;
//   ?chats=usual       the fake's own chats, which can be left and deleted
//   ?first             the first steps that other tasks build lead nowhere yet
//   ?pictures          chats and the own profile have pictures, and another profile has unread messages
//   ?radio             a radio is paired and two contacts have one (#1032); offline, their chats go by radio
//   ?shared            a shared contact and a shared location are last messages (#1060)
// and what fakeBackendFromUrl takes.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { reportNetwork } from "../../../src/app/connectivity";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, fakeAccount, fakePeople } from "../../../src/backend/fake";
import { seedChats as usualChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { ChatList } from "../../../src/features/chats/ChatList";
import { designChats, fakeChat, manyChats, withPictures } from "../../../src/features/chats/fixtures";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

const params = new URLSearchParams(window.location.search);
const asked = params.get("chats");

function seedChats(accountIdHex: string) {
  if (asked === "none") return [];
  // The fake's own chats, whose groups it knows: they can be left and deleted.
  if (asked === "usual") return usualChats(accountIdHex);
  if (asked === "archived") return [fakeChat({ title: "Old flat", message: "Bye", row: { archived: true } }, 1)];
  if (asked !== null) return manyChats(Number(asked));
  const chats = params.has("pictures") ? withPictures(designChats()) : designChats();
  if (params.has("shared")) return shared(chats);
  return params.has("radio") ? onRadio(chats, accountIdHex) : chats;
}

/** ?shared: Familien's last message is a person Mor shared, Jonas's a location (design audit P3, #1060). */
function shared(chats: ReturnType<typeof designChats>) {
  const texts: Record<string, string> = {
    Familien: `nostr:${fakePeople[1]?.npub}`,
    "Jonas Kjær": "https://www.google.com/maps/search/?api=1&query=55.676098%2C12.568337",
  };
  return chats.map((chat) => {
    const plaintext = texts[chat.row.title];
    const last = chat.row.lastMessage;
    return plaintext && last ? { ...chat, row: { ...chat.row, lastMessage: { ...last, plaintext } } } : chat;
  });
}

/** m-chats-radio: the user's last message in Familien waits for a relay. */
function onRadio(chats: ReturnType<typeof designChats>, accountIdHex: string) {
  return chats.map((chat) => {
    const last = chat.row.lastMessage;
    if (chat.row.title !== "Familien" || !last) return chat;
    const lastMessage = { ...last, sender: accountIdHex, plaintext: "We are fine. Candles are lit.", deliveryState: "pending" as const };
    return { ...chat, row: { ...chat.row, lastMessage, unreadCount: 0, hasUnread: false } };
  });
}

const backend = fakeBackendFromUrl(window.location.search, createFakeBackend({}, { seedChats }));
// ?radio: a radio is paired, and Astrid and Jonas have one on the same mesh and preset, heard lately (#1032). Going offline
// (Playwright's setOffline) then takes the chats with them to radio.
if (params.has("radio")) {
  backend.radio.pairNow();
  for (const [number, agoMs] of [
    [1, 5 * 60_000],
    [4, 9 * 60_000],
  ] as const) {
    const peer = number.toString(16).padStart(64, "0");
    backend.radio.setContactRadio(peer, true);
    backend.radio.hear(peer, agoMs);
  }
}
if (params.has("pictures")) {
  // Three profiles on this device: two with a picture, and the second has something unread.
  const names = ["Emil Dahl", "Astrid Holm", "Jonas Kjær"];
  const profiles = fakePeople.slice(0, 3).map(({ accountIdHex, npub }, index) => ({
    ...fakeAccount(accountIdHex, npub, names[index] ?? null),
    pictureUrl: index < 2 ? `https://pictures.example/profile-${index}.jpg` : null,
  }));
  backend.setAccounts(profiles);
  if (profiles[1]) backend.setAccountUnread(profiles[1].accountIdHex, 3);
}
// Tests change chats from outside, as another person's message would.
Object.assign(window, { fake: backend });

const firstSteps = params.has("first") ? { invite: () => {}, linkDevice: () => {} } : undefined;
const screens: Screens = {
  sections: {
    ...appScreens.sections,
    chats: {
      ...appScreens.sections.chats,
      List: ({ collapsed }) => <ChatList collapsed={collapsed} firstSteps={firstSteps} />,
    },
  },
};

const [person] = fakePeople;
if (!person) throw new Error("The fake has no people");
// Whose the account is, for tests that add its messages.
Object.assign(window, { self: person.accountIdHex });
const self = {
  accountRef: person.accountIdHex,
  accountIdHex: person.accountIdHex,
  displayName: "Emil Dahl",
  pictureUrl: params.has("pictures") ? "https://pictures.example/profile-0.jpg" : null,
  signedOut: false,
};

// As the app's own page does (ConnectedApp): the fake hears what the web view says of the network.
reportNetwork(backend);
createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={{ load: async () => [self] }} />
  </BackendProvider>,
);
