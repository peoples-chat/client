// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1084), after whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift
// (MediaVideoMetadataStripper), as the back end sees it
//! Rust's way to the video shrinking of a Mac and an iPhone (ios/Sources/Shrink/VideoShrink.swift): a request goes in as
//! JSON; progress comes back while it encodes, and Rust's answer to it can stop it; then one answer. The bounds are the back
//! end's (core/crates/domain/src/media/write/shrink.rs). On a Mac the films the back end's tests use are made and looked at here too
//! (`sample`, macos/Picker/SampleVideos.swift).

use std::ffi::{CStr, CString, c_char, c_void};

use serde::{Deserialize, Serialize};
use tauri::async_runtime::{Sender, channel};

/// What to shrink, where to, and how far.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShrinkRequest {
    pub input: String,
    /// A path that does not exist yet, for an MP4. Nothing is left there unless the answer is `Shrunk` or `Remuxed`.
    pub output: String,
    /// At most this many pixels on the long side.
    pub max_edge: u32,
    /// The video's bits a second, on average.
    pub video_bit_rate: u32,
    /// AAC's bits a second.
    pub audio_bit_rate: u32,
    /// A video no larger than `max_edge` whose video and sound take no more bits a second than this is not encoded again,
    /// only remuxed.
    pub keep_bit_rate: u32,
}

impl std::fmt::Debug for ShrinkRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ShrinkRequest")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShrinkOutcome {
    /// Encoded again, smaller, as H.264 and AAC in MP4.
    Shrunk,
    /// Small enough: its video and sound copied as they are into a new MP4, without the rest.
    Remuxed,
    /// AVFoundation finds no video in it.
    Unreadable,
    Failed,
    /// Progress was answered with false.
    Cancelled,
}

/// The native side's answer.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shrunk {
    pub outcome: ShrinkOutcome,
    /// As stored, before any rotation.
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
}

impl Shrunk {
    fn failed() -> Self {
        Self {
            outcome: ShrinkOutcome::Failed,
            width: None,
            height: None,
        }
    }
}

type Progress = extern "C" fn(*mut c_void, f64) -> bool;
type Reply = extern "C" fn(*mut c_void, *const c_char);

unsafe extern "C" {
    fn peoples_chat_share_shrink_video(
        request: *const c_char,
        progress: Progress,
        reply: Reply,
        context: *mut c_void,
    );
}

struct Context {
    progress: Box<dyn Fn(f64) -> bool + Send + Sync>,
    answer: Sender<Option<String>>,
}

/// Shrinks a video as `request` says. `on_progress` hears how far it is, 0 to 1, on another thread; false stops it.
pub async fn shrink_video(
    request: &ShrinkRequest,
    on_progress: impl Fn(f64) -> bool + Send + Sync + 'static,
) -> Shrunk {
    let Some(json) = serde_json::to_string(request)
        .ok()
        .and_then(|json| CString::new(json).ok())
    else {
        return Shrunk::failed();
    };
    let (answer, mut heard) = channel::<Option<String>>(1);
    let context = Box::into_raw(Box::new(Context {
        progress: Box::new(on_progress),
        answer,
    }))
    .cast::<c_void>();
    // SAFETY: Swift reads `json` before it returns; it calls `on_progress` only before it answers, and answers exactly once
    // (also when it is let go of), which is when `on_reply` frees the context.
    unsafe { peoples_chat_share_shrink_video(json.as_ptr(), on_progress_c, on_reply, context) };
    match heard.recv().await.flatten() {
        Some(json) => serde_json::from_str(&json).unwrap_or_else(|_| Shrunk::failed()),
        None => Shrunk::failed(),
    }
}

/// A NUL-terminated string Swift passes for the call, or null.
fn text(json: *const c_char) -> Option<String> {
    // SAFETY: Swift passes a NUL-terminated string that lives for the call, or null.
    (!json.is_null()).then(|| {
        unsafe { CStr::from_ptr(json) }
            .to_string_lossy()
            .into_owned()
    })
}

extern "C" fn on_progress_c(context: *mut c_void, fraction: f64) -> bool {
    // SAFETY: `shrink_video` made the context, and Swift calls this only before it answers, under the lock it answers with.
    let context = unsafe { &*context.cast::<Context>() };
    (context.progress)(fraction)
}

extern "C" fn on_reply(context: *mut c_void, json: *const c_char) {
    // SAFETY: `shrink_video` made the context from this box, and Swift answers once.
    let context = unsafe { Box::from_raw(context.cast::<Context>()) };
    let _ = context.answer.try_send(text(json));
}

/// Films for the back end's tests, made and looked at with AVFoundation on a Mac (macos/Picker/SampleVideos.swift). The app
/// never calls them.
#[cfg(target_os = "macos")]
#[doc(hidden)]
pub mod sample {
    use super::*;

    unsafe extern "C" {
        fn peoples_chat_share_write_sample_video(
            request: *const c_char,
            reply: Reply,
            context: *mut c_void,
        );
        fn peoples_chat_share_probe_video(path: *const c_char, reply: Reply, context: *mut c_void);
    }

    extern "C" fn on_answer(context: *mut c_void, json: *const c_char) {
        // SAFETY: `call` made the context from this box, and Swift answers once.
        let sender = unsafe { Box::from_raw(context.cast::<Sender<Option<String>>>()) };
        let _ = sender.try_send(text(json));
    }

    async fn call(
        function: unsafe extern "C" fn(*const c_char, Reply, *mut c_void),
        argument: &str,
    ) -> serde_json::Value {
        let Ok(argument) = CString::new(argument) else {
            return serde_json::Value::Null;
        };
        let (sender, mut heard) = channel::<Option<String>>(1);
        let context = Box::into_raw(Box::new(sender)).cast::<c_void>();
        // SAFETY: Swift reads the argument before it returns, and answers exactly once.
        unsafe { function(argument.as_ptr(), on_answer, context) };
        heard
            .recv()
            .await
            .flatten()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or(serde_json::Value::Null)
    }

    /// A film of moving colour and grain with stereo sound, as a camera writes it.
    #[derive(Clone, Debug, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Sample {
        pub path: String,
        pub width: u32,
        pub height: u32,
        pub seconds: f64,
        pub frame_rate: u32,
        pub bit_rate: u32,
        /// `hevc` or `h264`.
        pub codec: String,
        /// A place in the file's metadata.
        pub location: Option<String>,
        /// A quarter turn, as a phone held upright records.
        pub upright: bool,
    }

    /// Writes the film; true when it was written.
    pub async fn write_sample_video(sample: &Sample) -> bool {
        let json = serde_json::to_string(sample).unwrap_or_default();
        call(peoples_chat_share_write_sample_video, &json).await["ok"] == true
    }

    /// What a player finds in the film at `path`: `playable`, `width` and `height` as shown, `seconds`, `videoBitRate`,
    /// `videoCodec`, `audioCodec`, `trackKinds`, `frames` decoded, and every string of its `metadata`.
    pub async fn probe_video(path: &str) -> serde_json::Value {
        call(peoples_chat_share_probe_video, path).await
    }
}
