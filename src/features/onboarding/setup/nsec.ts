// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/Onboarding/OnboardingKeyField.swift (singleLine)
// What a text in the key form is, the core says (`classifyKeyInput`): the page reads no key.

/** A key copied from a note or a terminal can be wrapped over lines. It has no spaces of its own. */
export const pastedKey = (text: string): string => text.replace(/\s+/g, "");
