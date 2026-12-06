// SPDX-License-Identifier: AGPL-3.0-only
// This app's own: Pika carries call media over MoQ relays and has no SDP, and White Noise has no calls. The order of the
// signals is the calls spike's (#992, calls-spike/src/engine.rs `run_leg`), with the app's signalling (#993) as the wire.
//! The media of a call that was taken: the engine (Google's libwebrtc in `webrtc.rs`, with the feature `calls-media`)
//! behind a trait, and what sets a connection up over the call's chat. The caller offers once it gathered every
//! candidate, the callee answers the same way, candidates found late follow at most once, and the connection only counts
//! when the certificate on it is the one the other side's MLS-authenticated SDP announced. docs/calls.md, "Media".

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::watch;

use super::sdp::{Fingerprint, fingerprint_matches};
use super::video::I420;
use super::{Call, CallDirection, CallList, CallSignal, CallState, Candidate};

/// How long a call that was taken may take to connect, from the moment it was taken: offer, answer and the connection.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// Public STUN servers for the direct path (docs/calls.md, "Media"). TURN comes later, with an "always relay calls"
/// setting.
pub const STUN_SERVERS: &[&str] = &["stun:stun.l.google.com:19302"];

/// An SDP with the candidates gathered for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Description {
    pub sdp: String,
    pub candidates: Vec<Candidate>,
}

/// What a test reads of the media that arrived: how much audio, and how loud.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct MediaStats {
    /// Frames of decoded audio from the other side, 10 ms each.
    pub audio_frames_received: u64,
    /// Level of that audio since the last reading, in dB below full scale; minus infinity for silence or none.
    pub audio_level_dbfs: f64,
    /// Pictures decoded from the other side's camera.
    pub video_frames_received: u64,
}

/// One call's peer connection.
#[async_trait]
pub trait MediaSession: Send + Sync {
    /// The caller's offer, once every candidate was gathered.
    async fn offer(&self) -> Result<Description, String>;
    /// The callee takes the offer and its candidates and answers, once every candidate was gathered.
    async fn answer(&self, offer: &str, candidates: &[Candidate]) -> Result<Description, String>;
    /// The caller takes the answer and its candidates.
    async fn accept_answer(&self, answer: &str, candidates: &[Candidate]) -> Result<(), String>;
    /// Candidates the other side found late.
    async fn add_candidates(&self, candidates: &[Candidate]) -> Result<(), String>;
    /// Once the connection is up: the fingerprint of the DTLS certificate the other side showed on it.
    async fn connected(&self) -> Result<Fingerprint, String>;
    /// Once a connection that was up is lost.
    async fn lost(&self);
    /// Sends silence instead of the microphone, or the microphone again.
    fn set_muted(&self, muted: bool);
    /// Turns the camera on or off: while it is off the video track carries nothing, and pictures are not sent. Every
    /// call starts with it off. No new offer and answer: the video track was in the first ones (docs/calls.md, "Video").
    fn set_camera(&self, on: bool) -> Result<(), String>;
    /// Sends a picture of the camera on the call's video track, while the camera is on.
    fn send_video(&self, picture: &I420) -> Result<(), String>;
    /// The latest picture from the other side's camera; `None` until one arrived.
    fn remote_video(&self) -> watch::Receiver<Option<Arc<I420>>>;
    /// What arrived so far. Engines that cannot tell say nothing arrived.
    async fn stats(&self) -> MediaStats {
        MediaStats {
            audio_level_dbfs: f64::NEG_INFINITY,
            ..MediaStats::default()
        }
    }
    /// Hangs up the connection and lets go of the microphone and the loudspeaker.
    fn close(&self);
}

/// Makes the peer connections of calls.
pub trait MediaEngine: Send + Sync {
    fn session(&self, call: &Call) -> Result<Arc<dyn MediaSession>, String>;
}

/// A build without an engine: every call that is taken fails as it connects.
pub struct NoEngine;

impl MediaEngine for NoEngine {
    fn session(&self, _call: &Call) -> Result<Arc<dyn MediaSession>, String> {
        Err("this build has no call media engine (the feature `calls-media`)".to_owned())
    }
}

/// Whether this build can carry a call's media: with the feature `calls-media`. Without it every call fails as it
/// connects, so the app offers none.
pub const HAS_ENGINE: bool = cfg!(feature = "calls-media");

