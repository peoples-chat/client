// SPDX-License-Identifier: AGPL-3.0-only
// The sign-up and the sign-in in components.
import { createContext, type ReactNode, useContext, useSyncExternalStore } from "react";
import type { SignUpModel, SignUpState } from "./createIdentity";
import type { AccountSetup } from "./setup/accountSetup";
import type { SignIn } from "./setup/signIn";
import type { SignUp } from "./signUp";

const SignInContext = createContext<SignIn | null>(null);

export function SignInProvider({ signIn, children }: { signIn: SignIn; children: ReactNode }) {
  return <SignInContext value={signIn}>{children}</SignInContext>;
}

/** `null`: there is no way to sign in. */
export const useOptionalSignIn = (): SignIn | null => useContext(SignInContext);

export function useSignIn(): SignIn {
  const signIn = useOptionalSignIn();
  if (!signIn) throw new Error("useSignIn needs a SignInProvider above it");
  return signIn;
}

/** The setup that is under way. */
export function useAccountSetup(): AccountSetup | null {
  const signIn = useSignIn();
  return useSyncExternalStore(signIn.subscribe, signIn.setup);
}

const SignUpContext = createContext<SignUp | null>(null);

export function SignUpProvider({ signUp, children }: { signUp: SignUp; children: ReactNode }) {
  return <SignUpContext value={signUp}>{children}</SignUpContext>;
}

/** `null`: the app is shown without a sign-up, as some tests do. */
export const useOptionalSignUp = (): SignUp | null => useContext(SignUpContext);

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
