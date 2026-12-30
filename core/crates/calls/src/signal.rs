// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: crates/pika-marmot-runtime/src/call.rs (CallEnvelope, parse_call_signal,
// build_call_signal_json), by way of the spike's calls-spike/src/signal.rs. White Noise has no calls.
//! Call signals in Pika's envelope, as the content of a Marmot application message of kind 10. Pika's four types keep
//! its names and reasons; `call.offer`, `call.answer` and `call.candidates` are ours, because Pika carries media over
//! MoQ relays and has no SDP. See docs/calls.md.

use serde::{Deserialize, Serialize};

/// Pika's namespace and version: a signal with another one is not a call signal.
pub const NAMESPACE: &str = "pika.call";
pub const VERSION: u8 = 1;
/// Pika's Marmot application message kind for call signals (`CALL_SIGNAL_KIND_NUM`).
pub const KIND: u16 = 10;

/// One gathered ICE candidate, as `RTCIceCandidate` names its parts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct Candidate {
    pub mid: String,
    pub mline: i32,
    pub candidate: String,
}

/// One who is in a group call, and when they joined: what a "Ring again" invite carries (#1067).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InCall {
    /// Their account id, lowercase hex.
    pub id: String,
    /// When they joined, by their clock: as `Participant::joined_at_ms`.
    pub at: i64,
}

/// What a signal says.
#[derive(Debug, Clone, PartialEq)]
pub enum Body {
    /// The caller rings. Pika's body holds MoQ session parameters; ours says whether the call is a video call.
    Invite {
        video: bool,
        /// Whether the chat has more than two members: a group call (#1013), whose line in the chat stands at its last
        /// `call.end` rather than its first (`line.rs`). Not sent for a call of two, as before the mesh.
        group: bool,
        /// Empty in the invite that starts a call. In "Ring again" (#1067), which one who is in a group call sends under
        /// its `call_id`: everyone in the call, the sender too, with when they joined. A member added to the group after
        /// the first invite cannot read that one (MLS), and learns from this whom to answer once they join.
        in_call: Vec<InCall>,
    },
    /// The callee took the call.
    Accept,
    Reject {
        reason: String,
    },
    End {
        reason: String,
    },
    /// The SDP of the member of a pair who joined first, sent once gathering is complete, with every candidate it found.
    /// `to` names the member it is for, because every member of a group receives it (#1013); `None` from a build before
    /// the mesh, which only called in chats of two.
    Offer {
        to: Option<String>,
        sdp: String,
        candidates: Vec<Candidate>,
    },
    /// The other member's SDP, likewise.
    Answer {
        to: Option<String>,
        sdp: String,
        candidates: Vec<Candidate>,
    },
    /// Candidates found after the offer or answer went out: at most one or two such messages, never one per candidate.
    Candidates {
        to: Option<String>,
        candidates: Vec<Candidate>,
    },
}

impl Body {
    /// The member a media signal is for; `None` for the other types, and from builds before the mesh.
    pub fn to(&self) -> Option<&str> {
        match self {
            Body::Offer { to, .. } | Body::Answer { to, .. } | Body::Candidates { to, .. } => {
                to.as_deref()
            }
            _ => None,
        }
    }

