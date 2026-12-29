// SPDX-License-Identifier: AGPL-3.0-only
// This app's own (docs/calls.md, "Media"): Pika carries call media over MoQ, and White Noise has no calls.
//! A two-person voice call between two installations of the back end over a relay on this machine: the call is placed,
//! taken, and its media set up by itself through offer and answer in the chat, with the certificate on the connection
//! checked. The engine here is the fake of `calls::fake_media`; `call_media_webrtc.rs` places the same call on Google's
//! libwebrtc (`npm run test:calls-media`). See docs/two-client-tests.md.

use std::sync::Arc;

use cgka_traits::GroupId;
use marmot_app::AppMessageQuery;
use pc_testkit::two_clients::{Client, TestRelay, group_of_two, scenario, wait_until};
use peoples_chat_lib::{
    calls::{
        Call, CallProblem, CallService, CallState, MediaEngine, MediaState,
        fake_media::FakeMedia,
        screen::{FakeScreen, ScreenSourceKind},
        signal::Signal,
        video::I420,
    },
    error::CommandError,
    subscriptions::OpenError,
};

fn calls_on(client: &Client, engine: Arc<dyn MediaEngine>) -> CallService {
    CallService::start_with_media(
        client.owner().clone(),
        client.account(),
        client.account(),
        engine,
    )
}

fn hex(group: &GroupId) -> String {
    hex::encode(group.as_slice())
}

fn the_call(service: &CallService, call_id: &str) -> Call {
    service
        .calls()
        .calls
        .into_iter()
        .find(|call| call.call_id == call_id)
        .expect("the call")
}

async fn media_is(service: &CallService, call_id: &str, media: MediaState) {
    wait_until("the media reaches the state", || {
        the_call(service, call_id).media == media
    })
    .await;
}

/// Alice calls Bob, and Bob takes the call once it rings. Answers the call's id.
async fn place(alice: &CallService, bob: &CallService, group: &GroupId) -> String {
    let call = alice
        .start_call(&hex(group), false)
        .await
        .expect("start the call");
    wait_until("the call rings", || {
        bob.calls()
            .calls
            .iter()
            .any(|c| c.call_id == call.call_id && c.state == CallState::Ringing)
    })
    .await;
    bob.accept_call(&call.call_id).await.expect("take the call");
    call.call_id
}

/// The types of the call signals stored at `client`.
fn signal_types(client: &Client, group: &GroupId) -> Vec<&'static str> {
    let query = AppMessageQuery {
        group_id_hex: Some(hex(group)),
        kinds: Some(vec![10]),
        limit: None,
    };
    client
        .lease()
        .runtime
        .messages_with_query(client.account(), query)
        .expect("read the messages")
        .iter()
        .filter_map(|message| Signal::parse(&message.plaintext))
        .map(|signal| signal.body.message_type())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_voice_call_connects_by_itself_mutes_and_hangs_up() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.engine()),
        );

        let call_id = place(&alice_calls, &bob_calls, &group).await;
        media_is(&alice_calls, &call_id, MediaState::Connected).await;
        media_is(&bob_calls, &call_id, MediaState::Connected).await;
        // One description each way set it up; nobody sent late candidates.
        wait_until("offer and answer are stored", || {
            signal_types(&bob, &group).len() == 4
        })
        .await;
        // MDK keeps them by second, so in no set order.
        let mut types = signal_types(&bob, &group);
        types.sort_unstable();
        assert_eq!(
            types,
            ["call.accept", "call.answer", "call.invite", "call.offer"]
        );

        let heard = bob_calls.media_stats(&call_id).await.expect("Bob's media");
        assert!(heard.audio_frames_received > 0 && heard.audio_level_dbfs > -30.0);
        alice_calls.set_muted(&call_id, true).expect("mute");
        let muted = bob_calls.media_stats(&call_id).await.expect("Bob's media");
        assert_eq!(
            muted.audio_level_dbfs,
            f64::NEG_INFINITY,
            "Bob hears silence"
        );
        alice_calls.set_muted(&call_id, false).expect("unmute");
        let back = bob_calls.media_stats(&call_id).await.expect("Bob's media");
        assert!(back.audio_level_dbfs > -30.0, "Bob hears Alice again");

        bob_calls.end_call(&call_id).await.expect("hang up");
        wait_until("Alice hears the end", || {
            matches!(
                the_call(&alice_calls, &call_id).state,
                CallState::Ended { .. }
            )
        })
        .await;
        wait_until("both connections are closed", || {
            network
                .sessions_of(&call_id)
                .iter()
                .all(|session| session.is_closed())
        })
        .await;
        assert_eq!(network.sessions_of(&call_id).len(), 2);
        assert!(alice_calls.media_stats(&call_id).await.is_none());
        assert!(matches!(
            alice_calls.set_muted(&call_id, true),
            Err(OpenError::Command(CommandError::Call {
                problem: CallProblem::NotFound
            }))
        ));
    })
    .await;
}

