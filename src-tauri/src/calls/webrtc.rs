// SPDX-License-Identifier: AGPL-3.0-only
// From the calls spike (#992, calls-spike/src/engine.rs `Peer`), which docs/calls.md measured on macOS and the iOS
// simulator. White Noise has no calls; Pika carries media over MoQ.
//! The media engine: Google's libwebrtc through LiveKit's `libwebrtc` crate, only with the feature `calls-media`. One
//! peer connection per call, audio only (video is #998). Each side gathers every candidate before it sends its
//! description (no trickle per candidate), and the certificate on the connection is read from the engine's statistics
//! for `media::connect` to check against the other side's SDP.

use std::f64::consts::PI;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use libwebrtc::{
    audio_frame::AudioFrame,
    audio_source::{AudioSourceOptions, native::NativeAudioSource},
    audio_stream::native::NativeAudioStream,
    audio_track::RtcAudioTrack,
    ice_candidate::IceCandidate,
    media_stream_track::MediaStreamTrack,
    peer_connection::{
        AnswerOptions, IceGatheringState, OfferOptions, PeerConnection, PeerConnectionState,
    },
    peer_connection_factory::{
        ContinualGatheringPolicy, IceServer, PeerConnectionFactory, RtcConfiguration,
        native::PeerConnectionFactoryExt,
    },
    session_description::{SdpType, SessionDescription},
    stats::RtcStats,
};
use tokio::sync::watch;
use tokio_stream::StreamExt;

use super::media::{Description, MediaEngine, MediaSession, MediaStats};
use super::sdp::Fingerprint;
use super::{Call, Candidate};

const SAMPLE_RATE: u32 = 48_000;
const FRAME_SAMPLES: u32 = SAMPLE_RATE / 100;
/// How long a side waits for its candidates before it sends what it found.
const GATHER_TIMEOUT: Duration = Duration::from_secs(10);

/// Where a call's audio comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AudioInput {
    /// The microphone and the loudspeaker, through the platform's audio device module: Apple's voice-processing unit on
    /// iOS (its echo canceller on), libwebrtc's AEC3 elsewhere.
    Device,
    /// A 440 Hz tone at -10 dBFS, and what arrives is measured instead of played: for tests on machines without a
    /// microphone, as the spike's runs.
    Tone,
}

#[derive(Clone, Debug)]
pub struct Options {
    /// STUN servers, `stun:host:port`. None between processes of one machine: host candidates are enough.
    pub stun: Vec<String>,
    pub audio: AudioInput,
}

/// The engine of a process. Each call gets a libwebrtc peer connection factory of its own (its threads, its audio device
/// and, while the call uses them, the microphone and the loudspeaker), which goes with the call. A factory that had a
/// call before did not play out the next one: its receive streams got RTP but were never pulled from, and the second
/// call heard nothing (`a_second_call_on_the_same_engine_carries_audio_as_the_first`, #1048).
pub struct Engine {
    options: Options,
}

// iOS: the object scripts/webrtc-engine.ts joins libwebrtc's Objective-C categories into (`CATEGORIES_ANCHOR`). Referring
// to it makes the linker load them, which `-ObjC` does on macOS; without them the factory stops at
// `+[NSString stringForStdString:]: unrecognized selector`.
#[cfg(target_os = "ios")]
unsafe extern "C" {
    static PC_WEBRTC_OBJC_CATEGORIES: u8;
}

impl Engine {
    pub fn new(options: Options) -> Self {
        #[cfg(target_os = "ios")]
        std::hint::black_box(&raw const PC_WEBRTC_OBJC_CATEGORIES);
        Self { options }
    }
}

impl MediaEngine for Engine {
    fn session(&self, _call: &Call) -> Result<Arc<dyn MediaSession>, String> {
        let factory = new_factory()?;
        Ok(Arc::new(Session::new(&factory, &self.options)?))
    }
}

/// A peer connection factory, started on a thread of its own with the app's stack size: libwebrtc starts its threads
/// and, on iOS, its audio session there, and the caller may be a worker deep in the call service's futures, or a test
/// thread with less stack than the app gives its threads (docs/calls.md, "Tests").
fn new_factory() -> Result<PeerConnectionFactory, String> {
    std::thread::Builder::new()
        .name("call-engine-start".into())
        .stack_size(crate::executor::STACK_SIZE)
        .spawn(PeerConnectionFactory::default)
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|_| "the call engine did not start".to_owned())
}

/// What arrived, counted on the stream task (tone mode only).
#[derive(Default)]
struct Received {
    audio_frames: AtomicU64,
    /// Sum of squares and count of the samples since the last reading.
    energy: Mutex<(f64, u64)>,
}

