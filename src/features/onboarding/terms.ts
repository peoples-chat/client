// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/WelcomeView.swift (hasAcceptedTerms)

/** The documents one agrees to before the first profile. */
export interface Terms {
  termsOfService: string;
  acceptableUse: string;
}

/** peoples.chat has none yet, so there is nothing to agree to and the step is not shown. */
export const terms: Terms | null = null;

/** For all the profiles of this installation. */
export const acceptedTermsKey = "welcome.hasAcceptedTerms";
