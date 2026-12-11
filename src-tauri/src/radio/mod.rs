// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/radio/mod.rs. Brian allowed taking the radio code
// from main (2026-12-03). White Noise has no radio.
//! Radio transports: the meshes the app talks to through a paired radio. See docs/radio.md.
//!
//! Each mesh is a separate transport behind [`Radio`]. Radios of different meshes can't talk to
//! each other, and a radio runs one mesh at a time, so a user with two meshes pairs two radios.
//! MeshCore comes first ([`MeshCoreRadio`], through meshcore-rs); Meshtastic follows later.
//! [`MockMesh`] puts mock radios behind the same interface, for tests and for interface work
//! without hardware.
//!
//! Connecting is specific to a mesh and a link (USB serial, Bluetooth), so each implementation
//! has its own constructors; everything after that goes through [`Radio`]. [`RadioPorts`] finds
//! and opens radios plugged in over USB, for pairing. Public keys are hex strings.
//!
//! Nothing here changes a radio's firmware. The app reads its frequency, preset and power, and writes
//! the radio's contacts; it changes the settings only when the person asks ([`Radio::set_settings`],
//! [`settings`], #486).
//!
//! What travels over a radio is a packet of [`format`] v0, sealed with the sender's radio key ([`keys`]). The
//! [`RadioStore`] keeps the keys, their counters and the messages that travelled by radio, encrypted, in the account's
//! folder; the [`RadioInbox`] decides which packets to accept. The keys travel in each member's [`RadioRecord`] in the
//! direct chat's state, which [`RadioRecords`] writes and reads.

pub mod airtime;
pub(crate) mod background;
pub mod ble;
#[cfg(test)]
mod ble_tests;
pub mod cable;
#[cfg(test)]
mod cable_tests;
#[cfg(test)]
mod collect_tests;
#[cfg(test)]
mod fake_state;
pub mod format;
mod inbox;
mod keys;
mod meshcore;
mod mock;
pub mod notice;
#[cfg(test)]
mod on_air_tests;
pub mod overlay;
mod path;
mod ports;
pub mod radio_log;
mod reach;
mod record;
mod records;
pub(crate) mod scope;
pub mod settings;
pub mod settings_view;
mod store;
pub mod view;

use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::broadcast;

pub use self::inbox::{
    ChatKeys, InboxKey, REPLAY_WINDOW, RadioInbox, ReceiveError, ReceivedText, Refusal,
    receive_text_message,
};
pub use self::keys::{RADIO_KEY_BYTES, RadioKey, new_radio_key, radio_key_from_hex};
pub use self::meshcore::{MAX_TEXT_BYTES, MeshCoreRadio, OwnedLink};
pub use self::mock::{
    MOCK_SETTINGS, MockMesh, MockPorts, MockRadio, PUBLIC_CHANNEL, SettingsAnswer,
};
pub use self::path::{
    ApplyOutcome, ApplyProblem, Battery, CONFIRM_MARGIN, Carrying, ChatReach, Connection,
    ContactInRange, HEARD_RECENTLY_MS, HeardContact, InRange, KnownMessage, OUT_OF_RANGE_AFTER_MS,
    RADIO_RETRIES, REACH_REFRESH, RadioChannelProblem, RadioPairingProblem, RadioPath, RadioStatus,
    RadioUpdate, RelaysBack, SendPath, StatusRadio, TextReceived, came_within_range, follow_relays,
};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use self::ports::SerialPorts;
pub use self::ports::{ComputerPorts, Port, PortLink, RadioPorts};
pub use self::reach::{DOWN_AFTER, RadioIssue, Reach, Reachability, Route, radio_reach, route};
pub use self::record::{
    MeshAddress, RADIO_COMPONENT_ID, RADIO_RECORD_VERSION, RadioRecord, RecordedRadio,
    decode_component, encode_component, radio_component_id,
};
pub use self::records::{
    ChatState, ChatStateError, ContactsByMesh, MdkChatState, RECORD_REFRESH, RadioRecords,
    chat_to_sync, follow,
};
pub use self::store::{
    AIRTIME_WINDOW_MS, AccountSecret, Arrival, CHANNEL_HISTORY, ChannelMessage, ContactKey,
    ContactRadio, KEEP_TRANSMISSIONS_MS, LoadedContact, Members, OLD_KEY_GRACE_MS, OwnKey,
    OwnRecord, Pairing, RadioMessage, RadioStore, STORE_FILE, SendingKey, StoreError, Transmission,
    TransmissionReason, account_secret,
};

