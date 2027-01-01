// SPDX-License-Identifier: AGPL-3.0-only
// The onboarding on the fake back end, with no accounts yet. The address says what the back end does:
//   ?hold=accountSetupReadiness        the command never answers
//   ?fail=createIdentity               the next call fails; ?fail=removeAccountLocally:9 the next nine
//   ?terms                             there are terms to agree to
//   ?adding                            another profile is added
// The sign-up's journal is in the web view's storage, so a reload keeps it as a restart keeps the core's file.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import type { CommandName, FallibleCommandName } from "../../../src/backend/backend";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend } from "../../../src/backend/fake";
import { storedJournal } from "../../../src/backend/fake/signUp";
import { SignUpProvider } from "../../../src/features/onboarding/context";
import { Onboarding } from "../../../src/features/onboarding/Onboarding";
import { backendAccounts } from "../../../src/features/onboarding/setup/fakeSource";
import { createSignUp } from "../../../src/features/onboarding/signUp";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { BackButton } from "../../../src/ui";

const params = new URLSearchParams(window.location.search);
const backend = createFakeBackend({}, { seedChats: () => [], signUpJournal: storedJournal(localStorage) });
backend.setAccounts([]);
for (const name of params.getAll("hold")) backend.hold(name as CommandName);
for (const item of params.getAll("fail")) {
  const [name, times = "1"] = item.split(":");
  backend.fail(name as FallibleCommandName, { code: "Publish", details: "the relays refused it" }, Number(times));
}
const signUp = createSignUp({ backend });
const terms = params.has("terms")
  ? { termsOfService: "https://example.com/terms", acceptableUse: "https://example.com/acceptable-use" }
  : null;
const addingProfile = params.has("adding") ? { onClose: () => {}, onDone: () => {} } : undefined;

const screens: Screens = {
  ...appScreens,
  Onboarding: () => (
    <Onboarding terms={terms} addingProfile={addingProfile} SignIn={({ onClose }) => <BackButton onClick={onClose} />} />
  ),
};

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <SignUpProvider signUp={signUp}>
      <App screens={screens} accounts={signUp.accounts(backendAccounts(backend))} />
    </SignUpProvider>
  </BackendProvider>,
);
