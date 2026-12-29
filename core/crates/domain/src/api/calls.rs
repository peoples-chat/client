// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs (handle_start_call_action, handle_accept_call_action,
// handle_reject_call_action, handle_end_call_action) and the call state Pika's apps follow. White Noise has no calls.
//! Calls of the active account. Every command names the scope it is for. See docs/calls.md.

use crate::{
    Core,
    calls::{self, CallChanges, CallLogChanges, CallPictures, CallProblem},
    error::CommandError,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::Opening,
};
pub use crate::{
    api::Sink,
    calls::{
        Call, CallList, CallLogRevision, CallPicture, CallSignal,
        history::{CallLogPage, CallLogQuery},
        screen::{ScreenShare, ScreenSource},
    },
    ipc::U64Text,
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ calls as calls_api;
    /// Whether this build can make calls: false where it has no media engine (a build without the feature `calls-media`,
    /// or Android before the activity started the engine), so that the app shows no call buttons there (#997, #1050).
    fn calls_available(core) -> bool;

    /// Rings the other person of a direct chat: `Call` with `problem` `busy` while another call is live, `notOneToOne` in a
    /// chat of more or fewer than two people, `noMicrophone` when the user refused the microphone. Answers with the call,
    /// `offering`, once the invite was published.
    async fn start_call(core, scope_id: U64Text, group_id_hex: String, video: bool) -> Result<Call, OpenError>;

    /// Takes a call that rings here (`wrongState` otherwise; `noMicrophone` when the user refused the microphone, and the
    /// call keeps ringing). It is `connecting` once the accept was published.
    async fn accept_call(core, scope_id: U64Text, call_id: String) -> Result<(), OpenError>;

    /// Declines a call that rings here: it ends at once, and the caller hears `declined`.
    async fn decline_call(core, scope_id: U64Text, call_id: String) -> Result<(), OpenError>;

    /// Hangs up a live call, ringing or not: it ends at once, and the other side hears `user_hangup`.
    async fn end_call(core, scope_id: U64Text, call_id: String) -> Result<(), OpenError>;

    /// "Ring again" in a group call's "Add people" (#1067): the chat's members who are not in the call ring again, under the
    /// same call. `Call` with `wrongState` unless this account is in a group call that a member is not in, `full` when four
    /// are in it, `notFound` for a call that is over.
    async fn ring_again(core, scope_id: U64Text, call_id: String) -> Result<(), OpenError>;

    /// Sends this side's offer (the caller) or answer (the callee) of an accepted call, each with every candidate gathered,
    /// and then at most once the candidates found late.
    async fn send_call_signal(core, scope_id: U64Text, call_id: String, signal: CallSignal) -> Result<(), OpenError>;

    /// Turns the microphone of a live call off (the other side hears silence) or on again: `Call` with `notFound` for a call
    /// that is over.
    async fn set_call_muted(core, scope_id: U64Text, call_id: String, muted: bool) -> Result<(), OpenError>;

    /// Puts the sound of a live call on the loudspeaker, or back to the earpiece (or the headset, when one is connected):
    /// `Call` with `notFound` for a call that is over. A phone's call screen answers with `callAudioChanged`; a computer's
    /// sound goes where its settings say, so nothing changes there.
    async fn set_call_speaker(core, scope_id: U64Text, call_id: String, speaker: bool) -> Result<(), OpenError>;

    /// Turns the camera of a live call on (the pictures `sendCallPicture` sends go to the other side) or off (nothing goes);
    /// every call starts with it off. No new offer and answer are needed. `Call` with `notFound` for a call that is over.
    async fn set_call_camera(core, scope_id: U64Text, call_id: String, on: bool) -> Result<(), OpenError>;

    /// Sends a picture of the camera in a live call: a JPEG of at most 1280×720, in base64, as the web view took it. It
    /// goes while the camera is on (`setCallCamera`) and the call is connected. `Call` with `notFound` for a call that is
    /// over, `badPicture` for what is not such a JPEG.
    async fn send_call_picture(core, scope_id: U64Text, call_id: String, jpeg_base64: String) -> Result<(), OpenError>;

    /// The others' cameras in the call `call_id`, followed: the latest picture of each, at most 15 a second each, as a JPEG
    /// that names whose it is. Nothing comes while their cameras are off. The snapshot is always `null`.
    async fn open_call_pictures(core, scope_id: U64Text, call_id: String, channel: Sink<Option<CallPicture>>)
        -> Result<OpenedSubscription<Option<CallPicture>>, OpenError>;

    /// The account's calls, followed: the live one and those that ended in the last minute, with what the other side sent
    /// for the media. Each update is the whole list.
    async fn open_call_changes(core, scope_id: U64Text, channel: Sink<CallList>)
        -> Result<OpenedSubscription<CallList>, OpenError>;

    /// A page of the call log: the account's calls of every chat, or of one (`groupIdHex`), the newest first, read from the
    /// call signals MDK keeps. `missedOnly` keeps the missed ones; `after` is the `next` of the page before.
    async fn call_log(core, scope_id: U64Text, query: CallLogQuery) -> Result<CallLogPage, OpenError>;

    /// The call log's changes: an update whenever a call signal was stored, sent from here or received; then read the pages
    /// again with `callLog`.
    async fn open_call_log_changes(core, scope_id: U64Text, channel: Sink<CallLogRevision>)
        -> Result<OpenedSubscription<CallLogRevision>, OpenError>;

    /// Whether this device can share its screen in a call: a Mac with the media engine (#1068). Phones cannot; Windows and
    /// Linux wait for their engine (P5).
    fn screen_share_available(core) -> bool;

    /// The screens and windows the picker offers, the screens first. `Call` with `noScreenAccess` when the system does not let
    /// the app record the screen (macOS asks the first time and lists the app in System Settings), `screenUnavailable` on a
    /// device that cannot share its screen.
    async fn call_screen_sources(core, scope_id: U64Text) -> Result<Vec<ScreenSource>, OpenError>;

    /// Shares a screen or window of `callScreenSources` in a call that was taken: its pictures go on the call's video track in
    /// place of the camera's, and the list's `screen` says so until it stops (by `stopCallScreen`, the end of the call, or the
    /// window going away). `Call` with `notFound`, `wrongState` (still ringing), `noScreenAccess` or `screenUnavailable`.
    async fn share_call_screen(core, scope_id: U64Text, call_id: String, source_id: String)
        -> Result<ScreenShare, OpenError>;

    /// Stops sharing the screen in a live call; the camera's pictures go again if it is on. `Call` with `notFound` for a call
    /// that is over.
    async fn stop_call_screen(core, scope_id: U64Text, call_id: String) -> Result<(), OpenError>;

    /// Opens the system's settings where the app is allowed to record the screen: on macOS, Privacy & Security, Screen &
    /// System Audio Recording. Whether it opened; false where there is no such page.
    fn open_screen_access_settings(core) -> bool;
}

