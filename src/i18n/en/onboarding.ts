// SPDX-License-Identifier: AGPL-3.0-only
// Welcome, create a profile, import a key, setup check. Wording from the design (Main, m-profile-create) where it has it, else
// from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/WelcomeView.swift, CreateIdentityView.swift,
// CreateIdentityViewModel.swift, Components/WNProfileFormSections.swift, WNProfilePrivacyNote.swift, WNPhotoMenu.swift,
// PhotoSelectionFailure.swift, Core/AvatarImageCropEditor.swift and
// whitenoise-mac/whitenoise-mac/Features/AvatarCrop/AvatarCropSheet.swift
export const onboarding = {
  // Welcome
  tagline: "Private messages that keep working when the internet does not.",
  "create-account": "Create account",
  "have-account": "I already have an account",
  "no-phone-number": "No phone number or email needed.",
  welcome: "Welcome to peoples.chat",
  "terms-before": "By continuing, you agree to our ",
  "terms-of-service": "Terms of Service",
  "terms-between": " and ",
  "acceptable-use": "Acceptable Use Policy",
  "terms-after": ".",
  "agree-and-continue": "Agree & Continue",

  // Create a profile
  "your-profile": "Your profile",
  "choose-photo": "Choose a photo",
  "change-photo": "Change photo",
  "remove-photo": "Remove photo",
  name: "Name",
  "name-helper": "Shown to the people you chat with. You can change it later.",
  about: "About",
  "about-placeholder": "A little about you",
  "privacy-public": "Your name, photo, and bio are public.",
  "privacy-share": "Share only what you’re comfortable with.",
  "learn-more": "Learn more",
  "privacy-title": "Your profile is public",
  "privacy-anyone":
    "Anyone can see your name, photo, and bio, including people using other apps on the same network. You can use a nickname instead of your real name.",
  "privacy-stays":
    "Share only what you’re comfortable making public. Photos may stay online even after you remove them from your profile.",
  "key-on-device": "Your account key is created on this device. Nobody else holds a copy.",
  continue: "Continue",
  "signing-up": "Signing Up…",
  "finishing-setup": "Finishing setup…",
  saving: "Saving…",
  more: "More",

  // Failures
  "could-not-finish": "Couldn’t finish sign-up",
  "could-not-upload": "Couldn’t upload photo",
  "failure-creation": "Couldn’t create your account. Please try again.",
  "failure-setup": "Couldn’t finish setting up your account. Check your connection and try again.",
  "failure-photo-upload": "Couldn’t upload your photo. Please try again or choose another photo.",
  "failure-profile": "Couldn’t save your profile details. Please try again.",
  "failure-draft-storage":
    "Couldn’t save your sign-up progress on this device. Free up some space and try again.",
  "failure-restore": "Couldn’t restore your unfinished sign-up. Please try again.",
  "failure-restart": "Couldn’t restart sign-up. Please try again to finish clearing your progress.",

  // Start over, and a draft that cannot be restored
  "start-over": "Start over",
  "start-over-question": "Start over?",
  "start-over-message":
    "This will discard your name, bio, photo, and unfinished account from this device. Anything already uploaded or published may remain online.",
  "could-not-restart": "Couldn’t restart sign-up",
  "restore-hint": "Retry to read the saved draft again, or discard the draft without deleting any accounts.",
  "discard-draft": "Discard draft",
  "discard-question": "Discard sign-up draft?",
  "discard-message":
    "This removes only the saved sign-up form from this device. All accounts and anything already uploaded or published are kept.",

  // The photo
  "crop-image": "Crop image",
  "crop-hint": "Drag to position the image. Pinch or use the slider to zoom.",
  zoom: "Zoom",
  done: "Done",
  "could-not-add-photo": "Couldn’t add photo",
  "could-not-remove-photo": "Couldn’t remove photo",
  "choose-another-photo": "Choose Another Photo",
  "photo-too-large": "This image is too large. Choose an image smaller than 25 MB.",
  "photo-unsupported": "We couldn’t read this image. Choose another image.",
  "photo-preparation": "We couldn’t prepare this photo. Try again.",
  "photo-storage": "Couldn’t save this photo on your device. Free up some space and try again.",
} as const;
