// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: built from docs/device-linking-protocol.md section 6.8 ("Timeouts and limits"); the hourly limit
// and the ten minutes follow MDK v0.19.0's crates/marmot-pairing/src/session.rs.
//! Timeouts and limits (6.8), and the two fail-closed rules shared by both flows: too many wrong tags, and two answers.

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use tokio::{sync::watch, time::Instant};

/// A QR code lives two minutes in both flows, then a new one is shown.
pub const QR_LIFETIME: Duration = Duration::from_secs(120);
/// A flow B code is used up by the first valid B1.
pub const FLOW_B_CODE_USES: u32 = 1;
/// From B1 to B5: the devices do this without the user.
pub const HANDSHAKE: Duration = Duration::from_secs(30);
/// From the handshake to the approval, as MDK's pairing.
pub const APPROVAL: Duration = Duration::from_secs(10 * 60);
/// A device that scanned waits this long for an answer before it opens the camera again (section 7).
pub const ANSWER_WAIT: Duration = Duration::from_secs(10);
/// Live sessions per device: a second start ends the first.
pub const LIVE_SESSIONS: usize = 1;
/// Sessions a Source starts or answers in an hour, as MDK's answers per hour.
pub const SESSIONS_PER_HOUR: usize = 10;
const HOUR: Duration = Duration::from_secs(60 * 60);
/// Wrong A1 or B1 tags: junk must not end a session; a flood must. The eighth ends it.
pub const WRONG_TAGS: u32 = 8;

/// Flow B's Target answers B3 to at most this many one-time keys that sent it a B2: anybody who saw its B1 on a relay
/// can send one, and only the Source's B4 tells them apart (6.3; a gap the document left, see its section 6.12).
pub const B2_SENDERS: usize = WRONG_TAGS as usize;

/// What to do after a check of an opening message (A1 or B1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Carry on: the message is dropped, or it is the one the session goes on with.
    Continue,
    /// End the session.
    End,
}

/// Counts wrong tags on opening messages.
#[derive(Debug, Default)]
pub struct WrongTags(u32);

impl WrongTags {
    /// A wrong tag was seen. It is ignored, until the eighth.
    pub fn wrong(&mut self) -> Verdict {
        self.0 += 1;
        if self.0 >= WRONG_TAGS {
            Verdict::End
        } else {
            Verdict::Continue
        }
    }

    pub fn count(&self) -> u32 {
        self.0
    }
}

/// Valid opening messages. The first is the session's; a different one ends it ("two answers"). What counts as the
/// same is the flow's: flow A compares the whole A1, flow B the sender's one-time key.
#[derive(Debug)]
pub struct Answers<K> {
    first: Option<K>,
}

impl<K> Default for Answers<K> {
    fn default() -> Self {
        Self { first: None }
    }
}

impl<K: PartialEq> Answers<K> {
    pub fn valid(&mut self, answer: K) -> Verdict {
        match &self.first {
            None => {
                self.first = Some(answer);
                Verdict::Continue
            }
            Some(first) if *first == answer => Verdict::Continue,
            Some(_) => Verdict::End,
        }
    }

    /// The code has been answered: in flow B it is used up and leaves the screen.
    pub fn answered(&self) -> bool {
        self.first.is_some()
    }
}

/// Sessions a Source starts or answers, over the last hour. One per device, kept by the app.
#[derive(Debug, Default)]
pub struct HourlyLimit(Mutex<VecDeque<Instant>>);

impl HourlyLimit {
    /// Counts a session that starts now, or refuses it when ten started in the last hour.
    pub fn try_start(&self, now: Instant) -> bool {
        let mut started = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        while started
            .front()
            .is_some_and(|first| now.saturating_duration_since(*first) >= HOUR)
        {
            started.pop_front();
        }
        if started.len() >= SESSIONS_PER_HOUR {
            return false;
        }
        started.push_back(now);
        true
    }
}

/// The one live session of a device. Starting a session ends the one before it.
#[derive(Debug, Clone)]
pub struct LiveSessions(Arc<watch::Sender<u64>>);

impl Default for LiveSessions {
    fn default() -> Self {
        Self(Arc::new(watch::channel(0).0))
    }
}

impl LiveSessions {
    pub fn begin(&self) -> LiveSession {
        let mut generation = 0;
        self.0.send_modify(|current| {
            *current += 1;
            generation = *current;
        });
        LiveSession {
            generation,
            changes: self.0.subscribe(),
        }
    }
}

/// A session's place as the live one.
#[derive(Debug)]
pub struct LiveSession {
    generation: u64,
    changes: watch::Receiver<u64>,
}

impl LiveSession {
    pub fn is_live(&self) -> bool {
        *self.changes.borrow() == self.generation
    }

    /// Resolves when another session started on this device.
    pub async fn superseded(&mut self) {
        let generation = self.generation;
        // The sender lives as long as the registry; if it went, nothing can start another session.
        let _ = self
            .changes
            .wait_for(|current| *current != generation)
            .await;
    }
}

/// When a stage of a session must be over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Deadline(pub Instant);

impl Deadline {
    pub fn after(duration: Duration) -> Self {
        Self(Instant::now() + duration)
    }

    pub fn passed(self) -> bool {
        Instant::now() >= self.0
    }

    pub fn remaining(self) -> Duration {
        self.0.saturating_duration_since(Instant::now())
    }
}
