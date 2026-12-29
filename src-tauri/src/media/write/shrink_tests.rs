// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1084), after whitenoise-ios/whitenoise-iosTests/MediaVideoMetadataStrippingTests.swift
//! Real films, made with AVFoundation on this Mac, shrunk by the share plugin's encoder through `shrink::run`, as staging
//! runs it, and looked at as a player does.

use std::path::{Path, PathBuf};

use serde_json::Value;
use tauri_plugin_share::shrink::sample::{Sample, probe_video, write_sample_video};

use super::*;
use pc_domain::media::write::{
    limits::ENCODE_SHARE,
    shrink::run,
    uploads::{Phase, Uploads},
};

const LOCATION: &str = "+55.67594+012.56553+010.000/";
/// Longer than making or shrinking any film here takes; a stuck writer fails the test instead.
const LONGEST: std::time::Duration = std::time::Duration::from_secs(600);
/// "About 2.5 Mbit/s": an encoder misses its average on a short film of grain by up to a third; Brian's clip
/// (`brians_clip_…`) checks the whole budget.
const ABOUT_2_5_MBIT: f64 = 2_500_000.0 * 1.33;

/// A camera's film: `width` by `height` at 30 frames a second, about `bit_rate`, with sound and where it was filmed.
async fn filmed(dir: &Path, name: &str, size: (u32, u32), seconds: f64, bit_rate: u32) -> PathBuf {
    filmed_as(dir, name, size, seconds, bit_rate, "hevc", false).await
}

async fn filmed_as(
    dir: &Path,
    name: &str,
    (width, height): (u32, u32),
    seconds: f64,
    bit_rate: u32,
    codec: &str,
    upright: bool,
) -> PathBuf {
    let path = dir.join(name);
    let sample = Sample {
        path: path.to_string_lossy().into_owned(),
        width,
        height,
        seconds,
        frame_rate: 30,
        bit_rate,
        codec: codec.to_owned(),
        location: Some(LOCATION.to_owned()),
        upright,
    };
    let written = tokio::time::timeout(LONGEST, write_sample_video(&sample)).await;
    assert_eq!(written, Ok(true), "the sample was written");
    let probed = probe_video(&sample.path).await;
    assert_eq!(probed["playable"], true, "{probed}");
    assert!(
        // MP4 keeps four decimals.
        probed["metadata"].to_string().contains("+55.67"),
        "the sample says where it was filmed: {probed}"
    );
    path
}

/// Shrinks `input` to `target` as staging does, and answers with the outcome and the tile's fraction at the end.
async fn shrunk(input: &Path, target: &Path) -> (ShrinkOutcome, Option<f64>) {
    let uploads = Uploads::default();
    let transfer = uploads
        .start("t".to_owned(), Phase::Copy, Vec::new())
        .expect("started");
    let shrinker = AppleShrinker::default();
    let ran = run(
        &shrinker,
        "t",
        input,
        target,
        transfer.encode_reporter(),
        || transfer.was_cancelled(),
    );
    let outcome = tokio::time::timeout(LONGEST, ran).await.expect("in time");
    let fraction = uploads.progress("t").and_then(|progress| progress.fraction);
    (outcome, fraction)
}

fn assert_no_metadata(probed: &Value) {
    assert_eq!(probed["metadata"], serde_json::json!([]), "{probed}");
    assert_eq!(
        probed["trackKinds"],
        serde_json::json!(["vide", "soun"]),
        "the video and its sound only: {probed}"
    );
}

