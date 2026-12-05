// SPDX-License-Identifier: AGPL-3.0-only
// The spike's call: two peer connections of Google's libwebrtc, set up as docs/calls.md proposes for the app. Each side
// gathers all its candidates first and sends them with its SDP in one signal; the callee checks that the DTLS
// certificate on the connection is the one the (MLS-authenticated) offer announced. Media is a 440 Hz tone and a
// moving test picture pushed into native sources, so the run needs no microphone or camera and works on a simulator;
// the audio source has libwebrtc's echo cancellation, noise suppression and gain control on.

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
};
use std::time::{Duration, Instant};

use libwebrtc::{
    audio_frame::AudioFrame,
    audio_source::{AudioSourceOptions, native::NativeAudioSource},
    audio_stream::native::NativeAudioStream,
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
    video_frame::{I420Buffer, VideoFrame, VideoRotation},
    video_source::{VideoResolution, native::NativeVideoSource},
    video_stream::native::NativeVideoStream,
};
use serde::Serialize;
use tokio::sync::{mpsc, watch};
use tokio_stream::StreamExt;

use crate::sdp::{self, Fingerprint};
use crate::signal::{Body, Candidate, Signal};

const SAMPLE_RATE: u32 = 48_000;
const FRAME_SAMPLES: u32 = SAMPLE_RATE / 100;
const VIDEO_WIDTH: u32 = 320;
const VIDEO_HEIGHT: u32 = 240;
const GATHER_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone)]
pub struct Options {
    /// How long media flows once connected.
    pub seconds: f64,
    pub video: bool,
    /// STUN servers (`stun:host:port`). None for a loopback: host candidates are enough on one machine.
    pub stun: Vec<String>,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            seconds: 3.0,
            video: true,
            stun: Vec::new(),
        }
    }
}

/// What one side of a call saw.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Leg {
    pub connected: bool,
    pub connect_ms: u64,
    /// The remote certificate on the DTLS connection has the fingerprint the remote SDP announced.
    pub fingerprint_verified: bool,
    /// Signals this side sent to set the call up (offer or answer, with its candidates).
    pub signals_sent: u32,
    pub candidates_sent: u32,
    /// The local candidate type of the pair in use: host, srflx, prflx or relay.
    pub candidate_type: String,
    pub round_trip_ms: f64,
    pub audio_codec: String,
    pub audio_packets_received: u64,
    pub audio_frames_received: u64,
    /// Level of the decoded audio, in dB below full scale. The tone is sent at -10 dBFS; silence is -inf.
    pub audio_level_dbfs: f64,
    pub video_codec: String,
    pub video_frames_received: u64,
    pub video_width: u32,
    pub video_height: u32,
}

impl Leg {
    /// Connected, verified, and audio (and video, when asked for) arrived and was not silence.
    pub fn passed(&self, video: bool) -> bool {
        self.connected
            && self.fingerprint_verified
            && self.audio_frames_received > 0
            && self.audio_level_dbfs > -30.0
            && (!video || self.video_frames_received > 0)
    }
}

/// What a peer has received, counted on the stream tasks.
#[derive(Default)]
struct Received {
    audio_frames: AtomicU64,
    /// Sum of squares and count of the samples, for the level.
    audio_energy: Mutex<(f64, u64)>,
    video_frames: AtomicU64,
    video_width: AtomicU32,
    video_height: AtomicU32,
}

struct Peer {
    pc: PeerConnection,
    candidates: Arc<Mutex<Vec<Candidate>>>,
    gathered: watch::Receiver<bool>,
    state: watch::Receiver<PeerConnectionState>,
    received: Arc<Received>,
    audio: NativeAudioSource,
    video: Option<NativeVideoSource>,
}

