// SPDX-License-Identifier: AGPL-3.0-only
// This app's own (docs/calls.md, "Media"), from the calls spike's calls (calls-spike/tests/spike.rs). Pika carries call
// media over MoQ, and White Noise has no calls.
//! The app's media engine on Google's libwebrtc. Each side sends a tone instead of its microphone (factory machines have
//! none) and measures what arrives. With the feature `calls-media`, which the app turns on: `npm run verify` runs them, and
//! `npm run test:calls-media` runs only the call tests (docs/calls.md, "How a build gets the engine").
//!
//! - Two peer connections set up by `media::connect`, their signals passed between two call lists as the chat would
//!   pass them: one offer, one answer, the certificate checked, audio both ways, Mute.
//! - Two such calls in a row on one engine, as the app's one engine per process makes them: each carries audio.
//! - The same call between two installations over a relay, through MDK, audio both ways. It needs libwebrtc's BoringSSL
//!   renamed apart from SQLCipher's OpenSSL (docs/calls.md; the app's tests/ssl_symbols.rs).
#![cfg(feature = "calls-media")]

use std::sync::Arc;
use std::time::Duration;

use cgka_traits::GroupId;
use pc_domain::calls::{
    Call, CallDirection, CallList, CallService, CallSignal, CallState, MediaEngine, MediaSession,
    MediaState, Participant, RemoteMedia,
    media::connect,
    video::I420,
    webrtc::{AudioInput, Engine, Options},
};
use pc_testkit::two_clients::{Client, TestRelay, group_of_two, scenario, wait_until};
use tokio::sync::watch;

/// The engine of this process, as the app has one: no STUN, as one machine needs none. Both sides of a call in one
/// process share it; each side's peer connection gets a factory of its own.
fn engine() -> Arc<dyn MediaEngine> {
    static ENGINE: std::sync::OnceLock<Arc<dyn MediaEngine>> = std::sync::OnceLock::new();
    Arc::clone(ENGINE.get_or_init(|| {
        Arc::new(Engine::new(Options {
            stun: Vec::new(),
            audio: AudioInput::Tone,
        }))
    }))
}

/// Who each side connects with: the other side.
const PEER: &str = "bb";

fn call(direction: CallDirection) -> Call {
    Call {
        call_id: "call-1".into(),
        group_id_hex: "aa".into(),
        peer_account_id_hex: PEER.into(),
        direction,
        video: false,
        state: CallState::Connecting,
        invited_at_ms: 0,
        group: false,
        participants: vec![Participant {
            account_id_hex: PEER.into(),
            joined_at_ms: 0,
            remote: RemoteMedia::default(),
            media: MediaState::Waiting,
        }],
        media: MediaState::Waiting,
    }
}

/// What a signal one side sends does to the other side's list, as the signalling would.
fn deliver(to: &watch::Sender<CallList>, signal: CallSignal, forge: bool) {
    to.send_modify(|list| {
        let remote = &mut list.calls[0].participants[0].remote;
        match signal {
            CallSignal::Offer {
                sdp, candidates, ..
            }
            | CallSignal::Answer {
                sdp, candidates, ..
            } => {
                // A forged signal names another certificate than the one the connection will show.
                let sdp = if forge {
                    sdp.lines()
                        .map(|line| {
                            if line.starts_with("a=fingerprint:sha-256 ") {
                                "a=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF"
                            } else {
                                line
                            }
                        })
                        .collect::<Vec<_>>()
                        .join("\r\n")
                        + "\r\n"
                } else {
                    sdp
                };
                remote.sdp = Some(sdp);
                remote.candidates.extend(candidates);
            }
            CallSignal::Candidates { candidates, .. } => remote.candidates.extend(candidates),
        }
    });
}