/// The acceptance test: a real 1080p HEVC film of 6 s at about 9 Mbit/s, as an iPhone makes it (Brian's was 120 MB for
/// 1:49), comes out 720p, about 2.5 Mbit/s of H.264 with AAC sound, without where it was filmed, and plays to its last frame.
#[tokio::test(flavor = "multi_thread")]
async fn a_1080p_video_is_made_720p_at_about_2_5_mbit_s_and_plays() {
    let dir = tempfile::tempdir().expect("dir");
    let input = filmed(dir.path(), "IMG_1080.MOV", (1920, 1080), 6.0, 9_000_000).await;
    let source = std::fs::metadata(&input).expect("source").len();
    let target = dir.path().join("out.mp4");

    let (outcome, fraction) = shrunk(&input, &target).await;
    assert_eq!(outcome, ShrinkOutcome::Shrunk);
    let size = std::fs::metadata(&target).expect("shrunk").len();
    let shown = probe_video(&target.to_string_lossy()).await;

    assert_eq!(shown["playable"], true, "{shown}");
    assert_eq!(
        (shown["width"].as_u64(), shown["height"].as_u64()),
        (Some(1280), Some(720))
    );
    assert_eq!(shown["videoCodec"], "avc1", "H.264: {shown}");
    assert_eq!(shown["audioCodec"], "aac ", "AAC: {shown}");
    assert_eq!(shown["frames"], 180, "every frame decodes: {shown}");
    let seconds = shown["seconds"].as_f64().expect("seconds");
    assert!((seconds - 6.0).abs() < 0.1, "{seconds}");
    assert_no_metadata(&shown);

    // About 2.5 Mbit/s: the video's rate, and the whole file's.
    let video_rate = shown["videoBitRate"].as_f64().expect("rate");
    assert!(
        (1_000_000.0..=ABOUT_2_5_MBIT).contains(&video_rate),
        "video at {video_rate} bit/s"
    );
    let file_rate = size as f64 * 8.0 / seconds;
    assert!(
        file_rate <= ABOUT_2_5_MBIT + 200_000.0,
        "file at {file_rate} bit/s"
    );
    assert!(size * 2 < source, "{size} of {source} bytes");

    // The tile's ring went the whole way of the encode.
    assert_eq!(fraction, Some(ENCODE_SHARE));
}

/// Brian's own case (#1084): 1:49 of 1080p at 30 frames a second and about 9 Mbit/s, as his 120 MB iPhone film. It takes a
/// quarter of a minute on a Mac with Apple silicon. `--no-capture` prints what came of it.
#[tokio::test(flavor = "multi_thread")]
async fn brians_clip_of_1_49_comes_out_at_35_mb_or_less() {
    let dir = tempfile::tempdir().expect("dir");
    let input = filmed(dir.path(), "IMG_0001.MOV", (1920, 1080), 109.0, 9_000_000).await;
    let source = std::fs::metadata(&input).expect("source").len();
    let target = dir.path().join("out.mp4");
    let started = std::time::Instant::now();
    let (outcome, _) = shrunk(&input, &target).await;
    let took = started.elapsed();
    assert_eq!(outcome, ShrinkOutcome::Shrunk);
    let size = std::fs::metadata(&target).expect("shrunk").len();
    let shown = probe_video(&target.to_string_lossy()).await;
    println!(
        "brians_clip: {source} bytes in, {size} bytes out, {:.1} s to shrink; {shown}",
        took.as_secs_f64()
    );
    assert_eq!(shown["playable"], true);
    assert_eq!(
        (shown["width"].as_u64(), shown["height"].as_u64()),
        (Some(1280), Some(720))
    );
    assert_eq!(shown["frames"], 3270, "every frame decodes");
    assert_no_metadata(&shown);
    // 35 MB as the app writes sizes, in binary units.
    assert!(size <= 35 * 1024 * 1024, "{size} bytes");
}

/// A film from a phone held upright keeps its rotation: it is shown 720 wide and 1280 high, as the draft's `dim` says.
#[tokio::test(flavor = "multi_thread")]
async fn an_upright_video_stays_upright() {
    let dir = tempfile::tempdir().expect("dir");
    let input = filmed_as(
        dir.path(),
        "up.MOV",
        (1920, 1080),
        1.0,
        6_000_000,
        "hevc",
        true,
    )
    .await;
    let target = dir.path().join("out.mp4");
    assert_eq!(shrunk(&input, &target).await.0, ShrinkOutcome::Shrunk);
    let shown = probe_video(&target.to_string_lossy()).await;
    assert_eq!(
        (shown["width"].as_u64(), shown["height"].as_u64()),
        (Some(720), Some(1280))
    );
    let header = pc_domain::media::write::video_dim::dimensions(&mut std::io::BufReader::new(
        std::fs::File::open(&target).expect("open"),
    ));
    assert_eq!(header.as_deref(), Some("720x1280"));
}

