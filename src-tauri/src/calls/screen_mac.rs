// SPDX-License-Identifier: AGPL-3.0-only
// This app's own (#1068, docs/calls.md "Sharing the screen"): White Noise has no calls. Over LiveKit's `libwebrtc` crate
// (`desktop_capturer`), whose webrtc-sys builds libwebrtc's desktop capture for macOS, Windows and Linux.
//! Sharing the screen on macOS: libwebrtc's desktop capturer, ScreenCaptureKit for a screen and the window list for a
//! window, with the app's own picker (macOS's picker is turned off). Both need the user's permission under Privacy &
//! Security, Screen & System Audio Recording, which CoreGraphics checks and, the first time, asks for.

use std::sync::{
    Arc, Mutex, PoisonError,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use libwebrtc::desktop_capturer::{
    CaptureError, DesktopCaptureSourceType, DesktopCapturer, DesktopCapturerOptions,
};

use super::screen::{
    SCREEN_PICTURES_PER_SECOND, ScreenCapture, ScreenError, ScreenSink, ScreenSource,
    ScreenSourceKind, ScreenStop,
};
use super::video::I420;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    /// Whether the app may record the screen, without asking (macOS 10.15 and later).
    safe fn CGPreflightScreenCaptureAccess() -> bool;
    /// Asks the user the first time, adding the app to the list in System Settings; afterwards answers as the preflight.
    /// A permission given in System Settings counts once the app was opened again.
    safe fn CGRequestScreenCaptureAccess() -> bool;
}

/// The screen ScreenCaptureKit captures when none was chosen: the first display. With macOS's own picker turned off,
/// libwebrtc lists no screens (LiveKit's `set_sck_system_picker`), so the app offers this one.
const FIRST_DISPLAY: &str = "0";

fn access() -> Result<(), ScreenError> {
    if CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() {
        Ok(())
    } else {
        Err(ScreenError::NoAccess)
    }
}

fn capturer(kind: ScreenSourceKind) -> Option<DesktopCapturer> {
    let mut options = DesktopCapturerOptions::new(match kind {
        ScreenSourceKind::Screen => DesktopCaptureSourceType::Screen,
        ScreenSourceKind::Window => DesktopCaptureSourceType::Window,
    });
    options.set_include_cursor(true);
    options.set_sck_system_picker(false);
    DesktopCapturer::new(options)
}

fn listed(kind: ScreenSourceKind) -> Vec<ScreenSource> {
    capturer(kind)
        .map(|c| c.get_source_list())
        .unwrap_or_default()
        .into_iter()
        .map(|source| ScreenSource {
            id: source.id().to_string(),
            kind,
            title: match kind {
                ScreenSourceKind::Screen => String::new(),
                ScreenSourceKind::Window => source.title(),
            },
        })
        // A window without a title is a helper of an app (a menu, a tooltip), nothing to share.
        .filter(|source| source.kind == ScreenSourceKind::Screen || !source.title.trim().is_empty())
        .collect()
}

pub struct MacScreen;

impl ScreenCapture for MacScreen {
    fn sources(&self) -> Result<Vec<ScreenSource>, ScreenError> {
        access()?;
        let mut screens = listed(ScreenSourceKind::Screen);
        if screens.is_empty() {
            screens.push(ScreenSource {
                id: FIRST_DISPLAY.to_owned(),
                kind: ScreenSourceKind::Screen,
                title: String::new(),
            });
        }
        screens.extend(listed(ScreenSourceKind::Window));
        Ok(screens)
    }

    fn start(&self, source: &ScreenSource, sink: ScreenSink) -> Result<ScreenStop, ScreenError> {
        access()?;
        let (kind, id) = (source.kind, source.id.clone());
        let stopped = Arc::new(AtomicBool::new(false));
        let running = Arc::clone(&stopped);
        std::thread::Builder::new()
            .name("call-screen".into())
            .stack_size(crate::executor::STACK_SIZE)
            .spawn(move || capture(kind, &id, sink, &running))
            .map_err(|e| ScreenError::Unavailable(e.to_string()))?;
        Ok(ScreenStop::new(move || {
            stopped.store(true, Ordering::Relaxed)
        }))
    }
}

/// Captures on this thread until `stopped`, or until the source ends.
fn capture(kind: ScreenSourceKind, id: &str, sink: ScreenSink, stopped: &AtomicBool) {
    let sink = Arc::new(Mutex::new(sink));
    let ended = Arc::new(AtomicBool::new(false));
    let fail = |why: &str| {
        let mut sink = sink.lock().unwrap_or_else(PoisonError::into_inner);
        sink(Err(why.to_owned()));
    };
    let Some(mut capturer) = capturer(kind) else {
        return fail("the capturer did not start");
    };
    let chosen = capturer
        .get_source_list()
        .into_iter()
        .find(|s| s.id().to_string() == id);
    if chosen.is_none() && !(kind == ScreenSourceKind::Screen && id == FIRST_DISPLAY) {
        return fail("the screen or window is gone");
    }
    let (frames, done) = (Arc::clone(&sink), Arc::clone(&ended));
    capturer.start_capture(chosen, move |result| {
        if done.load(Ordering::Relaxed) {
            return;
        }
        let mut sink = frames.lock().unwrap_or_else(PoisonError::into_inner);
        match result {
            Ok(frame) => {
                let (Ok(width), Ok(height)) =
                    (u32::try_from(frame.width()), u32::try_from(frame.height()))
                else {
                    return;
                };
                if let Some(picture) = I420::from_bgra(width, height, frame.stride(), frame.data())
                {
                    sink(Ok(picture));
                }
            }
            // No picture yet: the first ones take a moment.
            Err(CaptureError::Temporary) => {}
            Err(CaptureError::Permanent) => {
                done.store(true, Ordering::Relaxed);
                sink(Err("the capture ended".to_owned()));
            }
        }
    });
    let pause = Duration::from_millis(1000 / SCREEN_PICTURES_PER_SECOND);
    while !stopped.load(Ordering::Relaxed) && !ended.load(Ordering::Relaxed) {
        capturer.capture_frame();
        std::thread::sleep(pause);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// On a Mac that allows the app to record the screen, the first display is offered and its pictures arrive; on one
    /// that does not (the factory's, a fresh machine), the picker hears `NoAccess`. Either way nothing else.
    #[test]
    fn the_screen_is_offered_and_captured_only_with_the_user_s_permission() {
        if !CGPreflightScreenCaptureAccess() {
            // Not `sources()`: it would ask, which a test must not.
            return;
        }
        let sources = MacScreen.sources().expect("sources");
        assert_eq!(sources[0].kind, ScreenSourceKind::Screen);
        let (tx, rx) = std::sync::mpsc::channel();
        let stop = MacScreen
            .start(&sources[0], Box::new(move |picture| drop(tx.send(picture))))
            .expect("start");
        let picture = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("a picture")
            .expect("not ended");
        assert!(picture.width <= 1280 && picture.height <= 1280);
        drop(stop);
    }
}
