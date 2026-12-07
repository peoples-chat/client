// SPDX-License-Identifier: AGPL-3.0-only
// This app's own: White Noise has no calls. What LiveKit's libwebrtc 0.4.2 asks of an Android app (`android.rs`,
// `initialize_android_context` before the first factory) and what a phone's system asks of a call's audio.
//! An engine that must be started once before its first factory, and whose system sets its audio up for each call and
//! back afterwards. Android's libwebrtc needs the JVM and the app's context, which only the activity can give
//! (`calls/android.rs`): until then a call fails as it connects, and no factory is made. Platform-free, so that the
//! order is tested on every machine.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use async_trait::async_trait;
use tokio::sync::watch;

use super::Call;
use super::Candidate;
use super::media::{Description, MediaEngine, MediaSession, MediaStats};
use super::sdp::Fingerprint;
use super::video::I420;

/// What a call's start says when the engine was not started.
pub const NOT_STARTED: &str = "the call engine was not started with the app's context";

/// The system's side of a call's audio: the permission, the audio mode and the audio focus.
pub trait CallAudio: Send + Sync {
    /// Before a call opens the microphone and the loudspeaker. An error when it may not: the microphone was refused.
    fn begin(&self) -> Result<(), String>;
    /// After the call let go of them, once per `begin` that succeeded.
    fn end(&self);
}

/// Starts an engine once for the process. A start that failed is not tried again: what it lacked (the classes of
/// `libwebrtc.jar`, the context) does not come later.
#[derive(Default)]
pub struct EngineStart(OnceLock<bool>);

impl EngineStart {
    pub const fn new() -> Self {
        Self(OnceLock::new())
    }

    /// Runs `start` the first time only, also when two threads ask at once, and answers what it answered.
    pub fn start(&self, start: impl FnOnce() -> bool) -> bool {
        *self.0.get_or_init(start)
    }

    pub fn started(&self) -> bool {
        self.0.get() == Some(&true)
    }
}

/// The system's audio, held while any session lives: a group call (#1013) has one session for each other member, and
/// the audio is set up with the first and given back with the last, not when one member leaves.
struct AudioHolds {
    audio: Arc<dyn CallAudio>,
    held: Mutex<usize>,
}

impl AudioHolds {
    fn hold(&self) -> Result<(), String> {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        if *held == 0 {
            self.audio.begin()?;
        }
        *held += 1;
        Ok(())
    }

    fn release(&self) {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        *held = held.saturating_sub(1);
        if *held == 0 {
            self.audio.end();
        }
    }
}

/// An engine that makes no factory before it was started, and holds the system's audio while a call has sessions.
pub struct StartedEngine {
    start: &'static EngineStart,
    inner: Arc<dyn MediaEngine>,
    audio: Arc<AudioHolds>,
}

impl StartedEngine {
    pub fn new(
        start: &'static EngineStart,
        inner: Arc<dyn MediaEngine>,
        audio: Arc<dyn CallAudio>,
    ) -> Self {
        Self {
            start,
            inner,
            audio: Arc::new(AudioHolds {
                audio,
                held: Mutex::new(0),
            }),
        }
    }
}

impl MediaEngine for StartedEngine {
    fn session(&self, call: &Call, peer: &str) -> Result<Arc<dyn MediaSession>, String> {
        if !self.start.started() {
            return Err(NOT_STARTED.to_owned());
        }
        self.audio.hold()?;
        match self.inner.session(call, peer) {
            Ok(inner) => Ok(Arc::new(AudioSession {
                inner,
                audio: Arc::clone(&self.audio),
                ended: AtomicBool::new(false),
            })),
            Err(why) => {
                self.audio.release();
                Err(why)
            }
        }
    }
}

/// A call's session that gives its hold on the system's audio back when it closes, or at the latest when it goes.
struct AudioSession {
    inner: Arc<dyn MediaSession>,
    audio: Arc<AudioHolds>,
    ended: AtomicBool,
}

impl AudioSession {
    fn end(&self) {
        if !self.ended.swap(true, Ordering::AcqRel) {
            self.audio.release();
        }
    }
}

impl Drop for AudioSession {
    fn drop(&mut self) {
        self.end();
    }
}

#[async_trait]
impl MediaSession for AudioSession {
    async fn offer(&self) -> Result<Description, String> {
        self.inner.offer().await
    }
    async fn answer(&self, offer: &str, candidates: &[Candidate]) -> Result<Description, String> {
        self.inner.answer(offer, candidates).await
    }
    async fn accept_answer(&self, answer: &str, candidates: &[Candidate]) -> Result<(), String> {
        self.inner.accept_answer(answer, candidates).await
    }
    async fn add_candidates(&self, candidates: &[Candidate]) -> Result<(), String> {
        self.inner.add_candidates(candidates).await
    }
    async fn connected(&self) -> Result<Fingerprint, String> {
        self.inner.connected().await
    }
    async fn lost(&self) {
        self.inner.lost().await;
    }
    fn set_muted(&self, muted: bool) {
        self.inner.set_muted(muted);
    }
    fn set_camera(&self, on: bool) -> Result<(), String> {
        self.inner.set_camera(on)
    }
    fn send_video(&self, picture: &I420) -> Result<(), String> {
        self.inner.send_video(picture)
    }
    fn remote_video(&self) -> watch::Receiver<Option<Arc<I420>>> {
        self.inner.remote_video()
    }
    async fn stats(&self) -> MediaStats {
        self.inner.stats().await
    }
    fn close(&self) {
        self.inner.close();
        self.end();
    }
}

#[cfg(test)]
#[path = "engine_start_tests.rs"]
mod tests;
