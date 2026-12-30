// SPDX-License-Identifier: AGPL-3.0-only
//! The call commands' wire shapes. The commands themselves are tested between two clients: tests/calls.rs.

use serde_json::json;

use crate::calls::{CallSignal, Candidate};
use crate::error::CommandError;

#[test]
fn a_media_signal_comes_from_the_front_end_tagged_by_type() {
    let offer: CallSignal = serde_json::from_value(json!({
        "type": "offer",
        "sdp": "v=0",
        "candidates": [{ "mid": "0", "mline": 0, "candidate": "candidate:1" }],
    }))
    .unwrap();
    assert_eq!(
        offer,
        CallSignal::Offer {
            to: None,
            sdp: "v=0".into(),
            candidates: vec![Candidate {
                mid: "0".into(),
                mline: 0,
                candidate: "candidate:1".into()
            }],
        }
    );
    // In a group call it names the member it is for (#1013).
    let late: CallSignal =
        serde_json::from_value(json!({ "type": "candidates", "to": "bb", "candidates": [] }))
            .unwrap();
    assert_eq!(
        late,
        CallSignal::Candidates {
            to: Some("bb".into()),
            candidates: vec![]
        }
    );
    assert_eq!(
        format!("{offer:?}"),
        "CallSignal { .. }",
        "SDP is not logged"
    );
}

#[test]
fn a_refused_microphone_refuses_the_call_and_a_system_that_asks_itself_lets_it_go_on() {
    use super::microphone_allows;
    use crate::subscriptions::OpenError;

    assert!(microphone_allows(Some(true)).is_ok());
    // A computer and iOS ask when the call opens the microphone; a phone that did not answer leaves it to the call.
    assert!(microphone_allows(None).is_ok());
    let Err(OpenError::Command(refused)) = microphone_allows(Some(false)) else {
        panic!("the call goes on without a microphone");
    };
    assert_eq!(
        serde_json::to_value(refused).unwrap(),
        json!({ "code": "Call", "problem": "noMicrophone" })
    );
}

#[test]
fn the_call_logs_query_and_page_cross_in_camel_case() {
    use crate::calls::history::{CallLogEntry, CallLogOutcome, CallLogPage, CallLogQuery};
    use crate::calls::{CallDirection, CallLogRevision};

    let query: CallLogQuery = serde_json::from_value(json!({
        "missedOnly": true,
        "after": { "startedAtMs": 5, "callId": "k1" },
    }))
    .unwrap();
    assert!(query.missed_only);
    assert_eq!(
        query.after.as_ref().map(|after| after.started_at_ms),
        Some(5)
    );
    assert_eq!(query.group_id_hex, None);
    assert_eq!(query.limit, None);
    let empty: CallLogQuery = serde_json::from_value(json!({})).unwrap();
    assert!(!empty.missed_only);

    let page = CallLogPage {
        entries: vec![CallLogEntry {
            call_id: "k1".into(),
            group_id_hex: "c1".into(),
            direction: CallDirection::Incoming,
            video: true,
            outcome: CallLogOutcome::NotAnswered,
            started_at_ms: 5,
            duration_secs: None,
            peer_account_id_hex: None,
        }],
        next: None,
    };
    assert_eq!(
        serde_json::to_value(&page).unwrap(),
        json!({
            "entries": [{
                "callId": "k1",
                "groupIdHex": "c1",
                "direction": "incoming",
                "video": true,
                "outcome": "notAnswered",
                "startedAtMs": 5,
                "durationSecs": null,
                "peerAccountIdHex": null,
            }],
            "next": null,
        })
    );
    assert_eq!(
        format!("{page:?}"),
        "CallLogPage { .. }",
        "who called is not logged"
    );
    assert_eq!(
        serde_json::to_value(CallLogRevision::of(u64::from(u32::MAX) + 3)).unwrap(),
        json!({ "revision": 2 })
    );
}

#[test]
fn a_refused_call_command_has_its_own_code_and_problem() {
    let error = CommandError::Call {
        problem: crate::calls::CallProblem::NotOneToOne,
    };
    assert_eq!(error.code(), "Call");
    assert_eq!(
        serde_json::to_value(error).unwrap(),
        json!({ "code": "Call", "problem": "notOneToOne" })
    );
}

#[test]
fn a_picture_that_cannot_be_sent_has_its_own_problem() {
    let error = CommandError::Call {
        problem: crate::calls::CallProblem::BadPicture,
    };
    assert_eq!(
        serde_json::to_value(error).unwrap(),
        json!({ "code": "Call", "problem": "badPicture" })
    );
}