/// A picture of one colour as a JPEG, as the web view's camera sends it.
fn camera_picture(width: u32, height: u32) -> Vec<u8> {
    I420::from_rgb(
        width,
        height,
        &[40, 160, 90].repeat((width * height) as usize),
    )
    .to_jpeg()
    .expect("a JPEG")
}

fn refused_with(result: Result<(), OpenError>, problem: CallProblem) -> bool {
    matches!(result, Err(OpenError::Command(CommandError::Call { problem: p })) if p == problem)
}

#[tokio::test(flavor = "multi_thread")]
async fn the_camera_s_pictures_reach_the_other_side_once_the_call_is_connected() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.engine()),
        );
        let call = alice_calls
            .start_call(&hex(&group), true)
            .await
            .expect("start a video call");
        // Alice's camera is on from the start of her video call; a picture while it rings goes nowhere, and is no error.
        alice_calls
            .set_camera(&call.call_id, true)
            .expect("camera on while it rings");
        alice_calls
            .send_video(&call.call_id, &camera_picture(64, 48))
            .expect("a picture while it rings");
        wait_until("the call rings", || {
            bob_calls
                .calls()
                .calls
                .iter()
                .any(|c| c.call_id == call.call_id && c.state == CallState::Ringing)
        })
        .await;
        assert!(
            the_call(&bob_calls, &call.call_id).video,
            "Bob sees a video call"
        );
        bob_calls.accept_call(&call.call_id).await.expect("take it");
        media_is(&alice_calls, &call.call_id, MediaState::Connected).await;
        media_is(&bob_calls, &call.call_id, MediaState::Connected).await;
        assert!(
            bob_calls.pictures().borrow().is_empty(),
            "nothing arrived yet"
        );

        let mut seen = bob_calls.pictures();
        alice_calls
            .send_video(&call.call_id, &camera_picture(64, 48))
            .expect("a picture");
        let picture = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                if let Some(picture) = seen.borrow_and_update().get(alice.account()).cloned() {
                    return picture;
                }
                seen.changed().await.expect("Bob's pictures");
            }
        })
        .await
        .expect("Bob sees Alice's camera");
        assert_eq!(picture.call_id, call.call_id);
        assert_eq!(picture.account_id_hex, alice.account());
        assert_eq!((picture.picture.width, picture.picture.height), (64, 48));
        let stats = bob_calls.media_stats(&call.call_id).await.expect("media");
        assert_eq!(stats.video_frames_received, 1);
        // Bob's camera stayed off: his connection has it off, Alice's on.
        let sessions = network.sessions_of(&call.call_id);
        assert_eq!(
            sessions.iter().filter(|s| s.is_camera_on()).count(),
            1,
            "only Alice's camera is on"
        );

        // Alice turns her camera off: what the web view still sends goes nowhere.
        alice_calls
            .set_camera(&call.call_id, false)
            .expect("camera off");
        assert!(sessions.iter().all(|s| !s.is_camera_on()));
        alice_calls
            .send_video(&call.call_id, &camera_picture(64, 48))
            .expect("a late picture");
        let stats = bob_calls.media_stats(&call.call_id).await.expect("media");
        assert_eq!(stats.video_frames_received, 1, "no picture after Off");

        // What is not a JPEG of at most 1280×720 is refused.
        assert!(refused_with(
            alice_calls.send_video(&call.call_id, b"not a picture"),
            CallProblem::BadPicture
        ));
        assert!(refused_with(
            alice_calls.send_video(&call.call_id, &camera_picture(1920, 1080)),
            CallProblem::BadPicture
        ));

        // Once the call is over, its pictures are gone and no more are taken.
        alice_calls.end_call(&call.call_id).await.expect("hang up");
        wait_until("Bob's picture is gone", || {
            bob_calls.pictures().borrow().is_empty()
        })
        .await;
        assert!(refused_with(
            alice_calls.send_video(&call.call_id, &camera_picture(64, 48)),
            CallProblem::NotFound
        ));
        assert!(refused_with(
            alice_calls.set_camera(&call.call_id, true),
            CallProblem::NotFound
        ));
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_muted_while_it_rings_starts_muted() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.engine()),
        );
        let call = alice_calls
            .start_call(&hex(&group), false)
            .await
            .expect("start the call");
        alice_calls.set_muted(&call.call_id, true).expect("mute");
        wait_until("the call rings", || {
            bob_calls
                .calls()
                .calls
                .iter()
                .any(|c| c.state == CallState::Ringing)
        })
        .await;
        bob_calls.accept_call(&call.call_id).await.expect("take it");
        media_is(&bob_calls, &call.call_id, MediaState::Connected).await;
        let heard = bob_calls.media_stats(&call.call_id).await.expect("media");
        assert_eq!(heard.audio_level_dbfs, f64::NEG_INFINITY);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_certificate_other_than_the_signed_one_fails_the_call() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        // Alice's offer announces a certificate her connection does not have.
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.forging_engine()),
            calls_on(&bob, network.engine()),
        );
        let call_id = place(&alice_calls, &bob_calls, &group).await;
        media_is(&bob_calls, &call_id, MediaState::Failed).await;
        assert_eq!(the_call(&bob_calls, &call_id).state, CallState::Connecting);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_without_a_microphone_or_with_a_lost_connection_fails() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.broken_engine()),
        );
        let call_id = place(&alice_calls, &bob_calls, &group).await;
        media_is(&bob_calls, &call_id, MediaState::Failed).await;
        bob_calls.end_call(&call_id).await.expect("hang up");
        wait_until("Alice hears the end", || {
            matches!(
                the_call(&alice_calls, &call_id).state,
                CallState::Ended { .. }
            )
        })
        .await;

        // A second call connects, then the network goes away.
        drop(bob_calls);
        let bob_calls = calls_on(&bob, network.engine());
        let call_id = place(&alice_calls, &bob_calls, &group).await;
        media_is(&alice_calls, &call_id, MediaState::Connected).await;
        media_is(&bob_calls, &call_id, MediaState::Connected).await;
        network.cut();
        media_is(&alice_calls, &call_id, MediaState::Failed).await;
        media_is(&bob_calls, &call_id, MediaState::Failed).await;
    })
    .await;
}

