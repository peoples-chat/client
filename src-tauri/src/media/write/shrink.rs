// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise sends a video as it was picked (whitenoise-android's media/VideoMetadataScrubber.kt only
// removes its container metadata). Making it smaller first is peoples.chat's own (#1085), as Brian approved it.
//! A picked or shared video is made smaller on the phone before it goes into a draft: at most 720p at about 2.5 Mbit/s,
//! without the place it was recorded. One that is small already goes as it is. The phone's encoder does the work
//! (plugins/share); this is when it runs, how its progress and a cancel reach it, and what comes of it.

use std::{future::Future, path::Path, pin::Pin, sync::Arc, time::Duration};

/// How often a cancel is looked for while the phone encodes.
const CANCEL_POLL: Duration = Duration::from_millis(100);

/// How an encode ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ShrinkOutcome {
    /// Small already: nothing was written. The source goes as it is.
    Kept,
    /// The target holds the smaller video (MP4).
    Shrunk,
    Cancelled,
    /// It could not be encoded: the source goes as it is, and the limits apply to it.
    Failed,
}

pub(crate) type Reporter = Arc<dyn Fn(f64) + Send + Sync>;
pub(crate) type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The phone's encoder. Only Android has one.
pub(crate) trait VideoShrinker: Send + Sync {
    /// Encodes `source` into `target`, telling 0 to 1 to `progress`. `job` names it for `cancel`.
    fn shrink<'a>(
        &'a self,
        job: &'a str,
        source: &'a Path,
        target: &'a Path,
        progress: Reporter,
    ) -> BoxFuture<'a, ShrinkOutcome>;

    /// Stops the encode `job` names: its `shrink` then answers `Cancelled`.
    fn cancel<'a>(&'a self, job: &'a str) -> BoxFuture<'a, ()>;
}

/// Runs an encode until it ends, and stops it once `cancelled` says so. A cancel is asked for once; what the encoder
/// answers after it counts as `Cancelled`, so a cancelled video never goes into the draft.
pub(crate) async fn run(
    shrinker: &dyn VideoShrinker,
    job: &str,
    source: &Path,
    target: &Path,
    progress: Reporter,
    cancelled: impl Fn() -> bool,
) -> ShrinkOutcome {
    let encoding = shrinker.shrink(job, source, target, progress);
    tokio::pin!(encoding);
    let mut asked = false;
    loop {
        tokio::select! {
            outcome = &mut encoding => {
                return if asked || cancelled() { ShrinkOutcome::Cancelled } else { outcome };
            }
            () = tokio::time::sleep(CANCEL_POLL), if !asked => {
                if cancelled() {
                    asked = true;
                    shrinker.cancel(job).await;
                }
            }
        }
    }
}

/// The file name of an encoded video: the picked name with `.mp4`, as the encoder writes MP4.
pub(crate) fn encoded_file_name(file_name: Option<&str>) -> Option<String> {
    let name = file_name?.trim();
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let stem = match base.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem,
        _ => base,
    };
    (!stem.is_empty()).then(|| format!("{stem}.mp4"))
}

/// The phone's encoder, through the share plugin.
pub(crate) struct PluginShrinker<R: tauri::Runtime>(pub tauri_plugin_share::Share<R>);

