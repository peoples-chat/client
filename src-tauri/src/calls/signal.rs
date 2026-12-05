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

/// What a signal says.
#[derive(Debug, Clone, PartialEq)]
pub enum Body {
    /// The caller rings. Pika's body holds MoQ session parameters; ours says whether the call is a video call.
    Invite {
        video: bool,
    },
    /// The callee took the call.
    Accept,
    Reject {
        reason: String,
    },
    End {
        reason: String,
    },
    /// The caller's SDP, sent once gathering is complete, with every candidate it found.
    Offer {
        sdp: String,
        candidates: Vec<Candidate>,
    },
    /// The callee's SDP, likewise.
    Answer {
        sdp: String,
        candidates: Vec<Candidate>,
    },
    /// Candidates found after the offer or answer went out: at most one or two such messages, never one per candidate.
    Candidates {
        candidates: Vec<Candidate>,
    },
}

impl Body {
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
}

#[derive(Serialize, Deserialize)]
struct ReasonBody {
    reason: String,
}

#[derive(Serialize, Deserialize)]
struct SdpBody {
    sdp: String,
    #[serde(default)]
    candidates: Vec<Candidate>,
}

#[derive(Serialize, Deserialize)]
struct CandidatesBody {
    candidates: Vec<Candidate>,
}

fn value(body: impl Serialize) -> serde_json::Value {
    serde_json::to_value(body).expect("strings and numbers serialize")
}

impl Signal {
    pub fn to_json(&self) -> String {
        let body = match &self.body {
            Body::Invite { video } => value(InviteBody { video: *video }),
            Body::Accept => serde_json::json!({}),
            Body::Reject { reason } | Body::End { reason } => value(ReasonBody {
                reason: reason.clone(),
            }),
            Body::Offer { sdp, candidates } | Body::Answer { sdp, candidates } => value(SdpBody {
                sdp: sdp.clone(),
                candidates: candidates.clone(),
            }),
            Body::Candidates { candidates } => value(CandidatesBody {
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
            "call.invite" => Body::Invite {
                video: serde_json::from_value::<InviteBody>(env.body)
                    .map(|body| body.video)
                    .unwrap_or(false),
            },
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
                    sdp: b.sdp,
                    candidates: b.candidates,
                }
            }
            "call.answer" => {
                let b: SdpBody = serde_json::from_value(env.body).ok()?;
                Body::Answer {
                    sdp: b.sdp,
                    candidates: b.candidates,
                }
            }
            "call.candidates" => Body::Candidates {
                candidates: serde_json::from_value::<CandidatesBody>(env.body)
                    .ok()?
                    .candidates,
            },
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
    }

    #[test]
    fn every_type_survives_a_round_trip() {
        let bodies = [
            Body::Invite { video: true },
            Body::Invite { video: false },
            Body::Accept,
            Body::Reject {
                reason: "declined".into(),
            },
            Body::End {
                reason: "user_hangup".into(),
            },
            offer().body,
            Body::Answer {
                sdp: "v=0\r\n".into(),
                candidates: vec![],
            },
            Body::Candidates { candidates: vec![] },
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
            Body::Invite { video: false }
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