impl Peer {
    fn new(factory: &PeerConnectionFactory, options: &Options) -> Result<Peer, String> {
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
        let found = candidates.clone();
        pc.on_ice_candidate(Some(Box::new(move |c: IceCandidate| {
            found.lock().unwrap().push(Candidate {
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
        let sink = received.clone();
        let runtime = tokio::runtime::Handle::current();
        pc.on_track(Some(Box::new(move |event| {
            let sink = sink.clone();
            match event.track {
                MediaStreamTrack::Audio(track) => {
                    runtime.spawn(async move {
                        let mut stream = NativeAudioStream::new(track, SAMPLE_RATE as i32, 1);
                        while let Some(frame) = stream.next().await {
                            sink.audio_frames.fetch_add(1, Ordering::Relaxed);
                            let squares: f64 = frame
                                .data
                                .iter()
                                .map(|&s| f64::from(s) * f64::from(s))
                                .sum();
                            let mut energy = sink.audio_energy.lock().unwrap();
                            energy.0 += squares;
                            energy.1 += frame.data.len() as u64;
                        }
                    });
                }
                MediaStreamTrack::Video(track) => {
                    runtime.spawn(async move {
                        let mut stream = NativeVideoStream::new(track);
                        while let Some(frame) = stream.next().await {
                            sink.video_frames.fetch_add(1, Ordering::Relaxed);
                            sink.video_width
                                .store(frame.buffer.width(), Ordering::Relaxed);
                            sink.video_height
                                .store(frame.buffer.height(), Ordering::Relaxed);
                        }
                    });
                }
            }
        })));

        let audio = NativeAudioSource::new(
            AudioSourceOptions {
                echo_cancellation: true,
                noise_suppression: true,
                auto_gain_control: true,
            },
            SAMPLE_RATE,
            1,
            100,
        );
        let track = factory.create_audio_track("audio0", audio.clone());
        pc.add_track(MediaStreamTrack::Audio(track), &["call"])
            .map_err(|e| e.to_string())?;
        let video = if options.video {
            let source = NativeVideoSource::new(
                VideoResolution {
                    width: VIDEO_WIDTH,
                    height: VIDEO_HEIGHT,
                },
                false,
            );
            let track = factory.create_video_track("video0", source.clone());
            pc.add_track(MediaStreamTrack::Video(track), &["call"])
                .map_err(|e| e.to_string())?;
            Some(source)
        } else {
            None
        };
        Ok(Peer {
            pc,
            candidates,
            gathered,
            state,
            received,
            audio,
            video,
        })
    }

    async fn gather(&mut self) -> Result<Vec<Candidate>, String> {
        tokio::time::timeout(GATHER_TIMEOUT, self.gathered.wait_for(|done| *done))
            .await
            .map_err(|_| "gathering candidates took too long".to_string())?
            .map_err(|e| e.to_string())?;
        Ok(self.candidates.lock().unwrap().clone())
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

    async fn wait_connected(&mut self) -> bool {
        let result = tokio::time::timeout(
            CONNECT_TIMEOUT,
            self.state.wait_for(|s| {
                matches!(
                    s,
                    PeerConnectionState::Connected | PeerConnectionState::Failed
                )
            }),
        )
        .await;
        matches!(result, Ok(Ok(s)) if *s == PeerConnectionState::Connected)
    }

    /// Pushes the tone and the test picture until `stop` is set.
    fn start_media(&self, stop: Arc<AtomicBool>) {
        let audio = self.audio.clone();
        let stop_audio = stop.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_millis(10));
            let mut phase = 0f64;
            let step = 2.0 * std::f64::consts::PI * 440.0 / f64::from(SAMPLE_RATE);
            // -10 dBFS.
            let amplitude = 0.316 * f64::from(i16::MAX);
            while !stop_audio.load(Ordering::Relaxed) {
                tick.tick().await;
                let mut frame = AudioFrame::new(SAMPLE_RATE, 1, FRAME_SAMPLES);
                for s in frame.data.to_mut().iter_mut() {
                    *s = (amplitude * phase.sin()) as i16;
                    phase = (phase + step) % (2.0 * std::f64::consts::PI);
                }
                let _ = audio.capture_frame(&frame).await;
            }
        });
        if let Some(video) = self.video.clone() {
            tokio::spawn(async move {
                let mut tick = tokio::time::interval(Duration::from_millis(33));
                let start = Instant::now();
                let mut n: u32 = 0;
                while !stop.load(Ordering::Relaxed) {
                    tick.tick().await;
                    let mut buffer = I420Buffer::new(VIDEO_WIDTH, VIDEO_HEIGHT);
                    let (y, u, v) = buffer.data_mut();
                    for (i, p) in y.iter_mut().enumerate() {
                        *p = ((i as u32 % VIDEO_WIDTH + n * 4) % 256) as u8;
                    }
                    u.fill(128);
                    v.fill(128);
                    n = n.wrapping_add(1);
                    video.capture_frame(&VideoFrame {
                        rotation: VideoRotation::VideoRotation0,
                        timestamp_us: start.elapsed().as_micros() as i64,
                        frame_metadata: None,
                        buffer,
                    });
                }
            });
        }
    }

    /// Checks the connection as soon as it is up, before any media flows: the DTLS certificate the peer showed must be
    /// the one `remote_sdp` (the SDP of the trusted signal) announced. Also notes the candidate pair in use.
    async fn check_connection(&self, leg: &mut Leg, remote_sdp: &str) {
        let Ok(stats) = self.pc.get_stats().await else {
            return;
        };
        for s in &stats {
            let RtcStats::Transport(t) = s else { continue };
            if t.transport.remote_certificate_id.is_empty() {
                continue;
            }
            let certificate = stats.iter().find_map(|c| match c {
                RtcStats::Certificate(c) if c.rtc.id == t.transport.remote_certificate_id => {
                    Some(c)
                }
                _ => None,
            });
            if let Some(c) = certificate {
                let seen = Fingerprint::new(
                    &c.certificate.fingerprint_algorithm,
                    &c.certificate.fingerprint,
                );
                leg.fingerprint_verified = sdp::fingerprint_matches(remote_sdp, &seen);
            }
            let pair = stats.iter().find_map(|p| match p {
                RtcStats::CandidatePair(p)
                    if p.rtc.id == t.transport.selected_candidate_pair_id =>
                {
                    Some(p)
                }
                _ => None,
            });
            if let Some(pair) = pair {
                leg.candidate_type = stats
                    .iter()
                    .find_map(|l| match l {
                        RtcStats::LocalCandidate(l)
                            if l.rtc.id == pair.candidate_pair.local_candidate_id =>
                        {
                            l.local_candidate
                                .candidate_type
                                .map(|t| format!("{t:?}").to_lowercase())
                        }
                        _ => None,
                    })
                    .unwrap_or_default();
            }
        }
    }

    /// Reads the counters and the engine's media statistics into a report, before hanging up.
    async fn report(&self, leg: &mut Leg) {
        let energy = *self.received.audio_energy.lock().unwrap();
        leg.audio_frames_received = self.received.audio_frames.load(Ordering::Relaxed);
        leg.audio_level_dbfs = if energy.1 == 0 || energy.0 == 0.0 {
            f64::NEG_INFINITY
        } else {
            20.0 * ((energy.0 / energy.1 as f64).sqrt() / f64::from(i16::MAX)).log10()
        };
        leg.video_frames_received = self.received.video_frames.load(Ordering::Relaxed);
        leg.video_width = self.received.video_width.load(Ordering::Relaxed);
        leg.video_height = self.received.video_height.load(Ordering::Relaxed);

        let Ok(stats) = self.pc.get_stats().await else {
            return;
        };
        let codec = |id: &str| {
            stats.iter().find_map(|s| match s {
                RtcStats::Codec(c) if c.rtc.id == id => Some(c.codec.mime_type.clone()),
                _ => None,
            })
        };
        for s in &stats {
            match s {
                RtcStats::InboundRtp(rtp) if rtp.stream.kind == "audio" => {
                    leg.audio_packets_received = rtp.received.packets_received;
                    leg.audio_codec = codec(&rtp.stream.codec_id).unwrap_or_default();
                }
                RtcStats::InboundRtp(rtp) if rtp.stream.kind == "video" => {
                    leg.video_codec = codec(&rtp.stream.codec_id).unwrap_or_default();
                }
                RtcStats::CandidatePair(p) if p.candidate_pair.nominated => {
                    leg.round_trip_ms = p.candidate_pair.current_round_trip_time * 1000.0;
                }
                _ => {}
            }
        }
    }
}

/// The two ends of a signalling path: what one side sends, the other receives. In the loopback the path is a channel;
/// between two processes it is a folder; in the app it will be the Marmot chat.
pub struct Wire {
    pub send: mpsc::UnboundedSender<String>,
    pub recv: mpsc::UnboundedReceiver<String>,
}

async fn receive(wire: &mut Wire, call_id: &str) -> Result<Signal, String> {
    loop {
        let text = tokio::time::timeout(Duration::from_secs(60), wire.recv.recv())
            .await
            .map_err(|_| "no signal came".to_string())?
            .ok_or("the signalling path closed")?;
        // Anything that is not a fresh signal of this call is ignored, as the app will ignore it.
        if let Some(signal) = Signal::parse(&text)
            && signal.call_id == call_id
            && signal.is_fresh(crate::signal::now_ms())
        {
            return Ok(signal);
        }
    }
}

fn send(wire: &Wire, leg: &mut Leg, call_id: &str, body: Body) -> Result<(), String> {
    if let Body::Offer { candidates, .. } | Body::Answer { candidates, .. } = &body {
        leg.candidates_sent += candidates.len() as u32;
    }
    leg.signals_sent += 1;
    let signal = Signal {
        call_id: call_id.to_string(),
        ts_ms: crate::signal::now_ms(),
        from: None,
        body,
    };
    wire.send
        .send(signal.to_json())
        .map_err(|_| "the signalling path closed".to_string())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Caller,
    Callee,
}

/// One side of a call: negotiate over `wire`, let media flow for `options.seconds`, and report.
pub async fn run_leg(
    factory: &PeerConnectionFactory,
    role: Role,
    call_id: &str,
    mut wire: Wire,
    options: &Options,
) -> Result<Leg, String> {
    let mut peer = Peer::new(factory, options)?;
    let mut leg = Leg::default();
    let started = Instant::now();
    let remote_sdp = match role {
        Role::Caller => {
            let offer = peer
                .pc
                .create_offer(OfferOptions {
                    offer_to_receive_audio: None,
                    offer_to_receive_video: None,
                    ..Default::default()
                })
                .await
                .map_err(|e| e.to_string())?;
            let sdp = offer.to_string();
            peer.pc
                .set_local_description(offer)
                .await
                .map_err(|e| e.to_string())?;
            let candidates = peer.gather().await?;
            send(&wire, &mut leg, call_id, Body::Offer { sdp, candidates })?;
            let Body::Answer { sdp, candidates } = receive(&mut wire, call_id).await?.body else {
                return Err("expected an answer".into());
            };
            peer.apply_remote(&sdp, SdpType::Answer, &candidates)
                .await?;
            sdp
        }
        Role::Callee => {
            let Body::Offer {
                sdp: remote,
                candidates,
            } = receive(&mut wire, call_id).await?.body
            else {
                return Err("expected an offer".into());
            };
            peer.apply_remote(&remote, SdpType::Offer, &candidates)
                .await?;
            let answer = peer
                .pc
                .create_answer(AnswerOptions::default())
                .await
                .map_err(|e| e.to_string())?;
            let sdp = answer.to_string();
            peer.pc
                .set_local_description(answer)
                .await
                .map_err(|e| e.to_string())?;
            let candidates = peer.gather().await?;
            send(&wire, &mut leg, call_id, Body::Answer { sdp, candidates })?;
            remote
        }
    };
    leg.connected = peer.wait_connected().await;
    leg.connect_ms = started.elapsed().as_millis() as u64;
    if leg.connected {
        peer.check_connection(&mut leg, &remote_sdp).await;
        let stop = Arc::new(AtomicBool::new(false));
        peer.start_media(stop.clone());
        tokio::time::sleep(Duration::from_secs_f64(options.seconds)).await;
        stop.store(true, Ordering::Relaxed);
    }
    peer.report(&mut leg).await;
    // Hang up as the app will: one `call.end`, which the other side may or may not still read.
    let _ = send(
        &wire,
        &mut leg,
        call_id,
        Body::End {
            reason: "user_hangup".into(),
        },
    );
    leg.signals_sent -= 1;
    peer.pc.close();
    Ok(leg)
}

/// Both sides of a call in one process, on one engine, signalling through a channel.
pub async fn loopback(options: &Options) -> Result<(Leg, Leg), String> {
    let factory = PeerConnectionFactory::default();
    let (to_callee, from_caller) = mpsc::unbounded_channel();
    let (to_caller, from_callee) = mpsc::unbounded_channel();
    let call_id = crate::new_call_id();
    let (caller, callee) = tokio::join!(
        run_leg(
            &factory,
            Role::Caller,
            &call_id,
            Wire {
                send: to_callee,
                recv: from_callee
            },
            options
        ),
        run_leg(
            &factory,
            Role::Callee,
            &call_id,
            Wire {
                send: to_caller,
                recv: from_caller
            },
            options
        ),
    );
    Ok((caller?, callee?))
}
