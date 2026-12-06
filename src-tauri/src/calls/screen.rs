// SPDX-License-Identifier: AGPL-3.0-only
// This app's own (#1068, docs/calls.md "Sharing the screen"): White Noise has no calls, and Pika carries call media over
// MoQ. The capture is libwebrtc's desktop capturer through LiveKit's `libwebrtc` crate (`screen_mac.rs`).
//! Sharing a screen or a window in a call, on a computer. What is shared goes as pictures on the call's video track, in
//! place of the camera's, so no new offer and answer are needed (docs/calls.md, "Video"). The capture is behind a trait:
//! libwebrtc's desktop capturer on macOS, nothing on phones and (until P5) on Windows and Linux, and a fake for tests.

use std::sync::{
    Arc, Mutex, PoisonError,
    atomic::{AtomicBool, Ordering},
};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::video::I420;
use crate::ipc::redact;

/// How many pictures of the screen a second go to the other side.
pub const SCREEN_PICTURES_PER_SECOND: u64 = 10;

/// What can be shared.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ScreenSourceKind {
    /// A whole screen.
    Screen,
    /// One window of an app.
    Window,
}

/// A screen or a window the picker offers. A window's title is the user's: logs show none (`redact!`).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSource {
    /// The capturer's id of the screen or window, as text.
    pub id: String,
    pub kind: ScreenSourceKind,
    /// A window's title as its app names it; empty for a screen, which the picker names itself.
    pub title: String,
}
redact!(ScreenSource);

/// What this side shares in the call `call_id`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScreenShare {
    pub call_id: String,
    pub source: ScreenSource,
}
redact!(ScreenShare);

/// Why the screen cannot be shared.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ScreenError {
    /// The system refused: on macOS the app is not allowed under Privacy & Security, Screen & System Audio Recording.
    NoAccess,
    /// Not on this device or build, the source is gone, or the capture did not start; the reason is for the log.
    Unavailable(String),
}

/// What a capture gives, picture by picture: a picture of the source, or that the capture ended for good (the window
/// was closed, the screen went away, access was taken away), after which nothing more comes.
pub type ScreenSink = Box<dyn FnMut(Result<I420, String>) + Send>;

/// Stops a capture when dropped. It does not wait for the capture's thread: a sink that stops its own capture would wait
/// for itself.
pub struct ScreenStop(Option<Box<dyn FnOnce() + Send>>);

impl ScreenStop {
    pub fn new(stop: impl FnOnce() + Send + 'static) -> Self {
        Self(Some(Box::new(stop)))
    }
}

impl Drop for ScreenStop {
    fn drop(&mut self) {
        if let Some(stop) = self.0.take() {
            stop();
        }
    }
}

/// The screens and windows of a computer.
pub trait ScreenCapture: Send + Sync {
    /// What can be shared now: the screens first, then the windows. `NoAccess` when the system does not allow it.
    fn sources(&self) -> Result<Vec<ScreenSource>, ScreenError>;
    /// Starts capturing `source`; its pictures go to `sink`, at most `SCREEN_PICTURES_PER_SECOND` a second, until the
    /// answer is dropped.
    fn start(&self, source: &ScreenSource, sink: ScreenSink) -> Result<ScreenStop, ScreenError>;
}

/// A device or build that cannot share its screen: phones, and computers without the media engine.
pub struct NoScreen;

impl ScreenCapture for NoScreen {
    fn sources(&self) -> Result<Vec<ScreenSource>, ScreenError> {
        Err(ScreenError::Unavailable(
            "this device cannot share its screen".to_owned(),
        ))
    }

    fn start(&self, _source: &ScreenSource, _sink: ScreenSink) -> Result<ScreenStop, ScreenError> {
        Err(ScreenError::Unavailable(
            "this device cannot share its screen".to_owned(),
        ))
    }
}

/// Whether this build can share the screen: macOS with the media engine (#1068 a). Windows and Linux wait for their engine
/// (P5); phones have no screen sharing.
pub const AVAILABLE: bool = cfg!(all(feature = "calls-media", target_os = "macos"));

