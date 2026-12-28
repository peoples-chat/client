// SPDX-License-Identifier: AGPL-3.0-only
// This app's own: White Noise has neither a radio nor calls.
//! Why a command of the radio or of a call was refused. They are here, and not with the radio and the calls, because the
//! error every command answers with names them (`CommandError` in the crate pc-marmot), and that crate names neither.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Why a radio could not be listed, paired or forgotten. The front end has a sentence for each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RadioPairingProblem {
    /// This device has no ports to pair a radio on: an iPhone (Bluetooth there is a task of its own), or a phone without
    /// Bluetooth Low Energy.
    CantPair,
    /// The port is not listed any more.
    PortGone,
    /// The device on the port didn't answer as a MeshCore companion radio over USB.
    NoAnswer,
    /// The port couldn't be opened: another app may hold it.
    PortBusy,
    /// Anything else, such as the store not being written.
    Failed,
    /// Bluetooth is off on this phone.
    BluetoothOff,
    /// The user didn't allow the app to find and connect to nearby devices.
    NoPermission,
    /// The phone didn't pair with the radio: the PIN dialog was cancelled, or the PIN was wrong.
    NotBonded,
    /// The user didn't let the app use the radio on the phone's USB port: the system's USB dialog (#1072).
    UsbRefused,
}

impl std::fmt::Display for RadioPairingProblem {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::CantPair => "this device can't pair a radio",
            Self::PortGone => "the port is gone",
            Self::NoAnswer => "the device on the port didn't answer",
            Self::PortBusy => "the port could not be opened",
            Self::Failed => "the radio could not be paired",
            Self::BluetoothOff => "Bluetooth is off",
            Self::NoPermission => "the app may not use Bluetooth",
            Self::NotBonded => "the phone didn't pair with the radio",
            Self::UsbRefused => "the app may not use the USB device",
        })
    }
}

/// Why a channel's list could not be read, or a message not sent to it. Nothing went on the air.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RadioChannelProblem {
    /// No MeshCore radio is paired, or its link is down.
    NoRadio,
    /// The radio has no channel with that index.
    UnknownChannel,
    /// The text is empty.
    Empty,
    /// The text, with the radio's name in front of it, is longer than one MeshCore message holds.
    TooLong,
    /// The text holds a character the radio can't send.
    InvalidText,
    /// It would take the last hour's airtime over the app's share.
    AirtimeUsed,
    /// The radio refused or didn't answer.
    Failed,
}

impl std::fmt::Display for RadioChannelProblem {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::NoRadio => "no radio is connected",
            Self::UnknownChannel => "the radio has no such channel",
            Self::Empty => "the text is empty",
            Self::TooLong => "the text is too long for a channel message",
            Self::InvalidText => "the text holds a character the radio can't send",
            Self::AirtimeUsed => "the hour's airtime is used",
            Self::Failed => "the radio failed",
        })
    }
}

/// Why a command was refused. Nothing changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CallProblem {
    /// The account is in another call already.
    Busy,
    /// No call with that id, or it has ended.
    NotFound,
    /// The call is not in a state for that: accepting a call that is not ringing here, an answer from the caller, a
    /// second `call.candidates`, and the like.
    WrongState,
    /// No longer sent since the mesh (#1013): every chat can call. Kept for the front end's words.
    NotOneToOne,
    /// The user refused the microphone when the call was placed or taken (Android's dialog, #1050). A call that rings
    /// here keeps ringing.
    NoMicrophone,
    /// A picture of the camera that is not a JPEG, or larger than 1280×720 (`video::I420::from_jpeg`).
    BadPicture,
    /// The group call has `MAX_IN_CALL` people in it already.
    Full,
    /// The system does not let the app record the screen: on macOS it is not allowed under Privacy & Security, Screen &
    /// System Audio Recording (#1068).
    NoScreenAccess,
    /// The screen cannot be shared: not on this device, or the screen or window is gone (#1068).
    ScreenUnavailable,
}
