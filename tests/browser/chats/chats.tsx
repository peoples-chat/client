// SPDX-License-Identifier: AGPL-3.0-only
// The chat list on its own account, for the browser tests:
//   ?chats=none        a new account; ?chats=archived one with everything archived; ?chats=500 that many groups;
//   ?chats=usual       the fake's own chats, which can be left and deleted
//   ?first             the first steps that other tasks build lead nowhere yet
//   ?pictures          chats and the own profile have pictures, and another profile has unread messages
// and what fakeBackendFromUrl takes.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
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
  return params.has("pictures") ? withPictures(designChats()) : designChats();
}

const backend = fakeBackendFromUrl(window.location.search, createFakeBackend({}, { seedChats }));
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
const self = {
  accountRef: person.accountIdHex,
  accountIdHex: person.accountIdHex,
  displayName: "Emil Dahl",
  pictureUrl: params.has("pictures") ? "https://pictures.example/profile-0.jpg" : null,
  signedOut: false,
};

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={{ load: async () => [self] }} />
  </BackendProvider>,
);