/// The calls of the account of the scope, started on first use.
pub fn service(
    scope_id: U64Text,
    runtime: &AppRuntime,
    session: &SessionState,
) -> Result<std::sync::Arc<calls::CallService>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    Ok(calls::service(&scope, runtime))
}

/// Whether a call may be placed or taken after the microphone was asked for: not when the user refused it. A system that
/// asks by itself, or a phone whose answer did not come (both none), leaves it to the call's audio, which fails the
/// call as it connects when the microphone is still missing (pc-calls' engine_start.rs).
pub fn microphone_allows(answer: Option<bool>) -> Result<(), OpenError> {
    match answer {
        Some(false) => Err(OpenError::Command(CommandError::Call {
            problem: CallProblem::NoMicrophone,
        })),
        Some(true) | None => Ok(()),
    }
}

pub async fn start_call(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    video: bool,
) -> Result<Call, OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    // Asked at a call, on Android the first time with the system's dialog (#1050).
    microphone_allows(core.call_screen().ask_microphone().await)?;
    calls.start_call(&group_id_hex, video).await
}

pub async fn accept_call(core: &Core, scope_id: U64Text, call_id: String) -> Result<(), OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    microphone_allows(core.call_screen().ask_microphone().await)?;
    calls.accept_call(&call_id).await
}

pub async fn set_call_speaker(
    core: &Core,
    scope_id: U64Text,
    call_id: String,
    speaker: bool,
) -> Result<(), OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    if !calls.is_live(&call_id) {
        return Err(OpenError::Command(CommandError::Call {
            problem: CallProblem::NotFound,
        }));
    }
    core.phone_calls().set_speaker(&call_id, speaker);
    Ok(())
}

pub fn open_screen_access_settings(core: &Core) -> bool {
    core.call_screen().open_screen_access_settings()
}

pub async fn decline_call(
    core: &Core,
    scope_id: U64Text,
    call_id: String,
) -> Result<(), OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    calls.decline_call(&call_id).await
}

pub async fn end_call(core: &Core, scope_id: U64Text, call_id: String) -> Result<(), OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    calls.end_call(&call_id).await
}

pub async fn ring_again(core: &Core, scope_id: U64Text, call_id: String) -> Result<(), OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    calls.ring_again(&call_id).await
}