/// How many events a listener may fall behind before it misses some.
const EVENT_BUFFER: usize = 256;

/// A mesh network that a radio runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum Mesh {
    MeshCore,
    /// No real radio of this mesh can be used yet, and none sends. Its records are written,
    /// kept and picked by mesh.
    Meshtastic,
}

impl Mesh {
    /// The mesh called `name` in a record, if the app knows it.
    pub fn from_name(name: &str) -> Option<Self> {
        [Self::MeshCore, Self::Meshtastic]
            .into_iter()
            .find(|mesh| mesh.name() == name)
    }

    /// The mesh's name in the records two apps exchange.
    pub fn name(self) -> &'static str {
        match self {
            Self::MeshCore => "meshcore",
            Self::Meshtastic => "meshtastic",
        }
    }
}

/// The radio's identity and settings, as it reports them.
#[derive(Clone, Debug, PartialEq)]
pub struct RadioInfo {
    pub mesh: Mesh,
    /// The radio's public key, in hex: its address on the mesh.
    pub public_key: String,
    /// The name the radio announces.
    pub name: String,
    pub settings: RadioSettings,
    /// The firmware version, such as `v1.18.0`, when the radio tells.
    pub firmware: Option<String>,
    /// The hardware model, when the radio tells.
    pub model: Option<String>,
    /// What only a Meshtastic radio has.
    pub meshtastic: Option<MeshtasticInfo>,
}

/// A Meshtastic node's number, and the names its LoRa settings go by, as in Meshtastic's
/// protobufs (`NodeInfo.num`, `Config.LoRaConfig`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MeshtasticInfo {
    pub node_num: u32,
    /// The modem preset, such as `LONG_FAST`.
    pub preset: Option<String>,
    /// The region, such as `EU_868`.
    pub region: Option<String>,
}

/// LoRa settings. Radios hear each other only with the same frequency, bandwidth, spreading
/// factor and coding rate: together, the region and preset.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RadioSettings {
    pub frequency_mhz: f64,
    pub bandwidth_khz: f64,
    pub spreading_factor: u8,
    pub coding_rate: u8,
    pub tx_power_dbm: u8,
}

/// What a contact on the mesh is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContactKind {
    /// A person's radio.
    Chat,
    Repeater,
    Room,
    Sensor,
    Other(u8),
}

/// A contact the radio knows. The radio holds only a working set; the phone holds the rest.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RadioContact {
    /// The contact's public key, in hex.
    pub public_key: String,
    pub name: String,
    pub kind: ContactKind,
    /// When the contact last announced itself, by its own clock, in seconds since the Unix epoch.
    pub last_heard: Option<u64>,
    /// The route the radio knows to it: how many repeaters a message passes on the way, 0 for a contact in direct
    /// range. None without a route: messages flood the mesh.
    pub hops: Option<u8>,
}

/// A text message that the radio has sent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sent {
    /// The code that [`RadioEvent::Delivered`] carries when the other radio confirms it, in hex.
    pub ack: String,
    /// How long the confirmation may take, as the radio estimates it.
    pub timeout: Duration,
}

