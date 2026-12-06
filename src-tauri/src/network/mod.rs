// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/relay.rs and conversions/account.rs (key
// packages).
//! What relays and key packages are on the wire. The commands are in commands/network.rs. See docs/network.md.

use marmot_app as app;
use marmot_app::RuntimeRelayLivenessSubscription;
use serde::Serialize;
use specta::Type;

use crate::{
    ipc::{redact, saturating_u32},
    mutations::count,
    safety::mirror,
    subscriptions::{Received, SubscriptionSource},
};

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct RelayList {
    /// Of the Nostr event that lists them.
    #[specta(type = u32)]
    pub kind: u64,
    pub relays: Vec<String>,
}
redact!(RelayList);

impl From<app::AccountRelayListState> for RelayList {
    fn from(value: app::AccountRelayListState) -> Self {
        Self {
            kind: value.kind,
            relays: value.relays,
        }
    }
}

mirror! {
    /// A list the account has not published.
    MissingRelayListKind from app::MissingRelayListKind {
        /// Where its profile and its lists are.
        Nip65,
        /// Where invitations arrive.
        Inbox,
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountRelayLists {
    /// Both lists are published.
    pub complete: bool,
    pub missing: Vec<MissingRelayListKind>,
    pub default_relays: Vec<String>,
    pub bootstrap_relays: Vec<String>,
    pub nip65: RelayList,
    pub inbox: RelayList,
}
redact!(AccountRelayLists);

impl From<app::AccountRelayListStatus> for AccountRelayLists {
    fn from(value: app::AccountRelayListStatus) -> Self {
        Self {
            complete: value.complete,
            missing: value.missing.into_iter().map(Into::into).collect(),
            default_relays: value.default_relays,
            bootstrap_relays: value.bootstrap_relays,
            nip65: value.nip65.into(),
            inbox: value.inbox.into(),
        }
    }
}

/// The servers other than relays that this build uses (board 1.8.11, "Other servers"). Read only: they are the build's.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OtherServers {
    /// The Blossom servers, each once, in the order the deployment names them.
    pub media: Vec<MediaServer>,
    /// The push server, when the build registers with one.
    pub push: Option<PushServer>,
}
redact!(OtherServers);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MediaServer {
    pub url: String,
    /// Written into new groups: their photos, videos and files go there.
    pub chat_media: bool,
    /// Where group pictures go.
    pub group_pictures: bool,
    /// Where profile pictures go.
    pub profile_pictures: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PushServer {
    /// The relay the server reads from. The server itself is known only by its key.
    pub relay: String,
}

/// What a new account's lists have, to restore them.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct DefaultRelayLists {
    pub nip65: Vec<String>,
    pub inbox: Vec<String>,
}
redact!(DefaultRelayLists);

mirror! {
    RelayEndpointPolicy from app::RelayEndpointPolicy {
        Allowed,
        /// Its operator closed it. It is never contacted.
        Retired,
        Invalid,
        /// Not encrypted, or at an address an app must not contact.
        Unsafe,
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayEndpointClassification {
    /// As it was asked about.
    pub endpoint: String,
    pub normalized_endpoint: Option<String>,
    pub policy: RelayEndpointPolicy,
}
redact!(RelayEndpointClassification);

impl From<app::RelayEndpointClassification> for RelayEndpointClassification {
    fn from(value: app::RelayEndpointClassification) -> Self {
        Self {
            endpoint: value.endpoint,
            normalized_endpoint: value.normalized_endpoint,
            policy: value.policy.into(),
        }
    }
}

mirror! {
    RelayStatus from app::RelayLivenessStatus {
        /// Not contacted in this run of the app.
        Unknown,
        Connecting,
        Connected,
        Offline,
    }
}

/// One relay of the account's lists.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayLiveness {
    pub url: String,
    pub status: RelayStatus,
    #[specta(type = Option<u32>)]
    pub last_attempt_unix: Option<u64>,
    /// For diagnostics. Text of the relay or the system: not for the user.
    pub last_error: Option<String>,
}
redact!(RelayLiveness);

impl From<app::RelayLiveness> for RelayLiveness {
    fn from(value: app::RelayLiveness) -> Self {
        Self {
            url: value.url,
            status: value.status.into(),
            last_attempt_unix: value.last_attempt_unix,
            last_error: value.last_error,
        }
    }
}

pub(crate) fn liveness(rows: Vec<app::RelayLiveness>) -> Vec<RelayLiveness> {
    rows.into_iter().map(Into::into).collect()
}

impl SubscriptionSource for RuntimeRelayLivenessSubscription {
    type Item = Vec<app::RelayLiveness>;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<Self::Item> {
        match Self::recv(self).await {
            Ok(Some(rows)) => Received::Item(rows),
            Ok(None) => Received::Ended(None),
            Err(error) => Received::Ended(Some(error.into())),
        }
    }
}

/// All of the app's relay connections together.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayHealth {
    pub sdk_backed: bool,
    pub total_relays: u32,
    pub initialized: u32,
    pub pending: u32,
    pub connecting: u32,
    pub connected: u32,
    pub disconnected: u32,
    pub terminated: u32,
    pub banned: u32,
    pub sleeping: u32,
    pub connection_attempts: u32,
    pub connection_successes: u32,
    pub notification_forwarder_running: bool,
    pub notification_forwarder_restarts: u32,
    pub notification_forwarder_lag_incidents: u32,
    pub notification_forwarder_lagged_notifications: u32,
    pub notification_forwarder_panics: u32,
    pub notification_forwarder_unexpected_exits: u32,
}

impl From<app::RelayPlaneHealth> for RelayHealth {
    fn from(value: app::RelayPlaneHealth) -> Self {
        Self {
            sdk_backed: value.sdk_backed,
            total_relays: saturating_u32(value.total_relays),
            initialized: saturating_u32(value.initialized),
            pending: saturating_u32(value.pending),
            connecting: saturating_u32(value.connecting),
            connected: saturating_u32(value.connected),
            disconnected: saturating_u32(value.disconnected),
            terminated: saturating_u32(value.terminated),
            banned: saturating_u32(value.banned),
            sleeping: saturating_u32(value.sleeping),
            connection_attempts: saturating_u32(value.connection_attempts),
            connection_successes: saturating_u32(value.connection_successes),
            notification_forwarder_running: value.notification_forwarder_running,
            notification_forwarder_restarts: count(value.notification_forwarder_restarts),
            notification_forwarder_lag_incidents: count(value.notification_forwarder_lag_incidents),
            notification_forwarder_lagged_notifications: count(
                value.notification_forwarder_lagged_notifications,
            ),
            notification_forwarder_panics: count(value.notification_forwarder_panics),
            notification_forwarder_unexpected_exits: count(
                value.notification_forwarder_unexpected_exits,
            ),
        }
    }
}

mirror! {
    /// What this device has of a key package.
    AccountKeyPackageLocalState from app::AccountKeyPackageLocalState {
        /// The one others invite this device with.
        Current,
        /// Made, and not published yet.
        PendingReplacement,
        /// Replaced. Its private part is kept for invitations that are on their way.
        RetainedPrivateMaterial,
        OtherOwned,
        /// Another device's, or one this device no longer has.
        NotLocal,
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountKeyPackage {
    pub account_id_hex: String,
    pub key_package_id: String,
    pub key_package_ref_hex: String,
    /// Empty when it was not published.
    pub key_package_event_id: String,
    #[specta(type = u32)]
    pub published_at: u64,
    pub key_package_bytes: u32,
    pub source_relays: Vec<String>,
    pub local: bool,
    pub relay: bool,
    pub local_state: AccountKeyPackageLocalState,
}
redact!(AccountKeyPackage);

impl From<app::AccountKeyPackageInventoryEntry> for AccountKeyPackage {
    fn from(value: app::AccountKeyPackageInventoryEntry) -> Self {
        let record = value.record;
        Self {
            account_id_hex: record.account_id_hex,
            key_package_id: record.key_package_id,
            key_package_ref_hex: record.key_package_ref_hex,
            key_package_event_id: record.key_package_event_id,
            published_at: record.published_at,
            key_package_bytes: saturating_u32(record.key_package_bytes),
            source_relays: record.source_relays,
            local: record.local,
            relay: record.relay,
            local_state: value.local_state.into(),
        }
    }
}

/// One publication that relays have, also one that another replaced.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountKeyPackageRelayEvent {
    pub account_id_hex: String,
    pub key_package_id: String,
    pub key_package_ref_hex: String,
    pub key_package_event_id: String,
    #[specta(type = u32)]
    pub created_at: u64,
    pub key_package_bytes: u32,
    pub source_relays: Vec<String>,
    pub is_current: bool,
}
redact!(AccountKeyPackageRelayEvent);

impl From<app::AccountKeyPackageRelayEvent> for AccountKeyPackageRelayEvent {
    fn from(value: app::AccountKeyPackageRelayEvent) -> Self {
        Self {
            account_id_hex: value.account_id_hex,
            key_package_id: value.key_package_id,
            key_package_ref_hex: value.key_package_ref_hex,
            key_package_event_id: value.key_package_event_id,
            created_at: value.created_at,
            key_package_bytes: saturating_u32(value.key_package_bytes),
            source_relays: value.source_relays,
            is_current: value.is_current,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn wire(value: impl Serialize) -> Value {
        serde_json::to_value(value).expect("serialise")
    }

    #[test]
    fn every_state_has_its_own_name() {
        use app::RelayEndpointPolicy as Policy;
        for (native, name) in [
            (Policy::Allowed, "allowed"),
            (Policy::Retired, "retired"),
            (Policy::Invalid, "invalid"),
            (Policy::Unsafe, "unsafe"),
        ] {
            assert_eq!(wire(RelayEndpointPolicy::from(native)), name);
        }
        use app::RelayLivenessStatus as Status;
        for (native, name) in [
            (Status::Unknown, "unknown"),
            (Status::Connecting, "connecting"),
            (Status::Connected, "connected"),
            (Status::Offline, "offline"),
        ] {
            assert_eq!(wire(RelayStatus::from(native)), name);
        }
        use app::AccountKeyPackageLocalState as Local;
        for (native, name) in [
            (Local::Current, "current"),
            (Local::PendingReplacement, "pendingReplacement"),
            (Local::RetainedPrivateMaterial, "retainedPrivateMaterial"),
            (Local::OtherOwned, "otherOwned"),
            (Local::NotLocal, "notLocal"),
        ] {
            assert_eq!(wire(AccountKeyPackageLocalState::from(native)), name);
        }
        use app::MissingRelayListKind as Missing;
        assert_eq!(wire(MissingRelayListKind::from(Missing::Nip65)), "nip65");
        assert_eq!(wire(MissingRelayListKind::from(Missing::Inbox)), "inbox");
    }

    #[test]
    fn a_relays_address_and_error_are_not_in_debug_output() {
        let row = RelayLiveness::from(app::RelayLiveness {
            url: "wss://PRIVATE".into(),
            status: app::RelayLivenessStatus::Offline,
            last_attempt_unix: Some(7),
            last_error: Some("PRIVATE".into()),
        });
        assert_eq!(
            wire(&row),
            json!({
                "url": "wss://PRIVATE",
                "status": "offline",
                "lastAttemptUnix": 7,
                "lastError": "PRIVATE",
            })
        );
        assert_eq!(format!("{row:?}"), "RelayLiveness { .. }");
    }
}