/// The latest picture Bob sees of Alice, once it has the colour `rgb` (within a little, for the conversions).
async fn bob_sees(bob: &CallService, rgb: [u8; 3]) {
    let mut seen = bob.pictures();
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            // In a call of two, the one other picture is Alice's.
            if let Some(shown) = seen.borrow_and_update().values().next().cloned() {
                let got = shown.picture.to_rgb();
                if got[..3].iter().zip(rgb).all(|(g, w)| g.abs_diff(w) <= 8) {
                    return;
                }
            }
            seen.changed().await.expect("Bob's pictures");
        }
    })
    .await
    .unwrap_or_else(|_| panic!("Bob sees a picture of {rgb:?}"));
}

/// A screen of one colour, as the capturer gives it: blue, green, red, alpha.
fn screen_picture(width: u32, height: u32, [r, g, b]: [u8; 3]) -> I420 {
    let bgra = [b, g, r, 255].repeat((width * height) as usize);
    I420::from_bgra(width, height, width * 4, &bgra).expect("a picture of the screen")
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shared_screen_goes_on_the_video_track_in_place_of_the_camera_until_it_stops() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.engine()),
        );
        let screen = FakeScreen::new();
        alice_calls.use_screen_capture(Arc::new(screen.clone()));

        let sources = alice_calls.screen_sources().expect("the picker's sources");
        assert_eq!(
            sources.iter().map(|s| s.kind).collect::<Vec<_>>(),
            [ScreenSourceKind::Screen, ScreenSourceKind::Window],
            "screens first, then windows"
        );
        let call = alice_calls
            .start_call(&hex(&group), false)
            .await
            .expect("start a call");
        // Nothing can be shared while it rings.
        assert!(refused_with(
            alice_calls.share_screen(&call.call_id, "1").map(drop),
            CallProblem::WrongState
        ));
        wait_until("the call rings", || {
            bob_calls
                .calls()
                .calls
                .iter()
                .any(|c| c.call_id == call.call_id && c.state == CallState::Ringing)
        })
        .await;
        bob_calls.accept_call(&call.call_id).await.expect("take it");
        media_is(&alice_calls, &call.call_id, MediaState::Connected).await;
        media_is(&bob_calls, &call.call_id, MediaState::Connected).await;

        // Alice's camera is on and sends green; then she shares her screen, and Bob sees the screen, not the camera.
        alice_calls
            .set_camera(&call.call_id, true)
            .expect("camera on");
        alice_calls
            .send_video(&call.call_id, &camera_picture(64, 48))
            .expect("a picture of the camera");
        bob_sees(&bob_calls, [40, 160, 90]).await;
        let share = alice_calls
            .share_screen(&call.call_id, "1")
            .expect("share the screen");
        assert_eq!(share.source.kind, ScreenSourceKind::Screen);
        assert_eq!(
            alice_calls.calls().screen,
            Some(share.clone()),
            "the list says what is shared"
        );
        assert_eq!(screen.capturing(), Some(share.source.clone()));
        screen.send(Ok(screen_picture(2880, 1800, [200, 60, 30])));
        bob_sees(&bob_calls, [200, 60, 30]).await;
        let shown = bob_calls
            .pictures()
            .borrow()
            .values()
            .next()
            .cloned()
            .expect("a picture");
        assert_eq!(
            (shown.picture.width, shown.picture.height),
            (1152, 720),
            "the screen made to fit 720p"
        );
        // The camera's pictures go nowhere while the screen is shared, and its switch does not take the track away.
        alice_calls
            .send_video(&call.call_id, &camera_picture(64, 48))
            .expect("a picture of the camera while sharing");
        alice_calls
            .set_camera(&call.call_id, false)
            .expect("camera off while sharing");
        screen.send(Ok(screen_picture(64, 48, [30, 60, 200])));
        bob_sees(&bob_calls, [30, 60, 200]).await;
        assert_eq!(
            bob_calls.calls().screen,
            None,
            "Bob shares nothing: the list is this device's"
        );

        // Sharing a window instead stops the screen; Stop puts the camera back as its switch says: off.
        let window = alice_calls
            .share_screen(&call.call_id, "42")
            .expect("share a window");
        assert_eq!(window.source.title, "Notes");
        assert_eq!(screen.capturing(), Some(window.source.clone()));
        alice_calls.stop_screen(&call.call_id).expect("stop");
        assert_eq!(screen.capturing(), None);
        assert_eq!(alice_calls.calls().screen, None);
        let alice_session = network
            .sessions_of(&call.call_id)
            .into_iter()
            .find(|s| s.is_camera_on());
        assert!(
            alice_session.is_none(),
            "the camera stays off after sharing"
        );

        // A window that goes away ends the sharing by itself.
        alice_calls
            .share_screen(&call.call_id, "42")
            .expect("share the window again");
        screen.send(Err("the window was closed".to_owned()));
        wait_until("the list says nothing is shared", || {
            alice_calls.calls().screen.is_none()
        })
        .await;

        // A source that is not there, and a system that refuses, are said so.
        assert!(refused_with(
            alice_calls.share_screen(&call.call_id, "7").map(drop),
            CallProblem::ScreenUnavailable
        ));
        screen.deny(true);
        assert!(matches!(
            alice_calls.screen_sources(),
            Err(OpenError::Command(CommandError::Call {
                problem: CallProblem::NoScreenAccess
            }))
        ));
        assert!(refused_with(
            alice_calls.share_screen(&call.call_id, "1").map(drop),
            CallProblem::NoScreenAccess
        ));
        screen.deny(false);

        // The end of the call stops what is shared.
        alice_calls
            .share_screen(&call.call_id, "1")
            .expect("share again");
        bob_calls
            .end_call(&call.call_id)
            .await
            .expect("Bob hangs up");
        wait_until("sharing stops with the call", || {
            alice_calls.calls().screen.is_none() && screen.capturing().is_none()
        })
        .await;
        assert!(refused_with(
            alice_calls.stop_screen(&call.call_id),
            CallProblem::NotFound
        ));
    })
    .await;
}
