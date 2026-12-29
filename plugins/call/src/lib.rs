// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls, and Pika's call screens are its own (docs/calls.md). What the system is told follows Apple's
// CallKit (CXProvider, CXCallController) and Android's self-managed ConnectionService; see README.md.
//! The phone's own side of a call: the system's call screen and call list (CallKit on iOS, a self-managed
//! ConnectionService on Android), the call's audio session, and where the sound goes (earpiece, loudspeaker, a Bluetooth
//! or wired headset). See README.md.
//!
//! The page has no command here: the back end reports each call (`core/crates/domain/src/calls/system.rs`) and hears
//! what the user did on the system's screen. On a computer everything answers `Unsupported`.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, TauriPlugin},
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_call);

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
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EndReason {
    RemoteEnded,
    /// It rang out.
    Unanswered,
    Failed,
    AnsweredElsewhere,
    DeclinedElsewhere,
}

/// What the back end tells the system about a call.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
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

    /// The native command that takes it.
    pub fn command(&self) -> &'static str {
        match self {
            Report::Incoming { .. } => "reportIncoming",
            Report::Outgoing { .. } => "reportOutgoing",
            Report::Answered { .. } => "reportAnswered",
            Report::Connecting { .. } => "reportConnecting",
            Report::Connected { .. } => "reportConnected",
            Report::Ended { .. } => "reportEnded",
            Report::Muted { .. } => "setMuted",
            Report::Speaker { .. } => "setSpeaker",
        }
    }
}

/// What the user did on the system's screen (or a headset's button), or what changed there.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("only phones have a system call screen")]
    Unsupported,
    /// The system would not take the call: Do Not Disturb, a blocked caller, or another call it holds. The app rings alone.
    #[error("the system refused the call")]
    Refused,
    /// The native side did not answer as agreed. Its text is dropped.
    #[error("the native call plugin failed")]
    Native,
}

/// The native side.
pub struct SystemCall<R: Runtime> {
    #[cfg(mobile)]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(mobile))]
    handle: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Clone for SystemCall<R> {
    fn clone(&self) -> Self {
        Self {
            handle: self.handle.clone(),
        }
    }
}

#[cfg(mobile)]
impl<R: Runtime> SystemCall<R> {
    /// Sends what the user does on the system's screen to `on_event` from now on.
    pub async fn listen(
        &self,
        on_event: impl Fn(SystemEvent) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        #[derive(Serialize)]
        struct Args {
            events: tauri::ipc::Channel<serde::de::IgnoredAny>,
        }
        // The plugin API's channels carry what the native side sends as JSON text.
        let events = tauri::ipc::Channel::new(move |body| {
            if let Ok(event) = body.deserialize::<SystemEvent>() {
                on_event(event);
            }
            Ok(())
        });
        self.handle
            .run_mobile_plugin_async::<()>("listen", Args { events })
            .await
            .map_err(|_| Error::Native)
    }

    /// Tells the system. `Refused` when it would not take a call.
    pub async fn report(&self, report: &Report) -> Result<(), Error> {
        #[derive(Deserialize)]
        struct Answer {
            #[serde(default = "taken")]
            taken: bool,
        }
        fn taken() -> bool {
            true
        }
        let answer: Answer = self
            .handle
            .run_mobile_plugin_async(report.command(), report)
            .await
            .map_err(|_| Error::Native)?;
        if answer.taken {
            Ok(())
        } else {
            Err(Error::Refused)
        }
    }
}

/// A computer: the app's own screen is the call screen, and the sound goes where the system's settings say.
#[cfg(not(mobile))]
impl<R: Runtime> SystemCall<R> {
    pub async fn listen(
        &self,
        _on_event: impl Fn(SystemEvent) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        Err(Error::Unsupported)
    }

    pub async fn report(&self, _report: &Report) -> Result<(), Error> {
        Err(Error::Unsupported)
    }
}

pub trait SystemCallExt<R: Runtime> {
    fn system_call(&self) -> SystemCall<R>;
}

impl<R: Runtime> SystemCallExt<R> for AppHandle<R> {
    fn system_call(&self) -> SystemCall<R> {
        self.state::<SystemCall<R>>().inner().clone()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("call")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let handle = _api.register_android_plugin("chat.peoples.call", "CallPlugin")?;
            #[cfg(target_os = "ios")]
            let handle = _api.register_ios_plugin(init_plugin_call)?;
            #[cfg(not(mobile))]
            let handle = std::marker::PhantomData;
            app.manage(SystemCall::<R> { handle });
            Ok(())
        })
        .build()
}
