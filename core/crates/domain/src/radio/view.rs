// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/interface.rs (RadioStatus, Reach, RadioIssue,
// DeliveryState's radio states, Transmission) and core/src/app/radio.rs (radio_status). Brian allowed taking the radio code
// from main (2026-12-03). White Noise has no radio.
//! What the front end is told of the radio path: `radioState`, `chatReach`, the radio fields of a message, and the
//! changes that say when to ask again. The commands are in commands/radio.rs. See docs/radio.md.

use std::collections::BTreeSet;

use serde::Serialize;
use specta::Type;

use super::{
    Battery, ChannelMessage, ChatReach, Connection, ContactsByMesh, HeardContact, Mesh, Port,
    PortLink, RadioChannel, RadioIssue, RadioMessage, RadioUpdate, Reach, RecordedRadio,
    StatusRadio, Transmission, TransmissionReason,
};
use crate::chats::list::EpochMs;
use crate::ipc::{redact, saturating_u32};

/// MeshCore's EU/UK (Narrow) preset, which the app expects: 869.618 MHz, 62.5 kHz, spreading factor 8, coding rate 4/8.
/// Frequency in kHz, bandwidth in Hz, as the records have them.
pub const EXPECTED_PRESET: (u32, u32, u8, u8) = (869_618, 62_500, 8, 8);

/// The radio this device sends with, and the hour's airtime.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioState {
    /// The radio in use, or the paired one while the app looks for it. None before a radio is paired.
    pub radio: Option<RadioView>,
    /// This device can pair a radio: over USB on a computer, over Bluetooth on a phone, both ways on a Mac.
    pub can_pair: bool,
    /// How this device pairs a radio, where it can: `usb` on Windows and Linux, `bluetooth` on an iPhone, both on a Mac
    /// (#1045) and on an Android phone (#1072). Empty where it can't.
    pub pairs_by: Vec<RadioLinkView>,
    /// "Share my radio address" is on: the radio's address is in every direct chat's state.
    pub sharing: bool,
    /// "A contact comes within radio range" is on: a notification when one does while the internet is down.
    pub in_range_notices: bool,
    pub airtime: AirtimeView,
    /// What the app sent on air in the last two days, oldest first.
    pub transmissions: Vec<TransmissionView>,
}
redact!(RadioState);

/// A radio, as it reported itself last.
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
    /// The same, and whether the app is opening it again.
    pub connection: Connection,
    /// Where it is plugged in, for one paired over USB; `ble:` and its address over Bluetooth.
    pub port: Option<String>,
    /// How it is reached, for a paired one: "Connected by USB", "Connected by Bluetooth".
    pub link: Option<RadioLinkView>,
    pub frequency_khz: u32,
    pub bandwidth_hz: u32,
    pub spreading_factor: u8,
    /// As the 8 of 4/8.
    pub coding_rate: u8,
    /// Its settings are [`EXPECTED_PRESET`]. Otherwise it reaches only radios with its own.
    pub expected_preset: bool,
    /// Its hardware model and firmware version, as it told them when the link opened: None while the app looks for it,
    /// or when its firmware doesn't tell.
    pub model: Option<String>,
    pub firmware: Option<String>,
    /// Its battery, as the link checks (command 20) read it last: None until one has, while the link is down, and on
    /// USB, where the link isn't checked.
    pub battery: Option<BatteryView>,
}
redact!(RadioView);

/// A radio's battery.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BatteryView {
    pub millivolts: u16,
    /// Estimated from the voltage: 3.0 V is empty, 3.93 V full.
    pub percent: u8,
}
redact!(BatteryView);

impl From<Battery> for BatteryView {
    fn from(value: Battery) -> Self {
        Self {
            millivolts: value.millivolts,
            percent: value.percent,
        }
    }
}

impl RadioView {
    pub fn new(status: &StatusRadio) -> Self {
        let radio = &status.radio;
        Self {
            mesh: radio.mesh.clone(),
            name: radio.name.clone(),
            public_key: radio.addr.key().to_ascii_lowercase(),
            connected: status.connection == Connection::Connected,
            connection: status.connection,
            port: status.port.clone(),
            link: status
                .port
                .as_deref()
                .map(|port| RadioLinkView::from(PortLink::of(port))),
            frequency_khz: radio.freq,
            bandwidth_hz: radio.bw,
            spreading_factor: radio.sf,
            coding_rate: radio.cr,
            expected_preset: (radio.freq, radio.bw, radio.sf, radio.cr) == EXPECTED_PRESET,
            model: status.model.clone(),
            firmware: status.firmware.clone(),
            battery: status.battery.map(BatteryView::from),
        }
    }
}

