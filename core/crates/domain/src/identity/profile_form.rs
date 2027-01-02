// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileEditView.swift (ProfileEditFormFields,
// ProfileEditMetadataDraft, ProfileEditFieldSeeding), ProfileEditDraftSnapshot.swift and
// whitenoise-ios/Shared/ContentSanitizer.swift (displayName, multilineText, imageURL, profileAddress)
//! The form of the own profile: what it starts from, what in it cannot be published, and what is published from it. The
//! page keeps what is typed and when it says what is wrong; the rules are these.

use pc_rules::{address, text};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{accounts::UserProfile, ipc::redact};

/// The form as it is typed.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProfileDraft {
    pub display_name: String,
    pub about: String,
    pub picture: String,
    pub nip05: String,
    /// Not edited in the form, and published again as they are.
    pub banner: Option<String>,
    pub lud16: Option<String>,
}
redact!(ProfileDraft);

/// A field that cannot be published as it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProfileField {
    Picture,
    Nip05,
}

/// What the core makes of the form.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProfileCheck {
    /// It has a name: without one it cannot be saved.
    pub named: bool,
    /// The picture, then the address, when it cannot be published as it is. A wrong picture cannot be saved; a wrong
    /// address is said, to be repaired.
    pub invalid: Option<ProfileField>,
    /// The address the picture is shown from, as it would be published.
    pub picture: Option<String>,
    /// What Save publishes: none without a name or with a field that cannot be published.
    pub profile: Option<UserProfile>,
}
redact!(ProfileCheck);

/// The form of a published profile: its name is the display name, else the name.
pub fn draft_of(profile: Option<&UserProfile>) -> ProfileDraft {
    let Some(profile) = profile else {
        return ProfileDraft::default();
    };
    let name = text::display_name(profile.display_name.as_deref())
        .or_else(|| text::display_name(profile.name.as_deref()));
    ProfileDraft {
        display_name: name.unwrap_or_default(),
        about: profile.about.clone().unwrap_or_default(),
        picture: profile.picture.clone().unwrap_or_default(),
        nip05: profile.nip05.clone().unwrap_or_default(),
        banner: profile.banner.clone().filter(|banner| !banner.is_empty()),
        lud16: profile.lud16.clone().filter(|lud16| !lud16.is_empty()),
    }
}

/// The picture's address as it is published; none when it is empty or cannot be used.
fn picture_of(raw: &str) -> Option<String> {
    address::image_url(raw).map(String::from)
}

/// A well-formed address (NIP-05) on a public host, in lowercase.
pub fn profile_address(raw: Option<&str>) -> Option<String> {
    address::profile_address(raw?).map(|(name, domain)| format!("{name}@{domain}"))
}

pub fn check(draft: &ProfileDraft) -> ProfileCheck {
    let name = text::display_name(Some(&draft.display_name));
    let picture = picture_of(&draft.picture);
    let nip05 = profile_address(Some(&draft.nip05));
    let invalid = if !draft.picture.trim().is_empty() && picture.is_none() {
        Some(ProfileField::Picture)
    } else if !draft.nip05.trim().is_empty() && nip05.is_none() {
        Some(ProfileField::Nip05)
    } else {
        None
    };
    let profile = (invalid.is_none() && name.is_some()).then(|| UserProfile {
        // One field for the name leaves no other name behind.
        name: name.clone(),
        display_name: name.clone(),
        about: text::multiline_text(Some(&draft.about), text::MAX_ABOUT_LENGTH),
        picture: picture.clone(),
        banner: draft.banner.clone(),
        nip05,
        lud16: draft.lud16.clone(),
    });
    ProfileCheck {
        named: name.is_some(),
        invalid,
        picture,
        profile,
    }
}

#[cfg(test)]
#[path = "profile_form_tests.rs"]
mod tests;