/// Whether calls can carry media now: the build has an engine and, on Android, the activity started it with the JVM and
/// the app's context (`android.rs`), which it does in `onCreate`, before the web view asks (#1050).
pub fn available() -> bool {
    #[cfg(all(feature = "calls-media", target_os = "android"))]
    {
        super::android::started()
    }
    #[cfg(not(all(feature = "calls-media", target_os = "android")))]
    {
        HAS_ENGINE
    }
}

/// The engine of this build, one per process: Google's libwebrtc with the microphone and the loudspeaker and public STUN
/// with the feature `calls-media`, none without. On Android it makes no factory before the activity started it with the
/// JVM and the app's context, and holds the system's audio for each call (`android.rs`, docs/calls.md).
pub fn default_engine() -> Arc<dyn MediaEngine> {
    #[cfg(feature = "calls-media")]
    {
        static ENGINE: std::sync::OnceLock<Arc<dyn MediaEngine>> = std::sync::OnceLock::new();
        Arc::clone(ENGINE.get_or_init(|| {
            let engine: Arc<dyn MediaEngine> =
                Arc::new(super::webrtc::Engine::new(super::webrtc::Options {
                    stun: STUN_SERVERS.iter().map(|url| (*url).to_owned()).collect(),
                    audio: super::webrtc::AudioInput::Device,
                }));
            #[cfg(target_os = "android")]
            let engine = super::android::engine(engine);
            engine
        }))
    }
    #[cfg(not(feature = "calls-media"))]
    {
        Arc::new(NoEngine)
    }
}

/// The call `call_id` in the latest list, while it was taken and is not over.
fn connecting(calls: &watch::Receiver<CallList>, call_id: &str) -> Result<Call, String> {
    calls
        .borrow()
        .calls
        .iter()
        .find(|call| call.call_id == call_id && call.state == CallState::Connecting)
        .cloned()
        .ok_or_else(|| "the call is over".to_owned())
}

/// Waits until the other side's offer or answer arrived, and answers it with its candidates.
async fn remote_description(
    calls: &mut watch::Receiver<CallList>,
    call_id: &str,
) -> Result<Description, String> {
    loop {
        let call = connecting(calls, call_id)?;
        if let Some(sdp) = call.remote.sdp {
            return Ok(Description {
                sdp,
                candidates: call.remote.candidates,
            });
        }
        calls
            .changed()
            .await
            .map_err(|_| "the calls stopped".to_owned())?;
    }
}

/// Sets up the media of `call`, which was taken, over its chat: `send` publishes this side's signals, `calls` is the
/// account's call list as it changes. Answers once the connection is up and its certificate is the one the other side's
/// SDP announced; the reason when not. Without a time limit of its own: the caller sets one.
pub async fn connect<S, F>(
    session: &dyn MediaSession,
    call: &Call,
    mut calls: watch::Receiver<CallList>,
    send: S,
) -> Result<(), String>
where
    S: Fn(CallSignal) -> F,
    F: Future<Output = Result<(), String>>,
{
    let id = call.call_id.as_str();
    let remote = match call.direction {
        CallDirection::Outgoing => {
            let offer = session.offer().await?;
            send(CallSignal::Offer {
                sdp: offer.sdp,
                candidates: offer.candidates,
            })
            .await?;
            let remote = remote_description(&mut calls, id).await?;
            session
                .accept_answer(&remote.sdp, &remote.candidates)
                .await?;
            remote
        }
        CallDirection::Incoming => {
            let remote = remote_description(&mut calls, id).await?;
            let answer = session.answer(&remote.sdp, &remote.candidates).await?;
            send(CallSignal::Answer {
                sdp: answer.sdp,
                candidates: answer.candidates,
            })
            .await?;
            remote
        }
    };
    // Candidates the other side sends late are added while the connection is made.
    let mut applied = remote.candidates.len();
    let up = session.connected();
    tokio::pin!(up);
    let seen = loop {
        tokio::select! {
            seen = &mut up => break seen?,
            changed = calls.changed() => {
                changed.map_err(|_| "the calls stopped".to_owned())?;
                let candidates = connecting(&calls, id)?.remote.candidates;
                if candidates.len() > applied {
                    session.add_candidates(&candidates[applied..]).await?;
                    applied = candidates.len();
                }
            }
        }
    };
    if fingerprint_matches(&remote.sdp, &seen) {
        Ok(())
    } else {
        Err(
            "the certificate on the connection is not the one the other side's signal announced"
                .to_owned(),
        )
    }
}

#[cfg(test)]
#[path = "media_tests.rs"]
mod tests;
