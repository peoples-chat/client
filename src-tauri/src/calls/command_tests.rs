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
            sdp: "v=0".into(),
            candidates: vec![Candidate {
                mid: "0".into(),
                mline: 0,
                candidate: "candidate:1".into()
            }],
        }
    );
    let late: CallSignal =
        serde_json::from_value(json!({ "type": "candidates", "candidates": [] })).unwrap();
    assert_eq!(late, CallSignal::Candidates { candidates: vec![] });
    assert_eq!(
        format!("{offer:?}"),
        "CallSignal { .. }",
        "SDP is not logged"
    );
}

#[test]
fn a_refused_microphone_refuses_the_call_and_a_system_that_asks_itself_lets_it_go_on() {
    use tauri_plugin_phone::Error;

    use super::microphone_allows;
    use crate::subscriptions::OpenError;

    assert!(microphone_allows(Ok(true)).is_ok());
    // A computer and iOS ask when the call opens the microphone; a phone that did not answer leaves it to the call.
    assert!(microphone_allows(Err(Error::Unsupported)).is_ok());
    assert!(microphone_allows(Err(Error::Native)).is_ok());
    let Err(OpenError::Command(refused)) = microphone_allows(Ok(false)) else {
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

    let (pictures, receiver) = watch::channel(None);
    let mut source = CallPictures {
        pictures: receiver,
        call_id: "this".into(),
        last: None,
    };
    let picture = |call_id: &str| {
        Some(RemotePicture {
            call_id: call_id.into(),
            picture: Arc::new(I420::from_rgb(16, 8, &[200, 30, 30].repeat(16 * 8))),
        })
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

/// The app offers calls where the build has a media engine (#997): every build with `calls-media`, Android's too once
/// the activity started the engine (#1050; `android.rs`, not run on the host).
#[test]
fn calls_are_offered_where_the_build_has_an_engine() {
    assert!(crate::calls::media::HAS_ENGINE == cfg!(feature = "calls-media"));
    #[cfg(not(target_os = "android"))]
    assert_eq!(super::calls_available(), cfg!(feature = "calls-media"));
    #[cfg(all(feature = "calls-media", target_os = "macos"))]
    assert!(super::calls_available(), "a Mac build makes calls");
}