/// Connects a caller and a callee on two engines; `forge_offer` changes the certificate the offer names on its way.
async fn call_between(
    forge_offer: bool,
) -> (
    Arc<dyn MediaSession>,
    Arc<dyn MediaSession>,
    Result<(), String>,
    Result<(), String>,
) {
    let (caller_list, callee_list) = (
        watch::channel(CallList {
            calls: vec![call(CallDirection::Outgoing)],
            ..CallList::default()
        })
        .0,
        watch::channel(CallList {
            calls: vec![call(CallDirection::Incoming)],
            ..CallList::default()
        })
        .0,
    );
    let (outgoing, incoming) = (call(CallDirection::Outgoing), call(CallDirection::Incoming));
    let caller = engine()
        .session(&outgoing, PEER)
        .expect("the caller's session");
    let callee = engine()
        .session(&incoming, PEER)
        .expect("the callee's session");
    let (a, b) = tokio::time::timeout(Duration::from_secs(30), async {
        tokio::join!(
            connect(
                caller.as_ref(),
                &outgoing,
                PEER,
                true,
                caller_list.subscribe(),
                |signal| {
                    deliver(&callee_list, signal, forge_offer);
                    async { Ok(()) }
                }
            ),
            connect(
                callee.as_ref(),
                &incoming,
                PEER,
                false,
                callee_list.subscribe(),
                |signal| {
                    deliver(&caller_list, signal, false);
                    async { Ok(()) }
                }
            ),
        )
    })
    .await
    .unwrap_or_else(|_| (Err("timed out".to_owned()), Err("timed out".to_owned())));
    (caller, callee, a, b)
}

/// The level of what `session` heard over the next second.
async fn level_over_a_second(session: &dyn MediaSession) -> f64 {
    session.stats().await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    session.stats().await.audio_level_dbfs
}

#[tokio::test(flavor = "multi_thread")]
async fn two_peer_connections_connect_check_their_certificates_carry_audio_and_mute() {
    let (caller, callee, a, b) = call_between(false).await;
    assert_eq!(a, Ok(()), "the caller's connection is up and checked");
    assert_eq!(b, Ok(()), "the callee's connection is up and checked");

    // The tone is sent at -10 dBFS; Opus and the audio processing take a little off.
    for (who, session) in [("the caller", &caller), ("the callee", &callee)] {
        let level = level_over_a_second(session.as_ref()).await;
        assert!(level > -30.0, "{who} hears the other side at {level} dBFS");
        assert!(session.stats().await.audio_frames_received > 50);
    }

    caller.set_muted(true);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let muted = level_over_a_second(callee.as_ref()).await;
    assert!(muted < -60.0, "the callee hears silence, not {muted} dBFS");
    caller.set_muted(false);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let back = level_over_a_second(callee.as_ref()).await;
    assert!(
        back > -30.0,
        "the callee hears the caller again at {back} dBFS"
    );

    caller.close();
    tokio::time::timeout(Duration::from_secs(30), callee.lost())
        .await
        .expect("the callee sees the connection go");
    callee.close();
}

/// A picture of one colour, as the web view's camera would send it.
fn solid(width: u32, height: u32, rgb: [u8; 3]) -> I420 {
    I420::from_rgb(width, height, &rgb.repeat((width * height) as usize))
}

/// Sends `picture` 15 times a second on `from` until `to` shows a picture of its size, and answers that picture.
async fn camera_until_seen(
    from: &dyn MediaSession,
    to: &dyn MediaSession,
    picture: &I420,
) -> Arc<I420> {
    let mut seen = to.remote_video();
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            from.send_video(picture).expect("send a picture");
            tokio::time::sleep(Duration::from_millis(66)).await;
            if let Some(shown) = seen.borrow_and_update().clone()
                && (shown.width, shown.height) == (picture.width, picture.height)
            {
                return shown;
            }
        }
    })
    .await
    .expect("the picture arrives")
}