/// A port a radio may be plugged into, for pairing.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioPortView {
    /// `/dev/cu.usbmodem1101` on a Mac, `/dev/ttyACM0` on Linux, `COM3` on Windows; `ble:` and the radio's address for
    /// one a Bluetooth scan found.
    pub path: String,
    /// What the device on it says it is, such as its USB product name, or the name a Bluetooth radio announces.
    pub description: Option<String>,
    /// USB, or a radio a Bluetooth scan found.
    pub link: RadioLinkView,
    /// How strongly a Bluetooth radio was heard, in dBm.
    pub signal_dbm: Option<i16>,
}
redact!(RadioPortView);

impl From<Port> for RadioPortView {
    fn from(value: Port) -> Self {
        Self {
            link: PortLink::of(&value.path).into(),
            path: value.path,
            description: value.description,
            signal_dbm: value.signal_dbm,
        }
    }
}

/// How a radio is reached; also which ports `radioPorts` lists.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RadioLinkView {
    Usb,
    Bluetooth,
}

impl From<PortLink> for RadioLinkView {
    fn from(value: PortLink) -> Self {
        match value {
            PortLink::Usb => Self::Usb,
            PortLink::Bluetooth => Self::Bluetooth,
        }
    }
}

impl From<RadioLinkView> for PortLink {
    fn from(value: RadioLinkView) -> Self {
        match value {
            RadioLinkView::Usb => Self::Usb,
            RadioLinkView::Bluetooth => Self::Bluetooth,
        }
    }
}

/// What the Radio settings show of the contacts: how many have a radio on each mesh, and whose the radio heard lately.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioContactsView {
    /// The people the account has a direct chat with: what the counts are of.
    pub direct_contacts: u32,
    /// How many of them have a radio on each mesh, MeshCore first; MeshCore always, the others when any has one.
    pub by_mesh: Vec<MeshContactsView>,
    /// How many have a radio on more than one mesh.
    pub on_several_meshes: u32,
    /// How many have a MeshCore radio on [`EXPECTED_PRESET`].
    pub on_expected_preset: u32,
    /// The contacts whose radio the paired radio heard in the last day, newest first.
    pub heard: Vec<HeardView>,
}
redact!(RadioContactsView);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MeshContactsView {
    /// `meshcore` or `meshtastic`.
    pub mesh: String,
    pub contacts: u32,
}
redact!(MeshContactsView);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HeardView {
    pub account_id_hex: String,
    pub at_ms: EpochMs,
    /// The hops of the route the paired radio knows to their radio: 0 in direct range ("direct"), more through
    /// repeaters ("2 hops"). Null without a route, or while the paired radio isn't connected.
    pub hops: Option<u8>,
}
redact!(HeardView);

impl RadioContactsView {
    /// From the counts of `by_mesh`, the MeshCore radios' settings of `meshcore` and what the radio `heard`.
    pub fn new(
        direct_contacts: usize,
        by_mesh: &[ContactsByMesh],
        meshcore: &[RecordedRadio],
        heard: &[HeardContact],
    ) -> Self {
        let mut meshes: Vec<MeshContactsView> = by_mesh
            .iter()
            .map(|mesh| MeshContactsView {
                mesh: mesh.mesh.name().to_owned(),
                contacts: saturating_u32(mesh.contacts.len()),
            })
            .collect();
        if !by_mesh.iter().any(|mesh| mesh.mesh == Mesh::MeshCore) {
            meshes.insert(
                0,
                MeshContactsView {
                    mesh: Mesh::MeshCore.name().to_owned(),
                    contacts: 0,
                },
            );
        }
        let mut seen = BTreeSet::new();
        let mut several = BTreeSet::new();
        for contact in by_mesh.iter().flat_map(|mesh| &mesh.contacts) {
            if !seen.insert(contact) {
                several.insert(contact);
            }
        }
        Self {
            direct_contacts: saturating_u32(direct_contacts),
            by_mesh: meshes,
            on_several_meshes: saturating_u32(several.len()),
            on_expected_preset: saturating_u32(
                meshcore
                    .iter()
                    .filter(|radio| (radio.freq, radio.bw, radio.sf, radio.cr) == EXPECTED_PRESET)
                    .count(),
            ),
            heard: heard
                .iter()
                .map(|heard| HeardView {
                    account_id_hex: heard.contact.clone(),
                    at_ms: epoch(heard.at_ms),
                    hops: heard.hops,
                })
                .collect(),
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
    /// Sent: when the other radio confirmed it, by this device's clock. None until it did.
    pub confirmed_at_ms: Option<EpochMs>,
    /// Received: when this device received it by radio, by its own clock. Its relay copy has a time of its own, MDK's
    /// `receivedAt`.
    pub received_at_ms: Option<EpochMs>,
    /// Received: how many repeaters passed it on, 0 from a radio in direct range. None when the radio didn't tell, as
    /// for one that came along a known route.
    pub hops: Option<u8>,
    /// Received: the signal-to-noise ratio of its last hop, in quarters of a dB, when the radio told. The radio
    /// reports no signal strength (RSSI) with a message.
    pub snr_quarter_db: Option<i16>,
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
            confirmed_at_ms: value
                .confirmed_at
                .filter(|_| value.outgoing && value.confirmed)
                .map(epoch),
            received_at_ms: (!value.outgoing).then(|| epoch(value.kept_at)),
            hops: value.hops.filter(|_| !value.outgoing),
            snr_quarter_db: value.snr_quarter_db.filter(|_| !value.outgoing),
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
    /// A message on a channel of the radio with `radioPublicKey` arrived or was sent (#509): read
    /// `radioChannelMessages` of the channel again.
    ChannelMessage {
        radio_public_key: String,
        channel_index: u8,
    },
}
redact!(RadioChange);

/// A channel set up on the connected radio (#509): MeshCore group text, which anyone with the channel's key reads. Not
/// end-to-end encrypted.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioChannelView {
    /// Its slot on the radio, from 0: what `radioChannelMessages` and `sendRadioChannelMessage` take.
    pub index: u8,
    /// As the radio names it, such as `Public`.
    pub name: String,
}
redact!(RadioChannelView);

impl From<&RadioChannel> for RadioChannelView {
    fn from(value: &RadioChannel) -> Self {
        Self {
            index: value.index,
            name: value.name.clone(),
        }
    }
}

/// A message on a radio's channel (#509), received or sent.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioChannelMessageView {
    pub channel_index: u8,
    /// The name the sender's radio gives, which anyone can choose: nobody vouches for it. Null when the text named
    /// nobody. This radio's name for one sent from here.
    pub sender: Option<String>,
    pub text: String,
    /// Sent from this device.
    pub outgoing: bool,
    /// The sender's time, in whole seconds.
    pub sent_at_ms: EpochMs,
    /// When this device received or sent it, by its own clock.
    pub kept_at_ms: EpochMs,
    /// Received: how many repeaters passed it on, when the radio told.
    pub hops: Option<u8>,
    /// Received: the signal-to-noise ratio of its last hop, in quarters of a dB, when the radio told.
    pub snr_quarter_db: Option<i16>,
}
redact!(RadioChannelMessageView);

