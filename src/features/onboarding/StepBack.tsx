// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/SignUpScreen.kt
// (`BackHandler(onBack = ::back)`, the same `back` as the top bar's)
// The back button of a step of onboarding. The system's back does the same, so it goes to the step before, not out of the app.
import { useBackStep } from "../../shell/useHistoryDepth";
import { BackButton } from "../../ui";

export function StepBack({ disabled = false, onClick }: { disabled?: boolean; onClick: () => void }) {
  useBackStep(onClick, !disabled);
  return <BackButton disabled={disabled} onClick={onClick} data-testid="onboarding-back" />;
}
