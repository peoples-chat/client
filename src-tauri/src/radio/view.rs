// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/interface.rs (RadioStatus, Reach, RadioIssue,
// DeliveryState's radio states, Transmission) and core/src/app/radio.rs (radio_status). Brian allowed taking the radio code
// from main (2026-12-03). White Noise has no radio.
//! What the front end is told of the radio path: `radioState`, `chatReach`, the radio fields of a message, and the
//! changes that say when to ask again. The commands are in commands/radio.rs. See docs/radio.md.

use serde::Serialize;
use specta::Type;

use super::{
    ChatReach, RadioInfo, RadioIssue, RadioMessage, RadioUpdate, Reach, Transmission,
    TransmissionReason,
};
use crate::chats::EpochMs;
use crate::ipc::{redact, saturating_u32};

/// The radio this device sends with, and the hour's airtime.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioState {
    /// None before a radio is paired.
    pub radio: Option<RadioView>,
    pub airtime: AirtimeView,
    /// What the app sent on air in the last two days, oldest first.
    pub transmissions: Vec<TransmissionView>,
}
redact!(RadioState);

/// A radio, as it reports itself.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioView {
    /// `meshcore` or `meshtastic`: only a MeshCore radio sends.
    pub mesh: String,
    pub name: String,
    /// Its address on the mesh, in hex.
    pub public_key: String,
    /// Its link is open. While it isn't, nothing goes by radio.
    pub connected: bool,
    pub frequency_khz: u32,
    pub bandwidth_hz: u32,
    pub spreading_factor: u8,
    /// As the 8 of 4/8.
    pub coding_rate: u8,
}
redact!(RadioView);

impl RadioView {
    pub fn new(info: &RadioInfo, connected: bool) -> Self {
        let settings = &info.settings;
        Self {
            mesh: info.mesh.name().to_owned(),
            name: info.name.clone(),
            public_key: info.public_key.to_ascii_lowercase(),
            connected,
            frequency_khz: (settings.frequency_mhz * 1000.0).round() as u32,
            bandwidth_hz: (settings.bandwidth_khz * 1000.0).round() as u32,
            spreading_factor: settings.spreading_factor,
            coding_rate: settings.coding_rate,
        }
    }
}

/// The airtime the app may use for the user's messages in any hour, and what it used in the last one.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AirtimeView {
    pub used_ms: u32,
    pub cap_ms: u32,
    /// Room is left for the shortest message.
    pub left: bool,
    /// When the oldest airtime in the count comes free.
    pub frees_at_ms: Option<EpochMs>,
}
redact!(AirtimeView);

/// One transmission the app caused.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TransmissionView {
    pub at_ms: EpochMs,
    /// Its size on air.
    pub bytes: u32,
    pub airtime_ms: u32,
    pub reason: TransmissionReason,
}
redact!(TransmissionView);

impl From<&Transmission> for TransmissionView {
    fn from(value: &Transmission) -> Self {
        Self {
            at_ms: epoch(value.at),
            bytes: saturating_u32(value.bytes),
            airtime_ms: u32::try_from(value.airtime_ms).unwrap_or(u32::MAX),
            reason: value.reason,
        }
    }
}

/// How a chat can be reached now.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatReachView {
    pub reach: Reach,
    /// When the chat is `unreachable` and direct: why radio can't carry its messages.
    pub radio_issue: Option<RadioIssue>,
}
redact!(ChatReachView);

impl From<ChatReach> for ChatReachView {
    fn from(value: ChatReach) -> Self {
        Self {
            reach: value.reach,
            radio_issue: value.radio_issue,
        }
    }
}

/// What came of a message sent by radio.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RadioConfirmation {
    /// Sent; the other radio's confirmation is awaited.
    Awaiting,
    /// The other radio confirmed it. Nothing more: not that it was read, nor that the other app took it.
    Confirmed,
    /// No confirmation came, after one retry. Its relay copy still goes once a relay is back.
    TimedOut,
}

/// The radio fields of a message: it travelled by radio. A message without them didn't.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MessageRadio {
    pub message_id_hex: String,
    /// This device sent it; else it was received.
    pub outgoing: bool,
    /// The sender's time, in whole seconds.
    pub sent_at_ms: EpochMs,
    /// Sent: what came of it. None for one received.
    pub confirmation: Option<RadioConfirmation>,
}
redact!(MessageRadio);

impl From<&RadioMessage> for MessageRadio {
    fn from(value: &RadioMessage) -> Self {
        let state = if value.confirmed {
            RadioConfirmation::Confirmed
        } else if value.timed_out {
            RadioConfirmation::TimedOut
        } else {
            RadioConfirmation::Awaiting
        };
        let confirmation = value.outgoing.then_some(state);
        Self {
            message_id_hex: value.id.clone(),
            outgoing: value.outgoing,
            sent_at_ms: epoch(value.sent_at),
            confirmation,
        }
    }
}