struct Session {
    factory: PeerConnectionFactory,
    pc: PeerConnection,
    candidates: Arc<Mutex<Vec<Candidate>>>,
    gathered: watch::Receiver<bool>,
    state: watch::Receiver<PeerConnectionState>,
    track: RtcAudioTrack,
    device: bool,
    /// Stops the tone.
    stop: Arc<AtomicBool>,
    received: Arc<Received>,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Session {
    fn new(factory: &PeerConnectionFactory, options: &Options) -> Result<Session, String> {
        let mut config = RtcConfiguration::default();
        config.continual_gathering_policy = ContinualGatheringPolicy::GatherOnce;
        config.ice_servers = options
            .stun
            .iter()
            .map(|url| IceServer {
                urls: vec![url.clone()],
                username: String::new(),
                password: String::new(),
            })
            .collect();
        let pc = factory
            .create_peer_connection(config)
            .map_err(|e| e.to_string())?;

        let candidates = Arc::new(Mutex::new(Vec::new()));
        let found = Arc::clone(&candidates);
        pc.on_ice_candidate(Some(Box::new(move |c: IceCandidate| {
            lock(&found).push(Candidate {
                mid: c.sdp_mid(),
                mline: c.sdp_mline_index(),
                candidate: c.candidate(),
            });
        })));
        let (gathered_tx, gathered) = watch::channel(false);
        pc.on_ice_gathering_state_change(Some(Box::new(move |s| {
            if s == IceGatheringState::Complete {
                let _ = gathered_tx.send(true);
            }
        })));
        let (state_tx, state) = watch::channel(PeerConnectionState::New);
        pc.on_connection_state_change(Some(Box::new(move |s| {
            let _ = state_tx.send(s);
        })));

        let received = Arc::new(Received::default());
        let stop = Arc::new(AtomicBool::new(false));
        let device = options.audio == AudioInput::Device;
        let track = if device {
            // The microphone and the loudspeaker, for as long as the call has them.
            if !factory.acquire_platform_adm() {
                return Err("the microphone and the loudspeaker could not be opened".to_owned());
            }
            factory.set_adm_recording_enabled(true);
            factory.set_adm_playout_enabled(true);
            factory.create_device_audio_track("audio0")
        } else {
            // What arrives is measured, not played.
            let sink = Arc::clone(&received);
            let runtime = tokio::runtime::Handle::try_current().map_err(|e| e.to_string())?;
            pc.on_track(Some(Box::new(move |event| {
                if let MediaStreamTrack::Audio(track) = event.track {
                    let sink = Arc::clone(&sink);
                    runtime.spawn(async move {
                        let mut stream = NativeAudioStream::new(track, SAMPLE_RATE as i32, 1);
                        while let Some(frame) = stream.next().await {
                            sink.audio_frames.fetch_add(1, Ordering::Relaxed);
                            let squares: f64 =
                                frame.data.iter().map(|&s| f64::from(s).powi(2)).sum();
                            let mut energy = lock(&sink.energy);
                            energy.0 += squares;
                            energy.1 += frame.data.len() as u64;
                        }
                    });
                }
            })));
            let source = NativeAudioSource::new(
                AudioSourceOptions {
                    echo_cancellation: true,
                    noise_suppression: true,
                    auto_gain_control: true,
                },
                SAMPLE_RATE,
                1,
                100,
            );
            tone(source.clone(), Arc::clone(&stop))?;
            factory.create_audio_track("audio0", source)
        };
        if let Err(e) = pc.add_track(MediaStreamTrack::Audio(track.clone()), &["call"]) {
            stop.store(true, Ordering::Relaxed);
            if device {
                factory.release_platform_adm();
            }
            return Err(e.to_string());
        }
        Ok(Session {
            factory: factory.clone(),
            pc,
            candidates,
            gathered,
            state,
            track,
            device,
            stop,
            received,
        })
    }

    /// Every candidate, once gathering is complete or took too long.
    async fn gather(&self) -> Vec<Candidate> {
        let mut gathered = self.gathered.clone();
        if tokio::time::timeout(GATHER_TIMEOUT, gathered.wait_for(|done| *done))
            .await
            .is_err()
        {
            log::warn!("gathering call candidates took too long: sending what was found");
        }
        lock(&self.candidates).clone()
    }

    async fn apply_remote(
        &self,
        sdp: &str,
        kind: SdpType,
        candidates: &[Candidate],
    ) -> Result<(), String> {
        let description = SessionDescription::parse(sdp, kind).map_err(|e| e.to_string())?;
        self.pc
            .set_remote_description(description)
            .await
            .map_err(|e| e.to_string())?;
        self.add(candidates).await
    }

    async fn add(&self, candidates: &[Candidate]) -> Result<(), String> {
        for c in candidates {
            let candidate =
                IceCandidate::parse(&c.mid, c.mline, &c.candidate).map_err(|e| e.to_string())?;
            self.pc
                .add_ice_candidate(candidate)
                .await
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// The fingerprint of the certificate the other side showed in the DTLS handshake.
    async fn remote_fingerprint(&self) -> Result<Fingerprint, String> {
        let stats = self.pc.get_stats().await.map_err(|e| e.to_string())?;
        stats
            .iter()
            .find_map(|s| match s {
                RtcStats::Transport(t) if !t.transport.remote_certificate_id.is_empty() => {
                    stats.iter().find_map(|c| match c {
                        RtcStats::Certificate(c)
                            if c.rtc.id == t.transport.remote_certificate_id =>
                        {
                            Some(Fingerprint::new(
                                &c.certificate.fingerprint_algorithm,
                                &c.certificate.fingerprint,
                            ))
                        }
                        _ => None,
                    })
                }
                _ => None,
            })
            .ok_or_else(|| "the connection shows no certificate".to_owned())
    }
}

/// Pushes the tone into `source` every 10 ms until `stop` is set.
fn tone(source: NativeAudioSource, stop: Arc<AtomicBool>) -> Result<(), String> {
    let runtime = tokio::runtime::Handle::try_current().map_err(|e| e.to_string())?;
    runtime.spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_millis(10));
        let mut phase = 0f64;
        let step = 2.0 * PI * 440.0 / f64::from(SAMPLE_RATE);
        let amplitude = 0.316 * f64::from(i16::MAX);
        while !stop.load(Ordering::Relaxed) {
            tick.tick().await;
            let mut frame = AudioFrame::new(SAMPLE_RATE, 1, FRAME_SAMPLES);
            for s in frame.data.to_mut().iter_mut() {
                *s = (amplitude * phase.sin()) as i16;
                phase = (phase + step) % (2.0 * PI);
            }
            let _ = source.capture_frame(&frame).await;
        }
    });
    Ok(())
}