/// Something the radio reports.
#[derive(Clone, Debug, PartialEq)]
pub enum RadioEvent {
    /// A contact sent a text message.
    TextReceived {
        /// The first six bytes of the sender's public key, in hex: what the mesh carries.
        from_prefix: String,
        /// The sender's full public key, when the radio knows the sender.
        from: Option<String>,
        text: String,
        /// When the sender sent it, by the sender's clock, in milliseconds since the Unix epoch.
        sent_at: u64,
        /// Signal-to-noise ratio of the last hop, in dB, when the radio tells.
        snr: Option<f32>,
        /// How many repeaters passed it on, 0 from a radio in direct range: the path a flooded packet collected on its
        /// way. None when the radio doesn't tell, as for a packet sent along a known route, which uses its path up.
        hops: Option<u8>,
    },
    /// The other radio confirmed a message: the [`Sent::ack`] it was sent with.
    Delivered { ack: String },
    /// The radio heard a contact announce itself.
    ContactHeard { public_key: String },
    /// The radio's battery, as a link check read it (command 20): sent with the first answer and whenever the level
    /// moves by a whole per cent, so that a voltage that wavers by a millivolt doesn't make the screens read again.
    Battery {
        /// The battery's voltage, in millivolts.
        millivolts: u16,
        /// meshcore-rs's estimate from the voltage: 3.0 V is empty, 3.93 V full.
        percent: u8,
    },
    /// The radio learned a new route to a contact it holds, or lost one: [`Radio::hops`] tells the new one.
    RouteChanged { public_key: String },
    /// A message on one of the radio's channels (#509): plain MeshCore group text, which anyone with the channel's key
    /// reads. Not Marmot, and nothing of it goes to the relays or into MDK.
    ChannelTextReceived {
        /// The channel's index on this radio ([`RadioChannel::index`]).
        channel: u8,
        /// As the radio gives it: MeshCore puts the sender's name in front, `Name: text` ([`channel_sender`]).
        text: String,
        /// When the sender sent it, by the sender's clock, in milliseconds since the Unix epoch.
        sent_at: u64,
        /// Signal-to-noise ratio of the last hop, in dB, when the radio tells.
        snr: Option<f32>,
        /// How many repeaters passed it on, as for [`RadioEvent::TextReceived`].
        hops: Option<u8>,
    },
    /// The link to the radio ended.
    Disconnected,
}

/// Why a radio command failed.
#[derive(Debug, thiserror::Error)]
pub enum RadioError {
    #[error("the radio is not connected")]
    NotConnected,
    #[error("the radio doesn't know the contact {0}")]
    UnknownContact(String),
    #[error("the radio has no channel {0}")]
    UnknownChannel(u8),
    #[error("the radio didn't answer in time")]
    Timeout,
    #[error("the radio refused: {0}")]
    Refused(String),
    #[error("the text is longer than the {max} bytes a radio message holds")]
    TooLong { max: usize },
    #[error("the text holds a character the radio can't send")]
    InvalidText,
    #[error("{0}")]
    Link(String),
    /// Bluetooth refused before the radio could answer.
    #[error("{0}")]
    Bluetooth(ble::BluetoothProblem),
    /// The user didn't let the app use the radio on the phone's USB port (#1072).
    #[error("the app may not use the USB device")]
    UsbRefused,
}

/// A connected radio of one mesh.
#[async_trait]
pub trait Radio: Send + Sync {
    fn mesh(&self) -> Mesh;

    /// The radio's identity and settings.
    async fn info(&self) -> Result<RadioInfo, RadioError>;

    /// The contacts the radio holds.
    async fn contacts(&self) -> Result<Vec<RadioContact>, RadioError>;

    /// The [`RadioContact::hops`] of the contact with the public key `public_key` (hex), as the radio last told it,
    /// without asking it again. None also for a contact the radio doesn't hold.
    fn hops(&self, public_key: &str) -> Option<u8>;

    /// Puts the person's radio with the public key `public_key` (hex) into the radio's contacts
    /// under `name` ([`contact_name`] of it), so that the radio can send to it and read what it
    /// sends, without having heard it announce itself. A new contact has no route yet. One
    /// the radio holds already is renamed, and keeps its route. Nothing goes on the air.
    async fn set_contact(&self, public_key: &str, name: &str) -> Result<(), RadioError>;

    /// Takes the contact with the public key `public_key` (hex) off the radio. Nothing happens
    /// for one the radio doesn't hold.
    async fn remove_contact(&self, public_key: &str) -> Result<(), RadioError>;

    /// Sends `text` to the contact `to` (a public key in hex). Returns once the radio has sent
    /// it; [`RadioEvent::Delivered`] follows if the other radio confirms it.
    async fn send_text(&self, to: &str, text: &str) -> Result<Sent, RadioError>;

    /// Follows the radio's events from now on. Messages that waited on the radio for the app go
    /// to the first listener.
    fn events(&self) -> broadcast::Receiver<RadioEvent>;

    /// Ends the link to the radio. Emits [`RadioEvent::Disconnected`].
    async fn disconnect(&self) -> Result<(), RadioError>;

