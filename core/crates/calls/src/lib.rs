// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs and crates/pika-marmot-runtime/src/message.rs
// (kind 10 is a call signal, never a chat row). White Noise has no calls.
//! Calls without an account: the signals (`signal`), the state machine (`machine`), what a call leaves in its chat
//! (`line`, `missed`), the media engine's traits and how two ends connect (`media`, `sdp`, `video`, `screen`), and
//! Google's libwebrtc with the feature `calls-media` (`webrtc`). No MDK and no Tauri: the app sends the signals as
//! Marmot application messages and hears them (its `calls` module). The protocol is docs/calls.md.

#[cfg(all(target_os = "android", feature = "calls-media"))]
pub mod android;
#[cfg(any(test, all(target_os = "android", feature = "calls-media")))]
mod engine_start;
pub mod fake_media;
pub mod line;
pub mod machine;
pub mod media;
pub mod missed;
pub mod screen;
#[cfg(all(feature = "calls-media", target_os = "macos"))]
mod screen_mac;
pub mod sdp;
pub mod signal;
pub mod video;
#[cfg(feature = "calls-media")]
pub mod webrtc;

use pc_wire::redact;
use serde::{Deserialize, Serialize};
use specta::Type;

pub use machine::{
    Call, CallDirection, CallProblem, CallState, MediaState, Participant, RemoteMedia,
};
pub use media::{MediaEngine, MediaSession, MediaStats};
pub use signal::Candidate;

use signal::Body;

/// The stack of the threads the engine and the screen capture start: the app's, for every thread it makes
/// (`executor::STACK_SIZE` there, which says why). A test in the app holds the two to the same number.
pub const STACK_SIZE: usize = if cfg!(debug_assertions) {
    16 * 1024 * 1024
} else {
    4 * 1024 * 1024
};

/// Whether a message of this kind is a call signal: Pika's `classify_message` takes every kind 10 for one. Such messages
/// are never rows of a chat, nor its preview, nor unread.
pub fn is_call_signal(kind: u64) -> bool {
    kind == u64::from(signal::KIND)
}

/// What this side sends one of the others for the media: its offer or answer once gathering is complete, with every
/// candidate found, and then at most once more the candidates found late. No trickle per candidate. `to` is the account
/// it is for; in a call of two it may be left out.
#[derive(Clone, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CallSignal {
    /// From the one of a pair who joined first, once the other joined.
    Offer {
        #[serde(default)]
        to: Option<String>,
        sdp: String,
        candidates: Vec<Candidate>,
    },
    /// From the other one, after the offer.
    Answer {
        #[serde(default)]
        to: Option<String>,
        sdp: String,
        candidates: Vec<Candidate>,
    },
    Candidates {
        #[serde(default)]
        to: Option<String>,
        candidates: Vec<Candidate>,
    },
}
redact!(CallSignal);

impl From<CallSignal> for Body {
    fn from(value: CallSignal) -> Self {
        match value {
            CallSignal::Offer {
                to,
                sdp,
                candidates,
            } => Body::Offer {
                to,
                sdp,
                candidates,
            },
            CallSignal::Answer {
                to,
                sdp,
                candidates,
            } => Body::Answer {
                to,
                sdp,
                candidates,
            },
            CallSignal::Candidates { to, candidates } => Body::Candidates { to, candidates },
        }
    }
}

/// The account's calls as they now are: the live one, and those that ended in the last minute with why.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallList {
    pub calls: Vec<Call>,
    /// What this device shares of its screen, and in which call; `null` while it shares nothing (#1068). It stops by
    /// itself when the call ends or the window it shows is closed.
    pub screen: Option<screen::ScreenShare>,
}
redact!(CallList);