/// One that is small already is not encoded again (never made larger either): its video and sound are copied as they are
/// into an MP4, without where it was filmed.
#[tokio::test(flavor = "multi_thread")]
async fn a_small_video_is_sent_as_it_is_without_its_metadata() {
    let dir = tempfile::tempdir().expect("dir");
    let input = filmed_as(
        dir.path(),
        "small.mov",
        (640, 360),
        2.0,
        800_000,
        "hevc",
        false,
    )
    .await;
    let before = probe_video(&input.to_string_lossy()).await;
    let target = dir.path().join("out.mp4");
    assert_eq!(shrunk(&input, &target).await.0, ShrinkOutcome::Shrunk);
    let shown = probe_video(&target.to_string_lossy()).await;
    assert_eq!(shown["playable"], true);
    assert_eq!(
        (shown["width"].as_u64(), shown["height"].as_u64()),
        (Some(640), Some(360))
    );
    assert_eq!(shown["videoCodec"], "hvc1", "not encoded again: {shown}");
    assert_eq!(shown["frames"], before["frames"]);
    assert_no_metadata(&shown);
}

/// A 720p film at a high rate is encoded again for its rate, at its own size.
#[tokio::test(flavor = "multi_thread")]
async fn a_720p_video_at_a_high_rate_is_encoded_again_at_its_size() {
    let dir = tempfile::tempdir().expect("dir");
    let input = filmed_as(
        dir.path(),
        "hd.mov",
        (1280, 720),
        2.0,
        12_000_000,
        "h264",
        false,
    )
    .await;
    let target = dir.path().join("out.mp4");
    assert_eq!(shrunk(&input, &target).await.0, ShrinkOutcome::Shrunk);
    let shown = probe_video(&target.to_string_lossy()).await;
    assert_eq!(
        (shown["width"].as_u64(), shown["height"].as_u64()),
        (Some(1280), Some(720))
    );
    let rate = shown["videoBitRate"].as_f64().expect("rate");
    assert!(rate <= ABOUT_2_5_MBIT, "{rate}");
}

/// Cancelling the tile stops the encode: nothing is left of it.
#[tokio::test(flavor = "multi_thread")]
async fn cancelling_stops_the_encode() {
    let dir = tempfile::tempdir().expect("dir");
    let staging = dir.path().join("staging");
    std::fs::create_dir_all(&staging).expect("dir");
    let input = filmed(dir.path(), "long.MOV", (1920, 1080), 8.0, 9_000_000).await;
    let uploads = Uploads::default();
    let transfer = uploads
        .start("t".to_owned(), Phase::Copy, Vec::new())
        .expect("started");
    let watcher = {
        let uploads = uploads.clone();
        tokio::spawn(async move {
            loop {
                let fraction = uploads.progress("t").and_then(|progress| progress.fraction);
                if fraction.is_some_and(|fraction| fraction > 0.0) {
                    uploads.cancel("t");
                    return fraction;
                }
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
    };
    let shrinker = AppleShrinker::default();
    let target = staging.join("out.mp4");
    let ran = run(
        &shrinker,
        "t",
        &input,
        &target,
        transfer.encode_reporter(),
        || transfer.was_cancelled(),
    );
    let outcome = tokio::time::timeout(LONGEST, ran).await.expect("in time");
    let seen = watcher.await.expect("watched");
    assert!(
        seen.is_some_and(|fraction| fraction < ENCODE_SHARE),
        "{seen:?}"
    );
    assert_eq!(outcome, ShrinkOutcome::Cancelled);
    let left: Vec<_> = std::fs::read_dir(&staging)
        .map(|entries| entries.flatten().map(|entry| entry.file_name()).collect())
        .unwrap_or_default();
    assert!(left.is_empty(), "nothing is left of the encode: {left:?}");
}

/// What AVFoundation finds no video in fails, and nothing is written: the source then goes as it is, as on Android, and
/// the limits decide.
#[tokio::test(flavor = "multi_thread")]
async fn what_is_no_video_fails() {
    let dir = tempfile::tempdir().expect("dir");
    let input = dir.path().join("broken.mov");
    std::fs::write(&input, b"not a valid video container").expect("write");
    let target = dir.path().join("out.mp4");
    assert_eq!(shrunk(&input, &target).await.0, ShrinkOutcome::Failed);
    assert!(!target.exists());
}

#[test]
fn the_bounds_are_brians_and_androids() {
    assert_eq!(MAX_EDGE, 1280);
    assert_eq!(VIDEO_BIT_RATE, 2_500_000);
    assert_eq!(KEEP_BIT_RATE, 2_692_000);
    // 1:49 of it with its sound is under 35 MB, as the app writes sizes (in binary units, as a Mac).
    let bytes = f64::from(VIDEO_BIT_RATE + AUDIO_BIT_RATE) / 8.0 * 109.0;
    assert!(bytes < 35.0 * 1024.0 * 1024.0, "{bytes}");
}
