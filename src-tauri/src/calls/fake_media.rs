// SPDX-License-Identifier: AGPL-3.0-only
//! A media engine for tests, without libwebrtc: peer connections of one process find each other by the "address" in
//! their candidates, connect once both sides have the other's description, and show the certificate fingerprint they
//! really have, whatever their SDP says. `npm run test:calls-media` runs the same calls on Google's libwebrtc.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::{Notify, watch};

use super::media::{Description, MediaEngine, MediaSession, MediaStats};
use super::sdp::{Fingerprint, fingerprints};
use super::video::I420;
use super::{Call, Candidate};

/// The fake's network: every session of every engine made with `FakeMedia::network()`, by its address.
#[derive(Default)]
struct Network {
    sessions: Mutex<HashMap<String, Arc<FakeSession>>>,
    next: AtomicU64,
}

/// Engines on one network can call each other. Clones share the network.
#[derive(Clone)]
pub struct FakeMedia {
    network: Arc<Network>,
    /// What this engine's sessions announce in their SDP instead of their own fingerprint, to forge one.
    forged: Option<String>,
    /// Sessions that fail to start.
    refuse: bool,
}

impl FakeMedia {
    /// A network of fake engines: `engine()` makes one on it.
    pub fn network() -> Self {
        Self {
            network: Arc::default(),
            forged: None,
            refuse: false,
        }
    }

    /// An engine on this network whose sessions are honest.
    pub fn engine(&self) -> Arc<dyn MediaEngine> {
        Arc::new(self.clone())
    }

    /// An engine on this network whose SDPs announce a certificate other than the one its connections show.
    pub fn forging_engine(&self) -> Arc<dyn MediaEngine> {
        Arc::new(Self {
            forged: Some("00:11:22:33".to_owned()),
            ..self.clone()
        })
    }

    /// An engine that has no microphone: its sessions fail to start.
    pub fn broken_engine(&self) -> Arc<dyn MediaEngine> {
        Arc::new(Self {
            refuse: true,
            ..self.clone()
        })
    }

    /// Every connection that is up is lost, as when the network goes away.
    pub fn cut(&self) {
        for session in self.sessions() {
            session.lost.store(true, Ordering::SeqCst);
            session.changed.notify_waiters();
        }
    }

    /// The sessions of the call `call_id`, on every engine of the network.
    pub fn sessions_of(&self, call_id: &str) -> Vec<Arc<FakeSession>> {
        self.sessions()
            .into_iter()
            .filter(|session| session.call_id == call_id)
            .collect()
    }

    fn sessions(&self) -> Vec<Arc<FakeSession>> {
        self.network
            .sessions
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
            .cloned()
            .collect()
    }
}

impl MediaEngine for FakeMedia {
    fn session(&self, call: &Call, peer: &str) -> Result<Arc<dyn MediaSession>, String> {
        if self.refuse {
            return Err("no microphone".to_owned());
        }
        let n = self.network.next.fetch_add(1, Ordering::SeqCst);
        let address = format!("fake-{n}");
        let fingerprint = format!("AA:BB:{n:02X}");
        let session = Arc::new(FakeSession {
            network: Arc::downgrade(&self.network),
            call_id: call.call_id.clone(),
            peer: peer.to_owned(),
            announced: self.forged.clone().unwrap_or_else(|| fingerprint.clone()),
            fingerprint,
            address: address.clone(),
            state: Mutex::default(),
            muted: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            lost: AtomicBool::new(false),
            changed: Notify::new(),
            video: watch::channel(None).0,
            video_frames: AtomicU64::new(0),
            camera: AtomicBool::new(false),
        });
        self.network
            .sessions
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(address, Arc::clone(&session));
        Ok(session)
    }
}

#[derive(Default)]
struct State {
    local: bool,
    /// The address of the other side, from its candidates.
    remote: Option<String>,
}

/// One fake peer connection.
pub struct FakeSession {
    network: std::sync::Weak<Network>,
    pub call_id: String,
    /// Who it connects with.
    pub peer: String,
    fingerprint: String,
    announced: String,
    address: String,
    state: Mutex<State>,
    muted: AtomicBool,
    closed: AtomicBool,
    lost: AtomicBool,
    changed: Notify,
    /// The pictures the other side sent, the latest.
    video: watch::Sender<Option<Arc<I420>>>,
    video_frames: AtomicU64,
    camera: AtomicBool,
}