    pub fn message_type(&self) -> &'static str {
        match self {
            Body::Invite { .. } => "call.invite",
            Body::Accept => "call.accept",
            Body::Reject { .. } => "call.reject",
            Body::End { .. } => "call.end",
            Body::Offer { .. } => "call.offer",
            Body::Answer { .. } => "call.answer",
            Body::Candidates { .. } => "call.candidates",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Signal {
    pub call_id: String,
    pub ts_ms: i64,
    pub body: Body,
}

/// Pika's `CallEnvelope`, field for field: the type travels as `type`, and `from` is optional. This app never sends
/// `from`: the MLS group says who sent a message.
#[derive(Serialize, Deserialize)]
struct Envelope {
    v: u8,
    ns: String,
    #[serde(rename = "type")]
    message_type: String,
    call_id: String,
    ts_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    body: serde_json::Value,
}

#[derive(Serialize, Deserialize)]
struct InviteBody {
    #[serde(default)]
    video: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    group: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    in_call: Vec<InCall>,
}

#[derive(Serialize, Deserialize)]
struct ReasonBody {
    reason: String,
}

#[derive(Serialize, Deserialize)]
struct SdpBody {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    sdp: String,
    #[serde(default)]
    candidates: Vec<Candidate>,
}

#[derive(Serialize, Deserialize)]
struct CandidatesBody {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    candidates: Vec<Candidate>,
}

fn value(body: impl Serialize) -> serde_json::Value {
    serde_json::to_value(body).expect("strings and numbers serialize")
}

impl Signal {
    pub fn to_json(&self) -> String {
        let body = match &self.body {
            Body::Invite {
                video,
                group,
                in_call,
            } => value(InviteBody {
                video: *video,
                group: *group,
                in_call: in_call.clone(),
            }),
            Body::Accept => serde_json::json!({}),
            Body::Reject { reason } | Body::End { reason } => value(ReasonBody {
                reason: reason.clone(),
            }),
            Body::Offer {
                to,
                sdp,
                candidates,
            }
            | Body::Answer {
                to,
                sdp,
                candidates,
            } => value(SdpBody {
                to: to.clone(),
                sdp: sdp.clone(),
                candidates: candidates.clone(),
            }),
            Body::Candidates { to, candidates } => value(CandidatesBody {
                to: to.clone(),
                candidates: candidates.clone(),
            }),
        };
        serde_json::to_string(&Envelope {
            v: VERSION,
            ns: NAMESPACE.to_owned(),
            message_type: self.body.message_type().to_owned(),
            call_id: self.call_id.clone(),
            ts_ms: self.ts_ms,
            from: None,
            body,
        })
        .expect("the envelope serializes")
    }

    /// Parses a message's content. Anything that is not a call signal of a known type is `None`, as in Pika's
    /// `parse_call_signal`, so that a newer app's types are ignored rather than shown.
    pub fn parse(content: &str) -> Option<Signal> {
        let env: Envelope = serde_json::from_str(content).ok()?;
        if env.v != VERSION || env.ns != NAMESPACE || env.call_id.is_empty() {
            return None;
        }
        let body = match env.message_type.as_str() {
            // Pika's invite has no `video`: an audio call, as far as this app can tell.
            "call.invite" => {
                let (video, group, in_call) = serde_json::from_value::<InviteBody>(env.body)
                    .map(|body| (body.video, body.group, body.in_call))
                    .unwrap_or((false, false, Vec::new()));
                Body::Invite {
                    video,
                    group,
                    in_call,
                }
            }
            "call.accept" => Body::Accept,
            "call.reject" => Body::Reject {
                reason: serde_json::from_value::<ReasonBody>(env.body).ok()?.reason,
            },
            "call.end" => Body::End {
                reason: serde_json::from_value::<ReasonBody>(env.body).ok()?.reason,
            },
            "call.offer" => {
                let b: SdpBody = serde_json::from_value(env.body).ok()?;
                Body::Offer {
                    to: b.to,
                    sdp: b.sdp,
                    candidates: b.candidates,
                }
            }
            "call.answer" => {
                let b: SdpBody = serde_json::from_value(env.body).ok()?;
                Body::Answer {
                    to: b.to,
                    sdp: b.sdp,
                    candidates: b.candidates,
                }
            }
            "call.candidates" => {
                let b: CandidatesBody = serde_json::from_value(env.body).ok()?;
                Body::Candidates {
                    to: b.to,
                    candidates: b.candidates,
                }
            }
            _ => return None,
        };
        Some(Signal {
            call_id: env.call_id,
            ts_ms: env.ts_ms,
            body,
        })
    }
}

/// Milliseconds since the Unix epoch, as `ts_ms` counts them.
pub fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or_default()
}

/// A new call id: a random UUID (version 4), as Pika makes them.
pub fn new_call_id() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the system's randomness");
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = hex::encode(bytes);
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer() -> Signal {
        Signal {
            call_id: "c1".into(),
            ts_ms: 1_000,
            body: Body::Offer {
                to: Some("bb".into()),
                sdp: "v=0\r\n".into(),
                candidates: vec![Candidate {
                    mid: "0".into(),
                    mline: 0,
                    candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host".into(),
                }],
            },
        }
    }

    #[test]
    fn signals_use_pikas_envelope() {
        let json: serde_json::Value = serde_json::from_str(&offer().to_json()).unwrap();
        assert_eq!(json["v"], 1);
        assert_eq!(json["ns"], "pika.call");
        assert_eq!(json["type"], "call.offer");
        assert_eq!(json["call_id"], "c1");
        assert_eq!(json["ts_ms"], 1_000);
        assert!(json.get("from").is_none());
        assert_eq!(json["body"]["candidates"][0]["mid"], "0");
        assert_eq!(json["body"]["sdp"], "v=0\r\n");
        assert_eq!(json["body"]["to"], "bb");
    }

    #[test]
    fn a_media_signal_without_to_is_one_of_a_build_before_the_mesh() {
        let old = r#"{"v":1,"ns":"pika.call","type":"call.answer","call_id":"c","ts_ms":1,"body":{"sdp":"v=0","candidates":[]}}"#;
        let signal = Signal::parse(old).unwrap();
        assert_eq!(signal.body.to(), None);
        let json: serde_json::Value = serde_json::from_str(&signal.to_json()).unwrap();
        assert!(json["body"].get("to").is_none(), "no `to` where none was");
    }