impl From<&ChannelMessage> for RadioChannelMessageView {
    fn from(value: &ChannelMessage) -> Self {
        Self {
            channel_index: value.channel,
            sender: value.sender.clone(),
            text: value.text.clone(),
            outgoing: value.outgoing,
            sent_at_ms: epoch(value.sent_at),
            kept_at_ms: epoch(value.kept_at),
            hops: value.hops,
            snr_quarter_db: value.snr_quarter_db,
        }
    }
}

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
            RadioUpdate::Channel { radio, channel } => Self::ChannelMessage {
                radio_public_key: radio,
                channel_index: channel,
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
    use crate::radio::{MOCK_SETTINGS, RadioInfo};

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
            json!({
                "messageIdHex": "m1", "outgoing": true, "sentAtMs": 1_795_300_000_000_i64, "confirmation": "awaiting",
                "confirmedAtMs": null, "receivedAtMs": null, "hops": null, "snrQuarterDb": null,
            })
        );
        sent.timed_out = true;
        assert_eq!(fields(&sent)["confirmation"], "timedOut");
        // A confirmation that comes late wins, with when it came (#1081).
        sent.confirmed = true;
        sent.confirmed_at = Some(1_795_300_009_000);
        assert_eq!(fields(&sent)["confirmation"], "confirmed");
        assert_eq!(fields(&sent)["confirmedAtMs"], 1_795_300_009_000_i64);
        let received = RadioMessage {
            outgoing: false,
            ack: None,
            confirmed: false,
            confirmed_at: None,
            hops: Some(2),
            snr_quarter_db: Some(-22),
            ..sent
        };
        assert_eq!(fields(&received)["confirmation"], json!(null));
        // Received: when this device kept it, and how it came.
        assert_eq!(fields(&received)["receivedAtMs"], 1_795_300_000_100_i64);
        assert_eq!(fields(&received)["hops"], 2);
        assert_eq!(fields(&received)["snrQuarterDb"], -22);
        assert_eq!(fields(&received)["confirmedAtMs"], json!(null));
    }

    #[test]
    fn an_arrival_keeps_the_snr_in_quarters_of_a_db() {
        assert_eq!(
            crate::radio::Arrival::new(Some(3), Some(-5.25)),
            crate::radio::Arrival {
                hops: Some(3),
                snr_quarter_db: Some(-21)
            }
        );
        assert_eq!(
            crate::radio::Arrival::new(None, Some(f32::NAN)).snr_quarter_db,
            None
        );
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
        let status = StatusRadio {
            radio: RecordedRadio::new(&info),
            connection: Connection::Connecting,
            port: Some("/dev/cu.usbmodem1101".to_owned()),
            model: None,
            firmware: None,
            battery: None,
        };
        let view = RadioView::new(&status);
        assert_eq!(view.public_key, "ab".repeat(32));
        assert_eq!(
            (
                view.mesh.as_str(),
                view.frequency_khz,
                view.bandwidth_hz,
                view.spreading_factor,
                view.coding_rate,
                view.connected,
                view.expected_preset
            ),
            ("meshcore", 869_618, 62_500, 8, 8, false, true)
        );
        let wire = serde_json::to_value(&view).unwrap();
        assert_eq!(wire["connection"], "connecting");
        assert_eq!(wire["port"], "/dev/cu.usbmodem1101");
        assert_eq!(wire["expectedPreset"], true);
        // Looked for, not open: nothing it told on a link.
        assert_eq!(wire["model"], json!(null));
        assert_eq!(wire["firmware"], json!(null));
        assert_eq!(wire["battery"], json!(null));
        assert_eq!(format!("{view:?}"), "RadioView { .. }");

        // Open, with what it told and what the link checks read.
        let open = RadioView::new(&StatusRadio {
            connection: Connection::Connected,
            model: Some("Heltec V3".to_owned()),
            firmware: Some("v1.18.0".to_owned()),
            battery: Some(Battery {
                millivolts: 3_861,
                percent: 92,
            }),
            ..status.clone()
        });
        let wire = serde_json::to_value(&open).unwrap();
        assert_eq!(wire["model"], "Heltec V3");
        assert_eq!(wire["firmware"], "v1.18.0");
        assert_eq!(wire["battery"], json!({"millivolts": 3_861, "percent": 92}));

        // Another preset: the Radio settings warn.
        let far = RadioInfo {
            settings: crate::radio::RadioSettings {
                frequency_mhz: 869.525,
                bandwidth_khz: 250.0,
                spreading_factor: 11,
                coding_rate: 5,
                tx_power_dbm: 22,
            },
            ..info
        };
        let view = RadioView::new(&StatusRadio {
            radio: RecordedRadio::new(&far),
            connection: Connection::Connected,
            port: None,
            model: None,
            firmware: None,
            battery: None,
        });
        assert_eq!(
            (
                view.frequency_khz,
                view.bandwidth_hz,
                view.spreading_factor,
                view.coding_rate,
                view.connected,
                view.expected_preset
            ),
            (869_525, 250_000, 11, 5, true, false)
        );
    }

    #[test]
    fn the_contacts_count_by_mesh_with_meshcore_always_first() {
        let radio = |key: &str, freq: u32| {
            RecordedRadio::new(&RadioInfo {
                mesh: Mesh::MeshCore,
                public_key: key.repeat(32),
                name: "r".to_owned(),
                settings: crate::radio::RadioSettings {
                    frequency_mhz: f64::from(freq) / 1000.0,
                    ..MOCK_SETTINGS
                },
                firmware: None,
                model: None,
                meshtastic: None,
            })
        };
        // Nobody has a radio yet: MeshCore shows, with none.
        let none = RadioContactsView::new(3, &[], &[], &[]);
        let wire = serde_json::to_value(&none).unwrap();
        assert_eq!(
            wire,
            json!({
                "directContacts": 3,
                "byMesh": [{"mesh": "meshcore", "contacts": 0}],
                "onSeveralMeshes": 0,
                "onExpectedPreset": 0,
                "heard": [],
            })
        );
        let by_mesh = [
            ContactsByMesh {
                mesh: Mesh::MeshCore,
                contacts: vec!["a".to_owned(), "b".to_owned()],
            },
            ContactsByMesh {
                mesh: Mesh::Meshtastic,
                contacts: vec!["b".to_owned(), "c".to_owned()],
            },
        ];
        let heard = [
            HeardContact {
                contact: "b".to_owned(),
                at_ms: 1_795_300_000_000,
                hops: Some(2),
            },
            HeardContact {
                contact: "a".to_owned(),
                at_ms: 1_795_200_000_000,
                hops: None,
            },
        ];
        let some = RadioContactsView::new(
            4,
            &by_mesh,
            &[radio("aa", 869_618), radio("bb", 869_525)],
            &heard,
        );
        assert_eq!(
            serde_json::to_value(&some).unwrap(),
            json!({
                "directContacts": 4,
                "byMesh": [{"mesh": "meshcore", "contacts": 2}, {"mesh": "meshtastic", "contacts": 2}],
                "onSeveralMeshes": 1,
                "onExpectedPreset": 1,
                "heard": [
                    {"accountIdHex": "b", "atMs": 1_795_300_000_000_i64, "hops": 2},
                    {"accountIdHex": "a", "atMs": 1_795_200_000_000_i64, "hops": null},
                ],
            })
        );
    }
}