#[tokio::test(flavor = "multi_thread")]
async fn the_camera_s_pictures_go_both_ways_on_the_video_track_without_a_new_offer() {
    let (caller, callee, a, b) = call_between(false).await;
    assert_eq!((a, b), (Ok(()), Ok(())));
    // Both cameras are off: pictures sent meanwhile go nowhere, though the video track was there from the start.
    let red = solid(320, 240, [220, 40, 40]);
    for _ in 0..15 {
        caller
            .send_video(&red)
            .expect("a picture while the camera is off");
        tokio::time::sleep(Duration::from_millis(66)).await;
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(callee.remote_video().borrow().is_none());
    assert_eq!(callee.stats().await.video_frames_received, 0);

    // The caller turns the camera on: the offer and answer of the call carry it, no other signal is needed.
    caller.set_camera(true).expect("camera on");
    let shown = camera_until_seen(caller.as_ref(), callee.as_ref(), &red).await;
    let rgb = shown.to_rgb();
    let centre = ((120 * 320 + 160) * 3) as usize;
    let pixel = &rgb[centre..centre + 3];
    assert!(
        pixel[0] > 150 && pixel[1] < 100 && pixel[2] < 100,
        "the callee sees red, not {pixel:?}"
    );
    assert!(callee.stats().await.video_frames_received > 0);

    // And the callee's camera reaches the caller.
    callee.set_camera(true).expect("camera on");
    let blue = solid(320, 240, [30, 60, 220]);
    let back = camera_until_seen(callee.as_ref(), caller.as_ref(), &blue).await;
    let rgb = back.to_rgb();
    assert!(rgb[centre + 2] > 150, "the caller sees blue");

    // The caller turns the camera off: no more pictures arrive, also when the web view sends one late.
    caller.set_camera(false).expect("camera off");
    tokio::time::sleep(Duration::from_millis(500)).await;
    let before = callee.stats().await.video_frames_received;
    for _ in 0..15 {
        caller
            .send_video(&red)
            .expect("a picture after the camera went off");
        tokio::time::sleep(Duration::from_millis(66)).await;
    }
    assert_eq!(callee.stats().await.video_frames_received, before);

    caller.close();
    callee.close();
}

/// The app keeps one engine per process (`media::default_engine`), so a user's second call runs on the engine of the
/// first: it hears as the first did. Each round ends as a call ends, the caller hanging up.
#[tokio::test(flavor = "multi_thread")]
async fn a_second_call_on_the_same_engine_carries_audio_as_the_first() {
    for round in ["first", "second"] {
        let (caller, callee, a, b) = call_between(false).await;
        assert_eq!(a, Ok(()), "the {round} call: the caller's connection");
        assert_eq!(b, Ok(()), "the {round} call: the callee's connection");
        for (who, session) in [("the caller", &caller), ("the callee", &callee)] {
            let level = level_over_a_second(session.as_ref()).await;
            let frames = session.stats().await.audio_frames_received;
            assert!(
                level > -30.0,
                "the {round} call: {who} hears the other side at {level} dBFS, in {frames} frames"
            );
        }
        caller.close();
        tokio::time::timeout(Duration::from_secs(30), callee.lost())
            .await
            .expect("the callee sees the call end");
        callee.close();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_offer_that_names_another_certificate_does_not_connect() {
    let (caller, callee, _, b) = call_between(true).await;
    assert!(b.is_err(), "the callee refuses: {b:?}");
    caller.close();
    callee.close();
}

/// A group call of three installations (#1013): each connects with the other two on the engine, and hears both.
#[tokio::test(flavor = "multi_thread")]
async fn a_group_call_of_three_installations_carries_audio_each_to_each() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let carol = Client::with_account(&relay).await;
        let group: GroupId = alice.create_group("Three", &[&bob, &carol]).await;
        bob.accept_invite(&group).await;
        carol.accept_invite(&group).await;
        let calls_on = |client: &Client| {
            CallService::start_with_media(
                client.owner().clone(),
                client.account(),
                client.account(),
                engine(),
            )
        };
        let people = [
            (&alice, calls_on(&alice)),
            (&bob, calls_on(&bob)),
            (&carol, calls_on(&carol)),
        ];
        let started = people[0]
            .1
            .start_call(&hex::encode(group.as_slice()), false)
            .await
            .expect("start the group call");
        for (_, service) in &people[1..] {
            wait_until("the call rings", || {
                service
                    .calls()
                    .calls
                    .iter()
                    .any(|c| c.state == CallState::Ringing)
            })
            .await;
            service
                .accept_call(&started.call_id)
                .await
                .expect("take the call");
        }
        let all_up = |service: &CallService| {
            service.calls().calls.iter().any(|c| {
                c.call_id == started.call_id
                    && c.participants.len() == 2
                    && c.participants
                        .iter()
                        .all(|p| p.media != MediaState::Waiting)
            })
        };
        for (_, service) in &people {
            wait_until("both connections are up and checked", || all_up(service)).await;
            let call = service
                .calls()
                .calls
                .into_iter()
                .find(|c| c.call_id == started.call_id)
                .expect("the call");
            assert!(
                call.participants
                    .iter()
                    .all(|p| p.media == MediaState::Connected),
                "every connection connected"
            );
        }
        // Each hears each of the others' tone (-10 dBFS) over a second.
        for (me, service) in &people {
            for (other, _) in people
                .iter()
                .filter(|(other, _)| other.account() != me.account())
            {
                service
                    .media_stats_from(&started.call_id, other.account())
                    .await
                    .expect("a connection");
                tokio::time::sleep(Duration::from_secs(1)).await;
                let heard = service
                    .media_stats_from(&started.call_id, other.account())
                    .await
                    .expect("a connection");
                assert!(
                    heard.audio_frames_received > 50 && heard.audio_level_dbfs > -30.0,
                    "{} hears {} at {} dBFS",
                    me.account(),
                    other.account(),
                    heard.audio_level_dbfs
                );
            }
        }
    })
    .await;
}

