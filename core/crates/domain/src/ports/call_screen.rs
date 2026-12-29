// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. See docs/calls.md.
//! The system's side of a call, as far as the commands ask it: the microphone before a call is placed or taken, the
//! loudspeaker of a call the system's call screen holds, and the system's settings for recording the screen. Whether a
//! call goes on is decided in `api::calls`. What the system's call screen is told of the calls is the app's
//! (src-tauri/src/plugins/call.rs) until its rules move (docs/core-split/README.md, P2.6).

use async_trait::async_trait;

#[async_trait]
pub trait CallScreen: Send + Sync {
    /// Asks the system for the microphone, where the app has to: Android, the first time with the system's dialog.
    /// Whether it may be used; none where the system asks by itself when the call opens it, and when no answer came.
    async fn ask_microphone(&self) -> Option<bool>;

    /// Puts the sound of a call the system's call screen holds on the loudspeaker, or takes it off. The system says
    /// where the sound went. Nothing where the system holds no such call.
    fn set_speaker(&self, call_id: &str, speaker: bool);

    /// Opens the system's settings where the app is allowed to record the screen. False where there is no such page.
    fn open_screen_access_settings(&self) -> bool;
}

/// A system that asks for the microphone by itself, holds no call and has no such settings: a test's, and a computer's
/// but for the settings.
pub struct NoCallScreen;

#[async_trait]
impl CallScreen for NoCallScreen {
    async fn ask_microphone(&self) -> Option<bool> {
        None
    }

    fn set_speaker(&self, _: &str, _: bool) {}

    fn open_screen_access_settings(&self) -> bool {
        false
    }
}