/// What changed on the account's radio path (`openRadioChanges`). The first, on opening, is `radio`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RadioChange {
    /// The radio, its link or the hour's airtime: read `radioState` again.
    Radio,
    /// A chat that `chatReach` was asked about can be reached another way now.
    Reach {
        group_id_hex: String,
        reach: ChatReachView,
    },
    /// A message travelled by radio, or what came of it changed: read `radioMessages` of the chat again.
    Message {
        group_id_hex: String,
        message_id_hex: String,
    },
}
redact!(RadioChange);

impl From<RadioUpdate> for RadioChange {
    fn from(value: RadioUpdate) -> Self {
        match value {
            RadioUpdate::Radio => Self::Radio,
            RadioUpdate::Reach { chat_id, reach } => Self::Reach {
                group_id_hex: chat_id,
                reach: reach.into(),
            },
            RadioUpdate::Message {
                chat_id,
                message_id,
            } => Self::Message {
                group_id_hex: chat_id,
                message_id_hex: message_id,
            },
        }
    }
}

fn epoch(ms: u64) -> EpochMs {
    EpochMs(i64::try_from(ms).unwrap_or(i64::MAX))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::radio::MOCK_SETTINGS;

    #[test]
    fn the_wire_names_are_camel_case() {
        let reach = ChatReachView {
            reach: Reach::Unreachable,
            radio_issue: Some(RadioIssue::AirtimeUsed),
        };
        assert_eq!(
            serde_json::to_value(reach).unwrap(),
            json!({"reach": "unreachable", "radioIssue": "airtimeUsed"})
        );
        for (issue, name) in [
            (RadioIssue::NoRadio, "noRadio"),
            (RadioIssue::NoContactRadio, "noContactRadio"),
            (RadioIssue::OtherMesh, "otherMesh"),
            (RadioIssue::OtherPreset, "otherPreset"),
        ] {
            assert_eq!(serde_json::to_value(issue).unwrap(), name);
        }
        assert_eq!(serde_json::to_value(Reach::Radio).unwrap(), "radio");
        let change = |update| serde_json::to_value(RadioChange::from(update)).unwrap();
        assert_eq!(change(RadioUpdate::Radio), json!({"kind": "radio"}));
        assert_eq!(
            change(RadioUpdate::Reach {
                chat_id: "c1".to_owned(),
                reach: ChatReach {
                    reach: Reach::Radio,
                    radio_issue: None
                }
            }),
            json!({"kind": "reach", "groupIdHex": "c1", "reach": {"reach": "radio", "radioIssue": null}})
        );
        assert_eq!(
            change(RadioUpdate::Message {
                chat_id: "c1".to_owned(),
                message_id: "m1".to_owned()
            }),
            json!({"kind": "message", "groupIdHex": "c1", "messageIdHex": "m1"})
        );
        assert_eq!(
            serde_json::to_value(RadioConfirmation::TimedOut).unwrap(),
            "timedOut"
        );
        assert_eq!(
            serde_json::to_value(TransmissionReason::Retry).unwrap(),
            "retry"
        );
    }

    #[test]
    fn a_messages_radio_fields_say_what_came_of_it() {
        let mut sent = RadioMessage::sent(
            "chat",
            "m1",
            "aa",
            1_795_300_000_000,
            (1, 0),
            "0001".to_owned(),
            1_795_300_006_000,
            1_795_300_000_100,
        );
        let fields =
            |message: &RadioMessage| serde_json::to_value(MessageRadio::from(message)).unwrap();
        assert_eq!(
            fields(&sent),
            json!({"messageIdHex": "m1", "outgoing": true, "sentAtMs": 1_795_300_000_000_i64, "confirmation": "awaiting"})
        );
        sent.timed_out = true;
        assert_eq!(fields(&sent)["confirmation"], "timedOut");
        // A confirmation that comes late wins.
        sent.confirmed = true;
        assert_eq!(fields(&sent)["confirmation"], "confirmed");
        let received = RadioMessage {
            outgoing: false,
            ack: None,
            ..sent
        };
        assert_eq!(fields(&received)["confirmation"], json!(null));
    }

    #[test]
    fn a_radio_shows_its_settings_in_the_records_units() {
        let info = RadioInfo {
            mesh: crate::radio::Mesh::MeshCore,
            public_key: "AB".repeat(32),
            name: "Ada's radio".to_owned(),
            settings: MOCK_SETTINGS,
            firmware: None,
            model: None,
            meshtastic: None,
        };
        let view = RadioView::new(&info, false);
        assert_eq!(view.public_key, "ab".repeat(32));
        assert_eq!(
            (
                view.mesh.as_str(),
                view.frequency_khz,
                view.bandwidth_hz,
                view.spreading_factor,
                view.coding_rate,
                view.connected
            ),
            ("meshcore", 869_618, 62_500, 8, 8, false)
        );
        assert_eq!(format!("{view:?}"), "RadioView { .. }");
    }
}