    /// Sets the radio's frequency, bandwidth, spreading factor, coding rate and transmit power to `settings`. Only when
    /// the person asked for it ([`RadioPath::apply_settings`]); [`Radio::info`] reads back what the radio took. A radio
    /// whose settings the app can't change refuses.
    async fn set_settings(&self, _settings: &RadioSettings) -> Result<(), RadioError> {
        Err(RadioError::Refused(
            "the app can't change this radio's settings".to_owned(),
        ))
    }

    /// The channels set up on the radio, by index (#509). Only reads them: the app never adds, removes or re-keys one. A
    /// radio without channels has none.
    async fn channels(&self) -> Result<Vec<RadioChannel>, RadioError> {
        Ok(Vec::new())
    }

    /// Sends `text` to everyone on the radio's channel `channel`. The radio puts its own name in front, as MeshCore does
    /// (`Name: text`), and nobody confirms it. Returns once the radio has sent it.
    async fn send_channel_text(&self, channel: u8, _text: &str) -> Result<(), RadioError> {
        Err(RadioError::UnknownChannel(channel))
    }
}

/// A channel set up on a radio: a name and a shared key, the key never leaving the radio. The best known is MeshCore's
/// "Public", whose key is well known.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RadioChannel {
    /// Its slot on the radio, from 0.
    pub index: u8,
    pub name: String,
}

/// The sender's name and the text of a channel message as the radio gives it: MeshCore sends `Name: text`. None for the
/// name when the text holds no `": "`, as from an app that sends without one.
pub fn channel_sender(text: &str) -> (Option<&str>, &str) {
    match text.split_once(": ") {
        Some((name, rest)) if !name.is_empty() => (Some(name), rest),
        _ => (None, text),
    }
}

/// The most text a channel message from a radio called `radio_name` holds, in bytes: MeshCore puts `Name: ` in front, and
/// the whole fits in [`MAX_TEXT_BYTES`] (firmware v1.18.0 cuts what doesn't).
pub fn channel_text_limit(radio_name: &str) -> usize {
    MAX_TEXT_BYTES.saturating_sub(radio_name.len() + 2)
}

/// The longest name a radio's contact holds, in bytes of UTF-8: MeshCore keeps 32, the last of
/// them the NUL that ends the name.
const MAX_CONTACT_NAME_BYTES: usize = 31;

/// `name` as a radio holds it for a contact: without control characters, and cut to fit between
/// two characters.
pub fn contact_name(name: &str) -> String {
    let mut held = String::new();
    for character in name.chars().filter(|character| !character.is_control()) {
        if held.len() + character.len_utf8() > MAX_CONTACT_NAME_BYTES {
            break;
        }
        held.push(character);
    }
    held
}

/// The first six bytes of a public key, in hex: how MeshCore names a message's sender.
pub(crate) fn key_prefix(public_key_hex: &str) -> String {
    public_key_hex.chars().take(12).collect()
}

/// Checks that `text` fits in one radio message.
pub(crate) fn check_text(text: &str) -> Result<(), RadioError> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(RadioError::TooLong {
            max: MAX_TEXT_BYTES,
        });
    }
    // The radio ends the text at a NUL byte.
    if text.contains('\0') {
        return Err(RadioError::InvalidText);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_contact_name_is_cut_between_characters_and_loses_control_characters() {
        assert_eq!(contact_name("Bea\n's radio"), "Bea's radio");
        // 30 bytes, then a character of two that would make 32.
        let name = format!("{}ø and more", "x".repeat(30));
        assert_eq!(contact_name(&name), "x".repeat(30));
        assert_eq!(contact_name(&"y".repeat(40)).len(), MAX_CONTACT_NAME_BYTES);
    }

    #[test]
    fn meshes_go_by_their_record_names() {
        for mesh in [Mesh::MeshCore, Mesh::Meshtastic] {
            assert_eq!(Mesh::from_name(mesh.name()), Some(mesh));
        }
        assert_eq!(Mesh::from_name("reticulum"), None);
    }

    #[test]
    fn text_must_fit_one_message_and_hold_no_nul() {
        assert!(check_text(&"x".repeat(MAX_TEXT_BYTES)).is_ok());
        assert!(matches!(
            check_text(&"x".repeat(MAX_TEXT_BYTES + 1)),
            Err(RadioError::TooLong {
                max: MAX_TEXT_BYTES
            })
        ));
        assert!(matches!(check_text("a\0b"), Err(RadioError::InvalidText)));
    }
}
