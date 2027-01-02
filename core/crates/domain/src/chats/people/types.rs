// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/directory.rs and the records of its
// cached identities and follow availability
//! What the directory knows of people, on the wire.

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use super::address::image_url;
use crate::{
    accounts::UserProfile,
    error::CommandError,
    ipc::{U64Text, from_native, redact, saturating_u32},
    runtime::OpenRuntime,
};

/// The one name somebody is shown under, after the name the account gave them (`nicknames`): the first that may be
/// shown of the profile's display name, its name, and `label`, this device's label for one of its own accounts. A name
/// is made safe, and a key published as a name is none. None: they are shown by a short key.
pub fn shown_name(profile: Option<&UserProfile>, label: Option<&str>) -> Option<String> {
    let published = profile
        .into_iter()
        .flat_map(|profile| [profile.display_name.as_deref(), profile.name.as_deref()]);
    published
        .chain([label])
        .find_map(pc_rules::text::usable_name)
}

/// Whether the account follows somebody.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum FollowState {
    /// One of this device's own accounts: it is not followed from here.
    Own,
    Following,
    NotFollowing,
}

/// What the directory knows of somebody. Reads this device only.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PersonProfile {
    pub account_id_hex: String,
    pub npub: String,
    /// The name to show them under ([`shown_name`]), after the account's own name for them.
    pub display_name: Option<String>,
    /// A made-up name, always the same for this key. To show when there is no other.
    pub pseudonym: String,
    /// None: no profile is known. The addresses in it are as they were published, so not to be trusted.
    pub profile: Option<UserProfile>,
    /// The profile's picture, when its address may be fetched from.
    pub picture_url: Option<String>,
    /// As it was published, so not to be trusted.
    pub website: Option<String>,
    /// The Nostr address (NIP-05) the profile declares, when it is a well-formed one on a public host. Not verified.
    pub address: Option<String>,
    /// What they wrote about themselves, made safe to show: at most one blank line in a row.
    pub about: Option<String>,
}
redact!(PersonProfile);

pub fn person_profile(
    open: &OpenRuntime,
    account_id_hex: String,
) -> Result<PersonProfile, CommandError> {
    let npub = app::npub_for_account_id(&account_id_hex)?;
    let profile = open
        .app
        .directory()
        .directory_entry_for_account_id(&account_id_hex)?
        .and_then(|record| record.profile);
    let website = profile
        .as_ref()
        .and_then(|profile| profile.extra.get("website"))
        .and_then(|value| value.as_str())
        .map(str::to_owned);
    let profile = profile.map(UserProfile::from);
    // MDK's name is the profile's, or else the label.
    let label = open.runtime.display_name_for_account_id(&account_id_hex);
    let declared = profile
        .as_ref()
        .and_then(|profile| profile.nip05.as_deref());
    let about = profile
        .as_ref()
        .and_then(|profile| profile.about.as_deref());
    Ok(PersonProfile {
        address: crate::identity::profile_form::profile_address(declared),
        about: pc_rules::text::multiline_text(about, pc_rules::text::MAX_ABOUT_LENGTH),
        display_name: shown_name(profile.as_ref(), label.as_deref()),
        pseudonym: app::default_profile_pseudonym(&account_id_hex),
        picture_url: picture_url(profile.as_ref()),
        account_id_hex,
        npub,
        profile,
        website,
    })
}

/// The address of a profile's picture, when it may be fetched from.
pub(crate) fn picture_url(profile: Option<&UserProfile>) -> Option<String> {
    image_url(profile?.picture.as_deref()?).map(Into::into)
}

/// One row of a page of identities: what the directory has cached for one of the ids asked for.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CachedIdentity {
    /// The id as it was asked for.
    pub requested_id: String,
    /// None when that is not a public key.
    pub account_id_hex: Option<String>,
    /// The only sign that something was published.
    pub profile: Option<UserProfile>,
    pub local_label: Option<String>,
    /// The name to show them under ([`shown_name`]): the profile's, or else the label. A label is nothing somebody
    /// published.
    pub resolved_name: Option<String>,
    /// The profile's picture, when its address may be fetched from.
    pub picture_url: Option<String>,
}
redact!(CachedIdentity);

impl From<app::CachedIdentityProjection> for CachedIdentity {
    fn from(value: app::CachedIdentityProjection) -> Self {
        let profile = value.profile.map(UserProfile::from);
        Self {
            requested_id: value.requested_id,
            account_id_hex: value.account_id_hex,
            resolved_name: shown_name(profile.as_ref(), value.local_label.as_deref()),
            local_label: value.local_label,
            picture_url: picture_url(profile.as_ref()),
            profile,
        }
    }
}

/// One row for each id, in their order.
pub fn cached_identities(
    app: &app::MarmotApp,
    ids: &[String],
) -> Result<Vec<CachedIdentity>, CommandError> {
    if ids.len() > app::MAX_CACHED_IDENTITY_PAGE_SIZE {
        return Err(CommandError::InvalidCachedIdentityPage {
            max_accounts: saturating_u32(app::MAX_CACHED_IDENTITY_PAGE_SIZE),
        });
    }
    Ok(app
        .directory()
        .cached_identity_projections_for_account_ids(ids)?
        .into_iter()
        .map(Into::into)
        .collect())
}

from_native! {
    /// Whether somebody could be invited, as far as is known.
    FollowAvailabilityState from app::FollowAvailabilityState { Ready, Unknown, NotFound }
}

from_native! {
    FollowAvailabilitySource from app::FollowAvailabilitySource { None, Network }
}