    #[test]
    fn an_invite_says_group_only_for_a_group_call() {
        let invite = |group| Signal {
            call_id: "c".into(),
            ts_ms: 1,
            body: Body::Invite {
                video: false,
                group,
                in_call: Vec::new(),
            },
        };
        let two: serde_json::Value = serde_json::from_str(&invite(false).to_json()).unwrap();
        assert_eq!(
            two["body"],
            serde_json::json!({ "video": false }),
            "as before the mesh"
        );
        let group: serde_json::Value = serde_json::from_str(&invite(true).to_json()).unwrap();
        assert_eq!(group["body"]["group"], true);
        assert!(
            group["body"].get("in_call").is_none(),
            "the first invite names nobody"
        );
    }

    #[test]
    fn a_ring_again_names_who_is_in_the_call_and_older_builds_still_read_it_as_an_invite() {
        let again = Signal {
            call_id: "c".into(),
            ts_ms: 9,
            body: Body::Invite {
                video: false,
                group: true,
                in_call: vec![InCall {
                    id: "aa".into(),
                    at: 3,
                }],
            },
        };
        let json: serde_json::Value = serde_json::from_str(&again.to_json()).unwrap();
        assert_eq!(json["type"], "call.invite");
        assert_eq!(
            json["body"],
            serde_json::json!({ "video": false, "group": true, "in_call": [{ "id": "aa", "at": 3 }] })
        );
    }

    #[test]
    fn every_type_survives_a_round_trip() {
        let bodies = [
            Body::Invite {
                video: true,
                group: false,
                in_call: Vec::new(),
            },
            Body::Invite {
                video: false,
                group: true,
                in_call: Vec::new(),
            },
            Body::Invite {
                video: true,
                group: true,
                in_call: vec![
                    InCall {
                        id: "aa".into(),
                        at: 1,
                    },
                    InCall {
                        id: "bb".into(),
                        at: 2,
                    },
                ],
            },
            Body::Accept,
            Body::Reject {
                reason: "declined".into(),
            },
            Body::End {
                reason: "user_hangup".into(),
            },
            offer().body,
            Body::Answer {
                to: None,
                sdp: "v=0\r\n".into(),
                candidates: vec![],
            },
            Body::Candidates {
                to: Some("cc".into()),
                candidates: vec![],
            },
        ];
        for body in bodies {
            let signal = Signal {
                call_id: "c".into(),
                ts_ms: 5,
                body,
            };
            assert_eq!(Signal::parse(&signal.to_json()), Some(signal));
        }
    }

    #[test]
    fn pikas_own_signals_parse() {
        // As Pika's build_call_signal_json writes them: an invite with MoQ parameters, and an end with a sender.
        let end = r#"{"v":1,"ns":"pika.call","type":"call.end","call_id":"abc","ts_ms":42,"from":"x","body":{"reason":"user_hangup"}}"#;
        let signal = Signal::parse(end).unwrap();
        assert_eq!(
            signal.body,
            Body::End {
                reason: "user_hangup".into()
            }
        );
        assert_eq!((signal.call_id.as_str(), signal.ts_ms), ("abc", 42));
        let invite = r#"{"v":1,"ns":"pika.call","type":"call.invite","call_id":"abc","ts_ms":42,"body":{"moq_url":"https://m","broadcast_base":"pika/calls/abc","relay_auth":"","tracks":[]}}"#;
        assert_eq!(
            Signal::parse(invite).unwrap().body,
            Body::Invite {
                video: false,
                group: false,
                in_call: Vec::new(),
            }
        );
    }

    #[test]
    fn other_namespaces_versions_and_types_are_not_signals() {
        let good = offer().to_json();
        assert!(Signal::parse(&good.replace("pika.call", "other")).is_none());
        assert!(Signal::parse(&good.replace("\"v\":1", "\"v\":2")).is_none());
        assert!(Signal::parse(&good.replace("call.offer", "call.dance")).is_none());
        assert!(Signal::parse("hello").is_none());
        assert!(Signal::parse(&good.replace("\"call_id\":\"c1\"", "\"call_id\":\"\"")).is_none());
        let no_reason =
            r#"{"v":1,"ns":"pika.call","type":"call.end","call_id":"a","ts_ms":1,"body":{}}"#;
        assert!(Signal::parse(no_reason).is_none());
    }

    #[test]
    fn call_ids_are_random_version_4_uuids() {
        let (a, b) = (new_call_id(), new_call_id());
        assert_ne!(a, b);
        assert_eq!(a.len(), 36);
        assert_eq!(&a[14..15], "4");
        assert!("89ab".contains(&a[19..20]));
        assert_eq!(a.matches('-').count(), 4);
    }
}