#[tokio::test]
async fn the_other_side_s_pictures_reach_the_web_view_as_jpegs_of_their_call_at_most_15_a_second() {
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use base64::Engine as _;
    use tokio::sync::watch;

    use crate::calls::{CallPicture, CallPictures, RemotePicture, video::I420};
    use crate::subscriptions::{Received, SubscriptionSource};

    let (pictures, receiver) = watch::channel(crate::calls::RemotePictures::new());
    let mut source = CallPictures::new(receiver, "this".into());
    let seq = std::sync::atomic::AtomicU64::new(0);
    let picture = |call_id: &str| {
        let picture = RemotePicture {
            call_id: call_id.into(),
            account_id_hex: "bb".into(),
            picture: Arc::new(I420::from_rgb(16, 8, &[200, 30, 30].repeat(16 * 8))),
            seq: seq.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1,
        };
        [("bb".to_owned(), picture)].into_iter().collect()
    };
    let received = |item: Received<Option<CallPicture>>| match item {
        Received::Item(Some(picture)) => picture,
        _ => panic!("a picture"),
    };

    // Another call's picture is not this call's.
    pictures.send_replace(picture("another"));
    let quiet = tokio::time::timeout(Duration::from_millis(100), source.recv()).await;
    assert!(quiet.is_err(), "nothing of another call");

    // The turn of the next picture starts when the first one is taken, which is after this (and after its JPEG on a
    // busy machine): measure from here, so that a slow encoding cannot use up the wait.
    let start = Instant::now();
    pictures.send_replace(picture("this"));
    let first = received(source.recv().await);
    assert_eq!(
        (first.call_id.as_str(), first.width, first.height),
        ("this", 16, 8)
    );
    assert_eq!(first.account_id_hex, "bb", "whose camera it is");
    let jpeg = base64::engine::general_purpose::STANDARD
        .decode(&first.jpeg_base64)
        .unwrap();
    assert_eq!(I420::from_jpeg(&jpeg).unwrap().width, 16);
    assert_eq!(
        format!("{first:?}"),
        "CallPicture { .. }",
        "pictures are not logged"
    );

    pictures.send_replace(picture("this"));
    received(source.recv().await);
    assert!(
        start.elapsed() >= Duration::from_millis(1000 / crate::calls::PICTURES_PER_SECOND),
        "the next picture waits for its turn"
    );
}

/// In a group call (#1013) each of the others' cameras gets its turn: a camera that sends often does not crowd out
/// another, and each goes at most 15 times a second.
#[tokio::test]
async fn in_a_group_call_each_camera_reaches_the_web_view_in_turn() {
    use std::sync::Arc;
    use std::time::Duration;

    use tokio::sync::watch;

    use crate::calls::{CallPictures, RemotePicture, RemotePictures, video::I420};
    use crate::subscriptions::{Received, SubscriptionSource};

    let picture = |account: &str, seq: u64| RemotePicture {
        call_id: "this".into(),
        account_id_hex: account.into(),
        picture: Arc::new(I420::from_rgb(8, 8, &[30, 200, 30].repeat(64))),
        seq,
    };
    let (pictures, receiver) = watch::channel(RemotePictures::new());
    let mut source = CallPictures::new(receiver, "this".into());
    pictures.send_modify(|all| {
        all.insert("bb".into(), picture("bb", 1));
        all.insert("cc".into(), picture("cc", 1));
    });
    let mut seen = Vec::new();
    for _ in 0..2 {
        match source.recv().await {
            Received::Item(Some(picture)) => seen.push(picture.account_id_hex),
            _ => panic!("a picture"),
        }
    }
    seen.sort();
    assert_eq!(seen, ["bb", "cc"], "one of each");
    // B sends another at once, and C one a moment later: each arrives once its turn came.
    pictures.send_modify(|all| {
        all.insert("bb".into(), picture("bb", 2));
    });
    tokio::time::sleep(Duration::from_millis(
        1000 / crate::calls::PICTURES_PER_SECOND + 10,
    ))
    .await;
    pictures.send_modify(|all| {
        all.insert("cc".into(), picture("cc", 2));
    });
    let next = |item: Received<_>| match item {
        Received::Item(Some(picture)) => {
            let picture: crate::calls::CallPicture = picture;
            picture.account_id_hex
        }
        _ => panic!("a picture"),
    };
    let mut both = vec![next(source.recv().await), next(source.recv().await)];
    both.sort();
    assert_eq!(both, ["bb", "cc"]);
    // Nothing new: nothing comes.
    let quiet = tokio::time::timeout(Duration::from_millis(150), source.recv()).await;
    assert!(quiet.is_err());
}

/// The app offers calls where the build has a media engine (#997), Android's too once the activity started the engine
/// (#1050; `android.rs`, not run on the host). Which builds have one is the app's to say, and tested there
/// (src-tauri/src/calls/mod.rs).
/// A core that was given its engine carries its calls on it, whatever the build has: so the development host offers
/// calls in a build without libwebrtc, and none, without a microphone, in a build with it.
#[test]
fn a_core_that_was_given_its_engine_offers_the_calls_that_one_carries() {
    use crate::{
        calls::{MediaEngine, fake_media::FakeMedia, media::NoEngine},
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    let with = |engine: std::sync::Arc<dyn MediaEngine>| {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let owner = RuntimeOwner::new(MarmotHost::new(None, config));
        let told = std::sync::Arc::new(|_: crate::ports::CoreEvent| {});
        let about = crate::api::app::AppInfo {
            version: "1.0.0".into(),
            mdk_version: "1.0.0".into(),
            mdk_commit: "0000000".into(),
        };
        crate::Core::builder(owner, about, told)
            .media_engine(engine)
            .build()
    };
    assert!(super::calls_available(&with(FakeMedia::network().engine())));
    assert!(!super::calls_available(&with(std::sync::Arc::new(
        NoEngine
    ))));
}

#[test]
fn calls_are_offered_where_the_build_has_an_engine() {
    let core = crate::api::chats::command_tests::unopened_core();
    #[cfg(not(target_os = "android"))]
    assert_eq!(
        super::calls_available(&core),
        crate::calls::media::HAS_ENGINE
    );
}