#[async_trait]
impl MediaSession for Session {
    async fn offer(&self) -> Result<Description, String> {
        let offer = self
            .pc
            // Not the default, which is `Some(false)`: that would leave the caller's audio send-only, and the caller
            // would hear nothing.
            .create_offer(OfferOptions {
                offer_to_receive_audio: None,
                offer_to_receive_video: None,
                ..OfferOptions::default()
            })
            .await
            .map_err(|e| e.to_string())?;
        let sdp = offer.to_string();
        self.pc
            .set_local_description(offer)
            .await
            .map_err(|e| e.to_string())?;
        let candidates = self.gather().await;
        Ok(Description { sdp, candidates })
    }

    async fn answer(&self, offer: &str, candidates: &[Candidate]) -> Result<Description, String> {
        self.apply_remote(offer, SdpType::Offer, candidates).await?;
        let answer = self
            .pc
            .create_answer(AnswerOptions::default())
            .await
            .map_err(|e| e.to_string())?;
        let sdp = answer.to_string();
        self.pc
            .set_local_description(answer)
            .await
            .map_err(|e| e.to_string())?;
        let candidates = self.gather().await;
        Ok(Description { sdp, candidates })
    }

    async fn accept_answer(&self, answer: &str, candidates: &[Candidate]) -> Result<(), String> {
        self.apply_remote(answer, SdpType::Answer, candidates).await
    }

    async fn add_candidates(&self, candidates: &[Candidate]) -> Result<(), String> {
        self.add(candidates).await
    }

    async fn connected(&self) -> Result<Fingerprint, String> {
        let mut state = self.state.clone();
        let reached = state
            .wait_for(|s| {
                matches!(
                    s,
                    PeerConnectionState::Connected
                        | PeerConnectionState::Failed
                        | PeerConnectionState::Closed
                )
            })
            .await
            .map_err(|e| e.to_string())?
            .to_owned();
        if reached != PeerConnectionState::Connected {
            return Err(format!("the connection is {reached:?}"));
        }
        self.remote_fingerprint().await
    }

    async fn lost(&self) {
        let mut state = self.state.clone();
        let _ = state
            .wait_for(|s| matches!(s, PeerConnectionState::Failed | PeerConnectionState::Closed))
            .await;
    }

    fn set_muted(&self, muted: bool) {
        self.track.set_enabled(!muted);
    }

    async fn stats(&self) -> MediaStats {
        let (squares, samples) = std::mem::take(&mut *lock(&self.received.energy));
        MediaStats {
            audio_frames_received: self.received.audio_frames.load(Ordering::Relaxed),
            audio_level_dbfs: if samples == 0 || squares == 0.0 {
                f64::NEG_INFINITY
            } else {
                20.0 * ((squares / samples as f64).sqrt() / f64::from(i16::MAX)).log10()
            },
        }
    }

    fn close(&self) {
        self.stop.store(true, Ordering::Relaxed);
        self.pc.close();
        if self.device {
            self.factory.release_platform_adm();
        }
    }
}
