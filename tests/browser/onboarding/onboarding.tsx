// SPDX-License-Identifier: AGPL-3.0-only
// The onboarding on the fake service, since the app has no accounts of its own yet. The address says what the service does:
//   ?hold=readiness      the call never answers
//   ?fail=createIdentity the next call fails; ?fail=removeAccount:9 the next nine
//   ?terms               there are terms to agree to
//   ?adding              another profile is added
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend } from "../../../src/backend/fake";
import { SignUpProvider } from "../../../src/features/onboarding/context";
import { createFakeIdentityService, type ServiceCall } from "../../../src/features/onboarding/fakeService";
import { Onboarding } from "../../../src/features/onboarding/Onboarding";
import { createSignUp } from "../../../src/features/onboarding/signUp";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { BackButton } from "../../../src/ui";

const params = new URLSearchParams(window.location.search);
const service = createFakeIdentityService();
for (const name of params.getAll("hold")) service.hold(name as ServiceCall);
for (const item of params.getAll("fail")) {
  const [name, times = "1"] = item.split(":");
  service.fail(name as ServiceCall, { times: Number(times) });
}
const signUp = createSignUp({ service });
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
  <BackendProvider backend={createFakeBackend()}>
    <SignUpProvider signUp={signUp}>
      <App screens={screens} accounts={signUp.accounts(service.source)} />
    </SignUpProvider>
  </BackendProvider>,
);