pub async fn send_call_signal(
    core: &Core,
    scope_id: U64Text,
    call_id: String,
    signal: CallSignal,
) -> Result<(), OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    calls.send_call_signal(&call_id, signal).await
}

pub async fn set_call_muted(
    core: &Core,
    scope_id: U64Text,
    call_id: String,
    muted: bool,
) -> Result<(), OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    calls.set_muted(&call_id, muted)
}

pub async fn set_call_camera(
    core: &Core,
    scope_id: U64Text,
    call_id: String,
    on: bool,
) -> Result<(), OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    calls.set_camera(&call_id, on)
}

pub async fn send_call_picture(
    core: &Core,
    scope_id: U64Text,
    call_id: String,
    jpeg_base64: String,
) -> Result<(), OpenError> {
    use base64::Engine as _;
    let calls = service(scope_id, core.runtime(), core.session())?;
    let jpeg = base64::engine::general_purpose::STANDARD
        .decode(jpeg_base64.as_bytes())
        .map_err(|_| {
            OpenError::Command(crate::error::CommandError::Call {
                problem: calls::CallProblem::BadPicture,
            })
        })?;
    tokio::task::spawn_blocking(move || calls.send_video(&call_id, &jpeg))
        .await
        .map_err(|_| OpenError::SCOPE_CLOSED)?
}

pub async fn open_call_pictures(
    core: &Core,
    scope_id: U64Text,
    call_id: String,
    channel: Sink<Option<CallPicture>>,
) -> Result<OpenedSubscription<Option<CallPicture>>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let calls = calls::service(&scope, core.runtime());
    core.registry().open(
        ticket,
        Opening {
            source: CallPictures::new(calls.pictures(), call_id),
            snapshot: None,
            commands: (),
            convert: |picture| picture,
            sink: channel,
        },
    )
}

pub async fn open_call_changes(
    core: &Core,
    scope_id: U64Text,
    channel: Sink<CallList>,
) -> Result<OpenedSubscription<CallList>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let calls = calls::service(&scope, core.runtime());
    let mut changes = calls.changes();
    let snapshot = changes.borrow_and_update().clone();
    core.registry().open(
        ticket,
        Opening {
            source: CallChanges(changes),
            snapshot,
            commands: (),
            convert: |list| list,
            sink: channel,
        },
    )
}

pub async fn call_log(
    core: &Core,
    scope_id: U64Text,
    query: CallLogQuery,
) -> Result<CallLogPage, OpenError> {
    if let Some(group) = query
        .group_id_hex
        .as_deref()
        .filter(|group| !group.trim().is_empty())
    {
        crate::ids::group_id_from_hex(group)?;
    }
    let calls = service(scope_id, core.runtime(), core.session())?;
    calls.log_page(query).await
}

pub async fn open_call_log_changes(
    core: &Core,
    scope_id: U64Text,
    channel: Sink<CallLogRevision>,
) -> Result<OpenedSubscription<CallLogRevision>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let calls = calls::service(&scope, core.runtime());
    let mut changes = calls.log_changes();
    let snapshot = CallLogRevision::of(*changes.borrow_and_update());
    core.registry().open(
        ticket,
        Opening {
            source: CallLogChanges(changes),
            snapshot,
            commands: (),
            convert: |revision| revision,
            sink: channel,
        },
    )
}

pub fn screen_share_available(_core: &Core) -> bool {
    calls::screen::AVAILABLE
}

pub async fn call_screen_sources(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<ScreenSource>, OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    tokio::task::spawn_blocking(move || calls.screen_sources())
        .await
        .map_err(|_| OpenError::SCOPE_CLOSED)?
}

pub async fn share_call_screen(
    core: &Core,
    scope_id: U64Text,
    call_id: String,
    source_id: String,
) -> Result<ScreenShare, OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    tokio::task::spawn_blocking(move || calls.share_screen(&call_id, &source_id))
        .await
        .map_err(|_| OpenError::SCOPE_CLOSED)?
}

pub async fn stop_call_screen(
    core: &Core,
    scope_id: U64Text,
    call_id: String,
) -> Result<(), OpenError> {
    let calls = service(scope_id, core.runtime(), core.session())?;
    calls.stop_screen(&call_id)
}

/// Whether calls can carry media: the build has an engine that is started. A core that was given its own, as a
/// test's and the development host's are, says what that one carries, whatever the build has.
pub fn calls_available(core: &Core) -> bool {
    match core.own_media_engine() {
        Some(engine) => engine.carries_calls(),
        None => calls::media::available(),
    }
}

#[cfg(test)]
#[path = "calls_tests.rs"]
mod command_tests;