/// Two installations, each with its own database (SQLCipher on OpenSSL) and the engine (BoringSSL, renamed) in one process:
/// it aborted as the first database opened until #1048.
#[tokio::test(flavor = "multi_thread")]
async fn a_voice_call_between_two_installations_carries_audio() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group: GroupId = group_of_two(&alice, &bob).await;
        let calls_on = |client: &Client| {
            CallService::start_with_media(
                client.owner().clone(),
                client.account(),
                client.account(),
                engine(),
            )
        };
        let (alice_calls, bob_calls) = (calls_on(&alice), calls_on(&bob));
        let started = alice_calls
            .start_call(&hex::encode(group.as_slice()), false)
            .await
            .expect("start the call");
        wait_until("the call rings", || {
            bob_calls
                .calls()
                .calls
                .iter()
                .any(|c| c.state == CallState::Ringing)
        })
        .await;
        bob_calls
            .accept_call(&started.call_id)
            .await
            .expect("take the call");
        let media_of = |service: &CallService| {
            service
                .calls()
                .calls
                .into_iter()
                .find(|c| c.call_id == started.call_id)
                .map(|c| c.media)
        };
        for service in [&alice_calls, &bob_calls] {
            wait_until("the connection is up and checked", || {
                media_of(service) != Some(MediaState::Waiting)
            })
            .await;
            assert_eq!(media_of(service), Some(MediaState::Connected));
        }
        // Audio both ways: each side hears the other's tone (-10 dBFS) over a second.
        for (who, service) in [("Alice", &alice_calls), ("Bob", &bob_calls)] {
            service.media_stats(&started.call_id).await.expect("media");
            tokio::time::sleep(Duration::from_secs(1)).await;
            let heard = service.media_stats(&started.call_id).await.expect("media");
            assert!(heard.audio_frames_received > 50, "{who} hears frames");
            assert!(
                heard.audio_level_dbfs > -30.0,
                "{who} hears the other side at {} dBFS",
                heard.audio_level_dbfs
            );
        }
    })
    .await;
}
