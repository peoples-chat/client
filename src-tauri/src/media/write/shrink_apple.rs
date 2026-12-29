// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1084), after whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift
// (MediaVideoMetadataStripper): White Noise remuxes every video without its metadata and sends it at its size; here a video
// is also made at most 720p and about 2.5 Mbit/s first, as Brian decided (2026-12-07), with Android's bounds (#1085)
//! The Mac's and the iPhone's encoder for shrink.rs: AVFoundation in the share plugin (ios/Sources/Shrink/VideoShrink.swift).
//! A video is made at most 1280 pixels on its long side, its shape kept and never larger, about 2.5 Mbit/s of H.264 and AAC
//! sound, in MP4. One that is that small already (at most 2.692 Mbit/s in all, as on Android) is not encoded again, but its
//! video and sound are copied into a new MP4 all the same: the new file has no metadata (place, camera, time) and no other
//! track, as a picture loses its metadata and as White Noise's stripper does. So it always answers `Shrunk`, `Cancelled` or
//! `Failed`, never `Kept`.

use std::{
    collections::HashMap,
    path::Path,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
};

use tauri_plugin_share::shrink::{ShrinkOutcome as Native, ShrinkRequest, shrink_video};

use pc_domain::media::write::shrink::{BoxFuture, Reporter, ShrinkOutcome, VideoShrinker};

/// At most this many pixels on the long side: 720p.
pub const MAX_EDGE: u32 = 1280;
/// The video's bits a second, on average.
pub const VIDEO_BIT_RATE: u32 = 2_500_000;
/// AAC's bits a second.
pub const AUDIO_BIT_RATE: u32 = 128_000;
/// A video at most `MAX_EDGE` whose video and sound are at most this many bits a second is not encoded again: Android's
/// rule (`VideoShrinkPolicy.KEEP_BITS_PER_SECOND`), 2.5 Mbit/s and room for a camera's sound.
pub const KEEP_BIT_RATE: u32 = VIDEO_BIT_RATE + 192_000;

/// AVFoundation's encoder. Each encode is stopped through its progress, which answers false once `cancel` names its job.
#[derive(Default)]
pub(crate) struct AppleShrinker {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl AppleShrinker {
    fn running(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<AtomicBool>>> {
        self.running.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl VideoShrinker for AppleShrinker {
    fn shrink<'a>(
        &'a self,
        job: &'a str,
        source: &'a Path,
        target: &'a Path,
        progress: Reporter,
    ) -> BoxFuture<'a, ShrinkOutcome> {
        Box::pin(async move {
            let stop = Arc::new(AtomicBool::new(false));
            self.running().insert(job.to_owned(), stop.clone());
            let request = ShrinkRequest {
                input: source.to_string_lossy().into_owned(),
                output: target.to_string_lossy().into_owned(),
                max_edge: MAX_EDGE,
                video_bit_rate: VIDEO_BIT_RATE,
                audio_bit_rate: AUDIO_BIT_RATE,
                keep_bit_rate: KEEP_BIT_RATE,
            };
            let shrunk = shrink_video(&request, move |fraction| {
                progress(fraction);
                !stop.load(Ordering::SeqCst)
            })
            .await;
            self.running().remove(job);
            match shrunk.outcome {
                Native::Shrunk | Native::Remuxed => ShrinkOutcome::Shrunk,
                Native::Cancelled => ShrinkOutcome::Cancelled,
                // As on Android, the source then goes as it is, and the limits decide.
                Native::Unreadable | Native::Failed => ShrinkOutcome::Failed,
            }
        })
    }

    fn cancel<'a>(&'a self, job: &'a str) -> BoxFuture<'a, ()> {
        if let Some(stop) = self.running().get(job) {
            stop.store(true, Ordering::SeqCst);
        }
        Box::pin(async {})
    }
}

#[cfg(all(test, target_os = "macos"))]
#[path = "shrink_tests.rs"]
mod tests;