from_native! {
    FollowAvailabilityRefreshPhase from app::FollowAvailabilityRefreshPhase {
        Idle,
        Running,
        Complete,
        Partial,
        Cancelled,
        /// The last refresh was less than a minute ago.
        Throttled,
        Failed,
    }
}

/// Times are Unix seconds.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FollowAvailability {
    pub account_id_hex: String,
    pub state: FollowAvailabilityState,
    #[specta(type = Option<u32>)]
    pub checked_at: Option<u64>,
    #[specta(type = Option<u32>)]
    pub fresh_until: Option<u64>,
    pub key_package_event_id: Option<String>,
    pub source: FollowAvailabilitySource,
}
redact!(FollowAvailability);

impl From<app::FollowAvailability> for FollowAvailability {
    fn from(value: app::FollowAvailability) -> Self {
        Self {
            account_id_hex: value.account_id_hex,
            state: value.state.into(),
            checked_at: value.checked_at,
            fresh_until: value.fresh_until,
            key_package_event_id: value.key_package_event_id,
            source: value.source.into(),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FollowAvailabilityPage {
    pub rows: Vec<FollowAvailability>,
    /// What to pass as `after` for the next page. None at the end.
    pub next_cursor: Option<String>,
}
redact!(FollowAvailabilityPage);

impl From<app::FollowAvailabilityPage> for FollowAvailabilityPage {
    fn from(value: app::FollowAvailabilityPage) -> Self {
        Self {
            rows: value.rows.into_iter().map(Into::into).collect(),
            next_cursor: value.next_cursor,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FollowAvailabilityRefreshStatus {
    pub operation_id: Option<U64Text>,
    pub phase: FollowAvailabilityRefreshPhase,
    pub total: u32,
    pub completed: u32,
    pub ready: u32,
    pub unknown: u32,
    pub not_found: u32,
    pub failed: u32,
    /// The account follows more people than one refresh asks for.
    pub truncated: bool,
}

impl From<app::FollowAvailabilityRefreshStatus> for FollowAvailabilityRefreshStatus {
    fn from(value: app::FollowAvailabilityRefreshStatus) -> Self {
        Self {
            operation_id: value.operation_id.map(U64Text),
            phase: value.phase.into(),
            total: value.total,
            completed: value.completed,
            ready: value.ready,
            unknown: value.unknown,
            not_found: value.not_found,
            failed: value.failed,
            truncated: value.truncated,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn availability_crosses_in_camel_case_with_large_numbers_as_text() {
        let status = app::FollowAvailabilityRefreshStatus {
            operation_id: Some(u64::MAX),
            phase: app::FollowAvailabilityRefreshPhase::Partial,
            not_found: 2,
            truncated: true,
            ..Default::default()
        };
        let wire = serde_json::to_value(FollowAvailabilityRefreshStatus::from(status));
        let wire = wire.expect("serialise");
        assert_eq!(wire["operationId"], "18446744073709551615");
        assert_eq!(wire["phase"], "partial");
        assert_eq!(
            (&wire["notFound"], &wire["truncated"]),
            (&json!(2), &json!(true))
        );
        let page = app::FollowAvailabilityPage {
            rows: vec![app::FollowAvailability {
                account_id_hex: "ab".into(),
                state: app::FollowAvailabilityState::NotFound,
                checked_at: Some(5),
                source: app::FollowAvailabilitySource::Network,
                ..Default::default()
            }],
            next_cursor: Some("ab".into()),
        };
        let wire = serde_json::to_value(FollowAvailabilityPage::from(page)).expect("serialise");
        assert_eq!(
            wire,
            json!({
                "rows": [{
                    "accountIdHex": "ab",
                    "state": "notFound",
                    "checkedAt": 5,
                    "freshUntil": null,
                    "keyPackageEventId": null,
                    "source": "network",
                }],
                "nextCursor": "ab",
            })
        );
    }

    /// Under which name somebody is shown is decided here and nowhere on the page.
    #[test]
    fn the_one_name_is_the_first_that_may_be_shown_of_the_profile_s_and_the_label() {
        let profile = |display_name: Option<&str>, name: Option<&str>| UserProfile {
            display_name: display_name.map(str::to_owned),
            name: name.map(str::to_owned),
            ..Default::default()
        };
        let key = "ab".repeat(32);
        let shown = |profile: &UserProfile, label: Option<&str>| shown_name(Some(profile), label);
        assert_eq!(
            shown(&profile(Some("Ann B"), Some("ann")), Some("label")).as_deref(),
            Some("Ann B")
        );
        // A display name that is blank, or a key, is none: the next is taken.
        assert_eq!(
            shown(&profile(Some("  "), Some("ann")), Some("label")).as_deref(),
            Some("ann")
        );
        assert_eq!(
            shown(&profile(Some(&key), None), Some("label")).as_deref(),
            Some("label")
        );
        assert_eq!(shown(&profile(Some(&key), Some(&key)), Some(&key)), None);
        // Made safe: one line, and no character that changes the direction of what follows.
        assert_eq!(
            shown(&profile(Some("Ann\n\u{202e}B"), None), None).as_deref(),
            Some("Ann B")
        );
        assert_eq!(shown_name(None, Some("label")).as_deref(), Some("label"));
        assert_eq!(shown_name(None, None), None);
    }

    #[test]
    fn a_label_is_told_from_a_published_name() {
        let row = CachedIdentity::from(app::CachedIdentityProjection {
            requested_id: "ab".into(),
            account_id_hex: Some("ab".into()),
            profile: None,
            local_label: Some("alice".into()),
            resolved_name: Some("alice".into()),
        });
        assert_eq!(row.profile, None);
        assert_eq!(row.resolved_name.as_deref(), Some("alice"));
        assert_eq!(format!("{row:?}"), "CachedIdentity { .. }");
    }
}