/// The capture of this build, one per process.
pub fn default_capture() -> Arc<dyn ScreenCapture> {
    #[cfg(all(feature = "calls-media", target_os = "macos"))]
    {
        Arc::new(super::screen_mac::MacScreen)
    }
    #[cfg(not(all(feature = "calls-media", target_os = "macos")))]
    {
        Arc::new(NoScreen)
    }
}

/// A capture for tests: its sources, whether access is given, and pictures sent by hand.
#[derive(Clone, Default)]
pub struct FakeScreen {
    inner: Arc<FakeInner>,
}

#[derive(Default)]
struct FakeInner {
    denied: AtomicBool,
    sources: Mutex<Vec<ScreenSource>>,
    /// The capture that runs: its source, its sink, and whether it was stopped.
    running: Mutex<Option<(ScreenSource, ScreenSink, Arc<AtomicBool>)>>,
}

impl FakeScreen {
    /// A screen and a window, with access given.
    pub fn new() -> Self {
        let fake = Self::default();
        *lock(&fake.inner.sources) = vec![
            ScreenSource {
                id: "1".to_owned(),
                kind: ScreenSourceKind::Screen,
                title: String::new(),
            },
            ScreenSource {
                id: "42".to_owned(),
                kind: ScreenSourceKind::Window,
                title: "Notes".to_owned(),
            },
        ];
        fake
    }

    /// The system refuses access, or allows it again.
    pub fn deny(&self, denied: bool) {
        self.inner.denied.store(denied, Ordering::Relaxed);
    }

    /// The source that is captured now, if any.
    pub fn capturing(&self) -> Option<ScreenSource> {
        let running = lock(&self.inner.running);
        running
            .as_ref()
            .filter(|(_, _, stopped)| !stopped.load(Ordering::Relaxed))
            .map(|(source, _, _)| source.clone())
    }

    /// The source sends a picture, or ends (`Err`), as the capturer would.
    pub fn send(&self, picture: Result<I420, String>) {
        let mut running = lock(&self.inner.running);
        if let Some((_, sink, stopped)) = running.as_mut()
            && !stopped.load(Ordering::Relaxed)
        {
            let ended = picture.is_err();
            sink(picture);
            if ended {
                stopped.store(true, Ordering::Relaxed);
            }
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl ScreenCapture for FakeScreen {
    fn sources(&self) -> Result<Vec<ScreenSource>, ScreenError> {
        if self.inner.denied.load(Ordering::Relaxed) {
            return Err(ScreenError::NoAccess);
        }
        Ok(lock(&self.inner.sources).clone())
    }

    fn start(&self, source: &ScreenSource, sink: ScreenSink) -> Result<ScreenStop, ScreenError> {
        if !self.sources()?.contains(source) {
            return Err(ScreenError::Unavailable("no such source".to_owned()));
        }
        let stopped = Arc::new(AtomicBool::new(false));
        *lock(&self.inner.running) = Some((source.clone(), sink, Arc::clone(&stopped)));
        Ok(ScreenStop::new(move || {
            stopped.store(true, Ordering::Relaxed)
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_device_without_screen_sharing_offers_nothing() {
        assert!(matches!(
            NoScreen.sources(),
            Err(ScreenError::Unavailable(_))
        ));
        let source = ScreenSource {
            id: "1".to_owned(),
            kind: ScreenSourceKind::Screen,
            title: String::new(),
        };
        assert!(NoScreen.start(&source, Box::new(|_| {})).is_err());
    }

    #[test]
    fn a_stopped_capture_sends_nothing_more() {
        let fake = FakeScreen::new();
        let source = fake.sources().expect("sources")[0].clone();
        let seen = Arc::new(Mutex::new(0));
        let counting = Arc::clone(&seen);
        let stop = fake
            .start(&source, Box::new(move |_| *lock(&counting) += 1))
            .expect("start");
        fake.send(Ok(I420::from_rgb(2, 2, &[0; 12])));
        assert_eq!(fake.capturing(), Some(source));
        drop(stop);
        fake.send(Ok(I420::from_rgb(2, 2, &[0; 12])));
        assert_eq!(*lock(&seen), 1);
        assert_eq!(fake.capturing(), None);
    }

    #[test]
    fn a_refused_system_answers_no_access() {
        let fake = FakeScreen::new();
        fake.deny(true);
        assert_eq!(fake.sources(), Err(ScreenError::NoAccess));
    }
}
