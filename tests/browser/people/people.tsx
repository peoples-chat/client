// SPDX-License-Identifier: AGPL-3.0-only
// New chat on its own account, for the browser tests:
//   ?people=none       nobody is known; ?people=200 that many are
//   ?search=…          every search answers: incomplete, failed or running
//   ?chats=two         two chats with everybody
//   ?actions           the rows above the people, which other tasks build, are there and lead nowhere
//   ?twins             two of the people go by one name
// and what fakeBackendFromUrl takes.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import type { Commands, KnownPerson } from "../../../src/backend/backend";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, type FakeBackend, fakePeople, ok } from "../../../src/backend/fake";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { NewChatButton } from "../../../src/features/people/NewChat";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

const params = new URLSearchParams(window.location.search);
const known = params.get("people");
const search = params.get("search");

const manyPeople = (count: number) =>
  Array.from({ length: count }, (_, index): KnownPerson => {
    const name = `Person ${String(index + 1).padStart(3, "0")}`;
    const accountIdHex = (index + 1).toString(16).padStart(64, "0");
    const npub = `npub1${accountIdHex.slice(6)}`;
    const profile = { name, displayName: name, about: null, picture: null, banner: null, nip05: null, lud16: null };
    return {
      accountIdHex,
      npub,
      lastActivityAt: 0,
      directChatGroupIdHex: null,
      sharedChatCount: 1,
      displayName: name,
      profile,
      pictureUrl: null,
    };
  });

const overrides: Partial<Commands> = {};
if (known !== null) {
  const people = known === "none" ? [] : manyPeople(Number(known));
  overrides.contacts = async () => ok(people.map((person) => ({ person, followed: false })));
}
if (search !== null) {
  overrides.openUserSearch = async (scopeId, _query, channel) =>
    backend.openSubscription(scopeId, channel, {
      results: [],
      isSearching: search === "running",
      isIncomplete: search === "incomplete",
      didFail: search === "failed",
    }) as never;
}
if (params.get("chats") === "two") {
  const choice = { avatarUrl: null, imageHashHex: null, pendingConfirmation: false };
  const conversations = [
    { ...choice, groupIdHex: "0".repeat(31) + "2", name: null, isArchived: false, lastActivityAt: 1_795_000_000 },
    { ...choice, groupIdHex: "0".repeat(31) + "7", name: "Boat repairs", isArchived: true, lastActivityAt: 1_790_000_000 },
  ];
  overrides.groupsWithPerson = async () => ok({ shared: [], addable: [], directChatGroupIdHex: null, conversations });
}

const backend: FakeBackend = fakeBackendFromUrl(window.location.search, createFakeBackend(overrides));
if (params.has("twins")) {
  // Two people of one name (5.2.6): one with an address, one without.
  const [, bo, cleo] = fakePeople;
  const twin = (person: KnownPerson): KnownPerson => {
    if (person.accountIdHex === bo?.accountIdHex) return { ...person, displayName: "Lars Bak" };
    if (person.accountIdHex !== cleo?.accountIdHex) return person;
    const profile = person.profile && { ...person.profile, nip05: null };
    return { ...person, displayName: "Lars Bak", sharedChatCount: 2, profile };
  };
  const { contacts, knownPeople } = backend.commands;
  backend.commands.contacts = async (scopeId) => {
    const answer = await contacts(scopeId);
    return answer.status === "ok" ? ok(answer.data.map(({ person, followed }) => ({ person: twin(person), followed }))) : answer;
  };
  backend.commands.knownPeople = async (scopeId) => {
    const answer = await knownPeople(scopeId);
    return answer.status === "ok" ? ok(answer.data.map(twin)) : answer;
  };
}
// Pictures of people are not what is tested: initials, as the design draws them.
backend.avatarUrl = () => "";
// Tests say who can be reached.
Object.assign(window, { fake: backend });

const nowhere = () => {};
const actions = params.has("actions")
  ? { newGroup: nowhere, addHere: nowhere, scan: nowhere, shareLink: nowhere }
  : undefined;
const screens: Screens = {
  sections: {
    ...appScreens.sections,
    chats: { ...appScreens.sections.chats, ListActions: () => <NewChatButton actions={actions} /> },
  },
};

const [person] = fakePeople;
if (!person) throw new Error("The fake has no people");
const self = { accountRef: person.accountIdHex, accountIdHex: person.accountIdHex, displayName: "Emil Dahl", signedOut: false };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={{ load: async () => [self] }} />
  </BackendProvider>,
);
