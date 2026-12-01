// SPDX-License-Identifier: AGPL-3.0-only
// The sign-up in components.
import { createContext, type ReactNode, useContext, useSyncExternalStore } from "react";
import type { SignUpModel, SignUpState } from "./createIdentity";
import type { SignUp } from "./signUp";

const SignUpContext = createContext<SignUp | null>(null);

export function SignUpProvider({ signUp, children }: { signUp: SignUp; children: ReactNode }) {
  return <SignUpContext value={signUp}>{children}</SignUpContext>;
}

export function useSignUp(): SignUp {
  const signUp = useContext(SignUpContext);
  if (!signUp) throw new Error("useSignUp needs a SignUpProvider above it");
  return signUp;
}

export function useSignUpModel(): { model: SignUpModel; state: SignUpState } {
  const signUp = useSignUp();
  const model = useSyncExternalStore(signUp.subscribe, signUp.model);
  return { model, state: useSyncExternalStore(model.subscribe, model.state) };
}