impl FakeSession {
    fn description(&self) -> Description {
        Description {
            sdp: format!(
                "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 {}\r\n",
                self.announced
            ),
            candidates: vec![Candidate {
                mid: "0".into(),
                mline: 0,
                candidate: format!("candidate:1 1 udp 1 {} 9 typ host", self.address),
            }],
        }
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take_remote(&self, sdp: &str, candidates: &[Candidate]) -> Result<(), String> {
        if fingerprints(sdp).is_empty() {
            return Err("an SDP without a fingerprint".to_owned());
        }
        self.add(candidates);
        Ok(())
    }

    fn add(&self, candidates: &[Candidate]) {
        if let Some(address) = candidates
            .iter()
            .find_map(|c| c.candidate.split_whitespace().nth(4).map(str::to_owned))
        {
            self.state().remote = Some(address);
        }
        self.notify_all();
    }

    fn peer(&self) -> Option<Arc<FakeSession>> {
        let remote = self.state().remote.clone()?;
        let network = self.network.upgrade()?;
        let sessions = network
            .sessions
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        sessions.get(&remote).cloned()
    }

    /// Whether this side and the other have each other's description and candidates.
    fn up(&self) -> Option<Arc<FakeSession>> {
        if !self.state().local || self.closed.load(Ordering::SeqCst) {
            return None;
        }
        let peer = self.peer()?;
        let back = peer.state().local && peer.state().remote.as_deref() == Some(&self.address);
        (back && !peer.closed.load(Ordering::SeqCst)).then_some(peer)
    }

    fn notify_all(&self) {
        if let Some(network) = self.network.upgrade() {
            for session in network
                .sessions
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .values()
            {
                session.changed.notify_waiters();
            }
        }
    }

    /// Whether the microphone is off.
    pub fn is_muted(&self) -> bool {
        self.muted.load(Ordering::SeqCst)
    }

    /// Whether the camera is on.
    pub fn is_camera_on(&self) -> bool {
        self.camera.load(Ordering::SeqCst)
    }

    /// Whether the session was closed.
    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
}

#[async_trait]
impl MediaSession for FakeSession {
    async fn offer(&self) -> Result<Description, String> {
        self.state().local = true;
        Ok(self.description())
    }

    async fn answer(&self, offer: &str, candidates: &[Candidate]) -> Result<Description, String> {
        self.take_remote(offer, candidates)?;
        self.state().local = true;
        self.notify_all();
        Ok(self.description())
    }

    async fn accept_answer(&self, answer: &str, candidates: &[Candidate]) -> Result<(), String> {
        self.take_remote(answer, candidates)
    }

    async fn add_candidates(&self, candidates: &[Candidate]) -> Result<(), String> {
        self.add(candidates);
        Ok(())
    }

    async fn connected(&self) -> Result<Fingerprint, String> {
        loop {
            let notified = self.changed.notified();
            if let Some(peer) = self.up() {
                return Ok(Fingerprint::new("sha-256", &peer.fingerprint));
            }
            // A poll as well, so that no notification can be missed between the check and the wait.
            let _ = tokio::time::timeout(Duration::from_millis(20), notified).await;
        }
    }

    async fn lost(&self) {
        loop {
            let notified = self.changed.notified();
            if self.lost.load(Ordering::SeqCst) {
                return;
            }
            let _ = tokio::time::timeout(Duration::from_millis(20), notified).await;
        }
    }

    fn set_muted(&self, muted: bool) {
        self.muted.store(muted, Ordering::SeqCst);
    }

    fn set_camera(&self, on: bool) -> Result<(), String> {
        self.camera.store(on, Ordering::SeqCst);
        Ok(())
    }

    /// A picture reaches the other side while the two are connected and the camera is on, and is lost otherwise.
    fn send_video(&self, picture: &I420) -> Result<(), String> {
        if !self.camera.load(Ordering::SeqCst) {
            return Ok(());
        }
        if let Some(peer) = self.up() {
            peer.video_frames.fetch_add(1, Ordering::SeqCst);
            peer.video.send_replace(Some(Arc::new(picture.clone())));
        }
        Ok(())
    }

    fn remote_video(&self) -> watch::Receiver<Option<Arc<I420>>> {
        self.video.subscribe()
    }

    /// While connected, audio arrives at -10 dBFS, and as silence while the other side is muted.
    async fn stats(&self) -> MediaStats {
        let video_frames_received = self.video_frames.load(Ordering::SeqCst);
        match self.up() {
            Some(peer) => MediaStats {
                audio_frames_received: 100,
                audio_level_dbfs: if peer.is_muted() {
                    f64::NEG_INFINITY
                } else {
                    -10.0
                },
                video_frames_received,
            },
            None => MediaStats {
                audio_frames_received: 0,
                audio_level_dbfs: f64::NEG_INFINITY,
                video_frames_received,
            },
        }
    }

    fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.notify_all();
    }
}
