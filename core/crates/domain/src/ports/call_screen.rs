// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. What the system is told follows Apple's CallKit (CXProvider reports, CXCallEndedReason) and
// Android's self-managed ConnectionService (Connection states, DisconnectCause). See docs/calls.md and
// plugins/call/README.md.
//! The system's side of a call, in two ports. `CallScreen` is what the commands ask at a call: the microphone before
//! one is placed or taken, and the system's settings for recording the screen. `PhoneCallScreen` is a phone's own call
//! screen and call list: what it is told of the calls (`Report`), and what the user does there (`SystemEvent`). What
//! to tell it and what its buttons mean are rules (`calls::system`); `calls::phone` carries them out. A computer has
//! no such screen, and its core is given none.

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use specta::Type;

#[async_trait]
pub trait CallScreen: Send + Sync {
    /// Asks the system for the microphone, where the app has to: Android, the first time with the system's dialog.
    /// Whether it may be used; none where the system asks by itself when the call opens it, and when no answer came.
    async fn ask_microphone(&self) -> Option<bool>;

    /// Opens the system's settings where the app is allowed to record the screen. False where there is no such page.
    fn open_screen_access_settings(&self) -> bool;
}

/// A system that asks for the microphone by itself and has no such settings: a test's, and a computer's but for the
/// settings.
pub struct NoCallScreen;

#[async_trait]
impl CallScreen for NoCallScreen {
    async fn ask_microphone(&self) -> Option<bool> {
        None
    }

    fn open_screen_access_settings(&self) -> bool {
        false
    }
}

/// Where the call's sound goes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AudioRoute {
    /// The phone at the ear, or a computer's own speaker.
    #[default]
    Earpiece,
    Speaker,
    Bluetooth,
    /// A headset on a cable.
    Wired,
}

/// Why a call left the system's screen, in the system's words. CallKit has no word for an end on this phone: that is the
/// system's own end action, or `RemoteEnded`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EndReason {
    RemoteEnded,
    /// It rang out.
    Unanswered,
    Failed,
    AnsweredElsewhere,
    DeclinedElsewhere,
}

/// What the system is told about a call.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Report {
    /// It rings here: the system's incoming call screen (on a locked phone too), and its ringing.
    Incoming {
        call_id: String,
        /// The other person's name, as the system shows it.
        caller: String,
        video: bool,
    },
    /// This side rings the other: the system's call list holds the call, so that another call does not take the audio.
    Outgoing {
        call_id: String,
        callee: String,
        video: bool,
    },
    /// The call that rang here was taken in the app.
    Answered {
        call_id: String,
    },
    /// The other side took this side's call: the media is on its way.
    Connecting {
        call_id: String,
    },
    /// The media is up: the system's timer runs.
    Connected {
        call_id: String,
    },
    Ended {
        call_id: String,
        reason: EndReason,
    },
    /// The microphone, as the app has it.
    Muted {
        call_id: String,
        muted: bool,
    },
    /// The loudspeaker on, or back to the earpiece (or the headset, when one is connected).
    Speaker {
        call_id: String,
        speaker: bool,
    },
}

impl Report {
    pub fn call_id(&self) -> &str {
        match self {
            Report::Incoming { call_id, .. }
            | Report::Outgoing { call_id, .. }
            | Report::Answered { call_id }
            | Report::Connecting { call_id }
            | Report::Connected { call_id }
            | Report::Ended { call_id, .. }
            | Report::Muted { call_id, .. }
            | Report::Speaker { call_id, .. } => call_id,
        }
    }
}

/// What the user did on the system's screen (or a headset's button), or what changed there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SystemEvent {
    /// Answer, on the system's incoming call screen.
    Answer { call_id: String },
    /// Decline or End: the system's screen, a headset's button, or the system ending the call (another call taken).
    End { call_id: String },
    /// Mute on the system's screen.
    Muted { call_id: String, muted: bool },
    /// The sound went elsewhere: the user chose it, or a headset came or went.
    Route { call_id: String, route: AudioRoute },
}

/// Why the system did not do what a report told it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportError {
    /// The system would not take the call: Do Not Disturb, a blocked caller, or another call it holds. The app rings
    /// alone.
    Refused,
    /// The phone did not answer as agreed.
    Failed,
}

/// Who is told what the user does on the system's screen.
pub type HeardOnScreen = Box<dyn Fn(SystemEvent) + Send + Sync>;

/// A phone's own call screen and call list.
#[async_trait]
pub trait PhoneCallScreen: Send + Sync {
    /// Tells the system. `Refused` when it would not take a call.
    async fn report(&self, report: Report) -> Result<(), ReportError>;

    /// Sends what the user does on the system's screen to `heard` from now on, from any thread. False when the system
    /// does not listen: its buttons do nothing then, and it is still told of the calls.
    async fn listen(&self, heard: HeardOnScreen) -> bool;
}

/// A scripted phone, for tests.
#[cfg(any(test, feature = "test-support"))]
pub mod testing {
    use std::sync::{Mutex, PoisonError};

    use super::*;

    /// As it is made: it takes every call, and nobody listens to it yet.
    #[derive(Default)]
    pub struct Scripted {
        /// It takes no call: Do Not Disturb.
        pub refuses: Mutex<bool>,
        /// What it was told, in that order.
        pub told: Mutex<Vec<Report>>,
        /// Who listens: see `tell`.
        pub heard: Mutex<Option<HeardOnScreen>>,
    }

    impl Scripted {
        pub fn told(&self) -> Vec<Report> {
            self.told
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone()
        }

        /// The user does something on the system's screen. False when nobody listens yet.
        pub fn tell(&self, event: SystemEvent) -> bool {
            let heard = self.heard.lock().unwrap_or_else(PoisonError::into_inner);
            heard.as_ref().is_some_and(|heard| {
                heard(event);
                true
            })
        }
    }

    #[async_trait]
    impl PhoneCallScreen for Scripted {
        async fn report(&self, report: Report) -> Result<(), ReportError> {
            let call = matches!(report, Report::Incoming { .. } | Report::Outgoing { .. });
            self.told
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(report);
            if call && *self.refuses.lock().unwrap_or_else(PoisonError::into_inner) {
                return Err(ReportError::Refused);
            }
            Ok(())
        }

        async fn listen(&self, heard: HeardOnScreen) -> bool {
            *self.heard.lock().unwrap_or_else(PoisonError::into_inner) = Some(heard);
            true
        }
    }
}