impl<R: tauri::Runtime> VideoShrinker for PluginShrinker<R> {
    fn shrink<'a>(
        &'a self,
        job: &'a str,
        source: &'a Path,
        target: &'a Path,
        progress: Reporter,
    ) -> BoxFuture<'a, ShrinkOutcome> {
        use tauri_plugin_share::VideoShrink;
        Box::pin(async move {
            let answer = self
                .0
                .shrink_video(
                    job.to_owned(),
                    source.to_string_lossy().into_owned(),
                    target.to_string_lossy().into_owned(),
                    move |fraction| progress(fraction),
                )
                .await;
            match answer {
                Ok(VideoShrink::Kept) => ShrinkOutcome::Kept,
                Ok(VideoShrink::Shrunk) => ShrinkOutcome::Shrunk,
                Ok(VideoShrink::Cancelled) => ShrinkOutcome::Cancelled,
                Err(_) => ShrinkOutcome::Failed,
            }
        })
    }

    fn cancel<'a>(&'a self, job: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let _ = self.0.cancel_video_shrink(job.to_owned()).await;
        })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    };

    use super::*;

    /// An encoder that answers as told, tells progress, and waits for a cancel when told to.
    pub(crate) struct FakeShrinker {
        pub(crate) outcome: ShrinkOutcome,
        /// What it writes into the target when it shrinks.
        pub(crate) written: Vec<u8>,
        /// Then the target is made this long, without writing it (a sparse file).
        pub(crate) length: Option<u64>,
        /// It runs until cancelled.
        pub(crate) hangs: bool,
        pub(crate) cancelled: AtomicBool,
        pub(crate) jobs: Mutex<Vec<String>>,
        /// What it told while it ran.
        pub(crate) told: Mutex<Vec<f64>>,
    }

    impl FakeShrinker {
        pub(crate) fn new(outcome: ShrinkOutcome) -> Self {
            Self {
                outcome,
                written: b"SMALLER-VIDEO".to_vec(),
                length: None,
                hangs: false,
                cancelled: AtomicBool::new(false),
                jobs: Mutex::new(Vec::new()),
                told: Mutex::new(Vec::new()),
            }
        }
    }

    impl VideoShrinker for FakeShrinker {
        fn shrink<'a>(
            &'a self,
            job: &'a str,
            _source: &'a Path,
            target: &'a Path,
            progress: Reporter,
        ) -> BoxFuture<'a, ShrinkOutcome> {
            Box::pin(async move {
                self.jobs.lock().expect("jobs").push(job.to_owned());
                for fraction in [0.25, 0.5] {
                    progress(fraction);
                    self.told.lock().expect("told").push(fraction);
                }
                if self.hangs {
                    while !self.cancelled.load(Ordering::SeqCst) {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    return ShrinkOutcome::Cancelled;
                }
                if self.outcome == ShrinkOutcome::Shrunk {
                    std::fs::write(target, &self.written).expect("write");
                    if let Some(length) = self.length {
                        std::fs::OpenOptions::new()
                            .write(true)
                            .open(target)
                            .and_then(|file| file.set_len(length))
                            .expect("lengthen");
                    }
                }
                self.outcome
            })
        }

        fn cancel<'a>(&'a self, _job: &'a str) -> BoxFuture<'a, ()> {
            self.cancelled.store(true, Ordering::SeqCst);
            Box::pin(async {})
        }
    }

    fn noop() -> Reporter {
        Arc::new(|_| {})
    }

    #[tokio::test]
    async fn an_encode_that_ends_answers_as_the_encoder_did() {
        let dir = tempfile::tempdir().expect("dir");
        for outcome in [
            ShrinkOutcome::Kept,
            ShrinkOutcome::Shrunk,
            ShrinkOutcome::Failed,
        ] {
            let fake = FakeShrinker::new(outcome);
            let target = dir.path().join("out.mp4");
            let ran = run(&fake, "j", Path::new("in"), &target, noop(), || false).await;
            assert_eq!(ran, outcome);
            assert!(!fake.cancelled.load(Ordering::SeqCst));
        }
    }

    #[tokio::test]
    async fn a_cancel_stops_the_encode() {
        let mut fake = FakeShrinker::new(ShrinkOutcome::Shrunk);
        fake.hangs = true;
        let wanted = AtomicBool::new(false);
        let ran = run(
            &fake,
            "job-1",
            Path::new("in"),
            Path::new("out"),
            noop(),
            || {
                // Cancelled once the encode has begun.
                let started = !fake.jobs.lock().expect("jobs").is_empty();
                wanted.store(started, Ordering::SeqCst);
                started
            },
        );
        let ran = tokio::time::timeout(Duration::from_secs(5), ran)
            .await
            .expect("the cancel ends it");
        assert_eq!(ran, ShrinkOutcome::Cancelled);
        assert!(
            fake.cancelled.load(Ordering::SeqCst),
            "the encoder was told"
        );
        assert!(wanted.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn what_ends_after_a_cancel_is_cancelled() {
        let fake = FakeShrinker::new(ShrinkOutcome::Shrunk);
        let dir = tempfile::tempdir().expect("dir");
        let ran = run(
            &fake,
            "j",
            Path::new("in"),
            &dir.path().join("o.mp4"),
            noop(),
            || true,
        )
        .await;
        assert_eq!(ran, ShrinkOutcome::Cancelled);
    }

    #[test]
    fn an_encoded_video_is_named_mp4() {
        assert_eq!(
            encoded_file_name(Some("IMG_0001.MOV")).as_deref(),
            Some("IMG_0001.mp4")
        );
        assert_eq!(
            encoded_file_name(Some("/x/clip")).as_deref(),
            Some("clip.mp4")
        );
        assert_eq!(
            encoded_file_name(Some(".hidden")).as_deref(),
            Some(".hidden.mp4")
        );
        assert_eq!(encoded_file_name(Some("  ")), None);
        assert_eq!(encoded_file_name(None), None);
    }
}
