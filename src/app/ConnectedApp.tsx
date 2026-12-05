// SPDX-License-Identifier: AGPL-3.0-only
// The app with everything its screens need from a back end. The one place that connects them.
import { useEffect, useState } from "react";
import { reportConnectivity } from "../backend/attachments";
import type { Backend } from "../backend/backend";
import { BackendProvider } from "../backend/context";
import { CallMediaProvider, callMediaOf } from "../features/calls/media";
import { deviceLinksOf } from "../features/devices/useDeviceLinks";
import { createIdentityService } from "../features/onboarding/backendService";
import { SignInProvider, SignUpProvider } from "../features/onboarding/context";
import { createSignIn } from "../features/onboarding/setup/signIn";
import { createSignUp } from "../features/onboarding/signUp";
import { backendAccounts } from "../features/settings/account/rules";
import { App } from "./App";
import { reportNetworkReturns } from "./connectivity";
import { watchKeyboard } from "./keyboard";
import { reportAppearance } from "./theme/theme";

function connect(backend: Backend) {
  const signUp = createSignUp({ service: createIdentityService(backend) });
  // Devices can be linked: the setup acknowledges the single-device notice itself, and the new device is offered linking.
  const devices = deviceLinksOf(backend);
  const signIn = createSignIn({
    backend,
    linksDevices: true,
    onSetupFinished: (accountIdHex) => devices.noteSetupFinished(accountIdHex),
  });
  // An account is not opened half made: not before its sign-up or its setup is finished.
  return { signUp, signIn, accounts: signUp.accounts(signIn.accounts(backendAccounts(backend))) };
}

export function ConnectedApp({ backend }: { backend: Backend }) {
  const [{ signUp, signIn, accounts }] = useState(() => connect(backend));
  const [media] = useState(() => callMediaOf(backend));
  useEffect(() => reportConnectivity(backend), [backend]);
  useEffect(() => reportNetworkReturns(backend), [backend]);
  // There is nothing to do about a failure: the page has the theme either way.
  useEffect(() => reportAppearance((appearance) => void backend.commands.setAppearance(appearance).catch(() => {})), [backend]);
  useEffect(() => watchKeyboard(), []);
  return (
    <BackendProvider backend={backend}>
      <SignUpProvider signUp={signUp}>
        <SignInProvider signIn={signIn}>
          <CallMediaProvider media={media}>
            <App accounts={accounts} />
          </CallMediaProvider>
        </SignInProvider>
      </SignUpProvider>
    </BackendProvider>
  );
}
