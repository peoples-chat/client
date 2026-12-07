// SPDX-License-Identifier: AGPL-3.0-only
// The app with one account, for the browser tests of profiles. Besides what fakeBackendFromUrl takes:
//   ?person=1        that person's profile is open (a number in fakePeople); ?person=<text> what that text names
//   ?long            long names, texts and addresses
//   ?empty           nobody has published a profile, and there are no groups
//   ?pictures        pictures, as plain colours; without it there are initials, as the design draws them
//   ?unverified      no address is verified
//   ?dialog          the app on a Mac: its photo menu offers the Photos picker (#1095)
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, fakeAccount, fakeFileDialog, fakePeople, ok } from "../../../src/backend/fake";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import type { Commands, DesktopSystem } from "../../../src/backend/backend";
import { SignUpProvider } from "../../../src/features/onboarding/context";
import { createFakeIdentityService } from "../../../src/features/onboarding/fakeService";
import { createSignUp } from "../../../src/features/onboarding/signUp";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { useEffect } from "react";

const params = new URLSearchParams(window.location.search);
const [self] = fakePeople;
if (!self) throw new Error("The fake has no people");

const real = createFakeBackend();
const overrides: Partial<Commands> = {};
const person: Commands["personProfile"] = async (memberRef) => {
  const answer = await real.commands.personProfile(memberRef);
  if (answer.status !== "ok") return answer;
  const { data } = answer;
  if (params.has("empty") || !data.profile) return ok({ ...data, displayName: null, profile: null, pictureUrl: null });
  const isSelf = data.accountIdHex === self.accountIdHex;
  const long = params.has("long");
  const name = long
    ? "Professor Wilhelmina Featherstonehaugh-Cholmondeley of the Northern Archipelago"
    : isSelf ? "Emil Dahl" : "Astrid Holm";
  const first = isSelf ? "emil" : "astrid";
  const profile = {
    ...data.profile,
    name,
    displayName: name,
    about: long
      ? "Sailor, baker and amateur astronomer.\n\nhttps://example.com/a/very/long/address/that/does/not/break/anywhere/at/all/because/it/is/one/word\nUsually reachable by radio."
      : "Aarhus. Usually reachable by radio.",
    nip05: long ? `${first}.of.the.northern.archipelago@a-rather-long-subdomain.example.com` : `${first}@example.com`,
  };
  return ok({ ...data, displayName: name, profile });
};
overrides.personProfile = person;
overrides.refreshProfile = person;
overrides.verifyNip05 = async () => ok(params.has("unverified") ? "lookupFailed" : "verified");
if (params.has("empty")) {
  overrides.groupsWithPerson = async () => ok({ shared: [], addable: [], conversations: [], directChatGroupIdHex: null });
}

// The photo last uploaded is shown as itself, so a changed photo can be seen.
let uploaded: string | null = null;
overrides.uploadProfileImage = async (accountRef, data, mediaType) => {
  const answer = await real.commands.uploadProfileImage(accountRef, data, mediaType);
  if (answer.status === "ok") uploaded = `data:${mediaType};base64,${data}`;
  return answer;
};

// `?dialog`: the app on a computer, a Mac unless `computer` says, with its open panel and on a Mac its Photos picker
// (#1095), as fakeBackendFromUrl makes it.
const computer = (params.get("computer") || "macos") as DesktopSystem;
const onComputer = params.has("dialog") ? { fileDialog: fakeFileDialog(), computer } : {};
const backend = fakeBackendFromUrl(window.location.search, createFakeBackend(overrides, onComputer));
const avatarUrl = backend.avatarUrl;
backend.avatarUrl = (path) =>
  uploaded !== null && path.endsWith("/uploaded.jpg") ? uploaded : params.has("pictures") ? avatarUrl(path) : "";
backend.setAccounts([fakeAccount(self.accountIdHex, self.npub, params.has("empty") ? null : "Emil Dahl")]);

const who = params.get("person");
function Opened() {
  const { navigation } = useApp();
  useEffect(() => {
    if (who !== null) navigation.presentProfile(fakePeople[Number(who)]?.npub ?? who);
  }, [navigation]);
  return null;
}
const { List } = appScreens.sections.chats;
const screens: Screens = {
  ...appScreens,
  sections: {
    ...appScreens.sections,
    chats: {
      ...appScreens.sections.chats,
      List: (props) => (
        <>
          <Opened />
          <List {...props} />
        </>
      ),
    },
  },
};

const signUp = createSignUp({ service: createFakeIdentityService() });
createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <SignUpProvider signUp={signUp}>
      <App screens={screens} accounts={backendAccounts(backend)} />
    </SignUpProvider>
  </BackendProvider>,
);
