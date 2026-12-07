// SPDX-License-Identifier: AGPL-3.0-only
//! The Android engine's order (#1050): started once, before any factory; the system's audio held for each call.

use std::sync::{Arc, Mutex, PoisonError};

use super::*;
use crate::calls::fake_media::FakeMedia;
use crate::calls::{CallDirection, CallState, MediaState};

/// What happened, in order: the engine's start, the system's audio, and factories.
#[derive(Default)]
struct Log(Mutex<Vec<&'static str>>);

impl Log {
    fn push(&self, what: &'static str) {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(what);
    }
    fn take(&self) -> Vec<&'static str> {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

/// An engine that writes each factory into the log, and makes a fake session (or fails, as without a microphone).
struct Factories {
    log: Arc<Log>,
    inner: Arc<dyn MediaEngine>,
}

impl MediaEngine for Factories {
    fn session(&self, call: &Call, peer: &str) -> Result<Arc<dyn MediaSession>, String> {
        self.log.push("factory");
        self.inner.session(call, peer)
    }
}

struct Audio {
    log: Arc<Log>,
    allowed: bool,
}

impl CallAudio for Audio {
    fn begin(&self) -> Result<(), String> {
        if !self.allowed {
            self.log.push("refused");
            return Err("the microphone was refused".to_owned());
        }
        self.log.push("begin");
        Ok(())
    }
    fn end(&self) {
        self.log.push("end");
    }
}

fn call() -> Call {
    Call {
        call_id: "call-1".into(),
        group_id_hex: "aa".into(),
        peer_account_id_hex: "bb".into(),
        direction: CallDirection::Outgoing,
        video: false,
        state: CallState::Connecting,
        invited_at_ms: 0,
        group: false,
        participants: Vec::new(),
        media: MediaState::Waiting,
    }
}

/// The session with `bb`, the other one in a call of two.
fn session(setup: &Setup) -> Result<Arc<dyn MediaSession>, String> {
    setup.engine.session(&call(), "bb")
}

struct Setup {
    start: &'static EngineStart,
    log: Arc<Log>,
    network: FakeMedia,
    engine: StartedEngine,
}

fn setup(allowed: bool, broken: bool) -> Setup {
    let start: &'static EngineStart = Box::leak(Box::new(EngineStart::new()));
    let log = Arc::new(Log::default());
    let network = FakeMedia::network();
    let inner = if broken {
        network.broken_engine()
    } else {
        network.engine()
    };
    let engine = StartedEngine::new(
        start,
        Arc::new(Factories {
            log: Arc::clone(&log),
            inner,
        }),
        Arc::new(Audio {
            log: Arc::clone(&log),
            allowed,
        }),
    );
    Setup {
        start,
        log,
        network,
        engine,
    }
}

fn started(setup: &Setup) -> bool {
    let log = Arc::clone(&setup.log);
    setup.start.start(move || {
        log.push("start");
        true
    })
}

#[test]
fn no_factory_is_made_before_the_engine_was_started() {
    let setup = setup(true, false);
    assert_eq!(session(&setup).err().as_deref(), Some(NOT_STARTED));
    assert!(
        setup.log.take().is_empty(),
        "neither a factory nor the audio"
    );

    assert!(started(&setup));
    let session = session(&setup).unwrap();
    assert_eq!(setup.log.take(), ["start", "begin", "factory"]);
    drop(session);
}

#[test]
fn the_engine_is_started_once_however_often_and_from_however_many_threads_it_is_asked() {
    let setup = setup(true, false);
    let starts = Arc::new(Mutex::new(0));
    std::thread::scope(|scope| {
        for _ in 0..8 {
            let starts = Arc::clone(&starts);
            scope.spawn(move || {
                assert!(setup.start.start(|| {
                    *starts.lock().unwrap() += 1;
                    true
                }));
            });
        }
    });
    assert_eq!(*starts.lock().unwrap(), 1);
    // The activity is created again (a rotation, a return): the engine is not started again.
    assert!(started(&setup));
    assert!(setup.log.take().is_empty(), "the later start did not run");
    assert!(setup.start.started());
}

#[test]
fn a_start_that_failed_is_not_tried_again_and_makes_no_factory() {
    let setup = setup(true, false);
    assert!(!setup.start.start(|| false));
    assert!(!started(&setup), "not run again");
    assert!(!setup.start.started());
    assert_eq!(session(&setup).err().as_deref(), Some(NOT_STARTED));
    assert!(setup.log.take().is_empty());
}

#[test]
fn a_call_holds_the_system_audio_until_it_closes_and_gives_it_back_once() {
    let setup = setup(true, false);
    started(&setup);
    setup.log.take();
    let session = session(&setup).unwrap();
    assert_eq!(setup.log.take(), ["begin", "factory"]);
    session.set_muted(true);
    let fake = &setup.network.sessions_of("call-1")[0];
    assert!(fake.is_muted(), "the session passes on to the engine's");
    session.close();
    assert!(fake.is_closed());
    assert_eq!(setup.log.take(), ["end"]);
    session.close();
    drop(session);
    assert!(setup.log.take().is_empty(), "given back once");
}

#[test]
fn a_call_that_is_dropped_without_closing_gives_the_audio_back() {
    let setup = setup(true, false);
    started(&setup);
    setup.log.take();
    drop(session(&setup).unwrap());
    assert_eq!(setup.log.take(), ["begin", "factory", "end"]);
}

/// A group call (#1013) has a session for each other member: the audio is set up with the first and given back with
/// the last, so one member leaving does not take the others' audio mode away.
#[test]
fn a_group_call_holds_the_system_audio_until_its_last_session_closes() {
    let setup = setup(true, false);
    started(&setup);
    setup.log.take();
    let mut group = call();
    group.group = true;
    let with_b = setup.engine.session(&group, "bb").unwrap();
    let with_c = setup.engine.session(&group, "cc").unwrap();
    let with_d = setup.engine.session(&group, "dd").unwrap();
    assert_eq!(setup.log.take(), ["begin", "factory", "factory", "factory"]);
    with_c.close();
    drop(with_b);
    assert!(setup.log.take().is_empty(), "D is still in the call");
    with_d.close();
    assert_eq!(setup.log.take(), ["end"]);
    // The next call sets the audio up again.
    drop(setup.engine.session(&group, "bb").unwrap());
    assert_eq!(setup.log.take(), ["begin", "factory", "end"]);
}

#[test]
fn a_refused_microphone_fails_the_call_before_any_factory() {
    let setup = setup(false, false);
    started(&setup);
    setup.log.take();
    assert!(session(&setup).is_err());
    assert_eq!(setup.log.take(), ["refused"]);
}

#[test]
fn a_factory_that_fails_gives_the_audio_back() {
    let setup = setup(true, true);
    started(&setup);
    setup.log.take();
    assert!(session(&setup).is_err());
    assert_eq!(setup.log.take(), ["begin", "factory", "end"]);
}
