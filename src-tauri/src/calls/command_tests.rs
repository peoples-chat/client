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
