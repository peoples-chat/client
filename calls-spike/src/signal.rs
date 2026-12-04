// SPDX-License-Identifier: AGPL-3.0-only
// Call signals in Pika's envelope: pika/crates/pika-marmot-runtime/src/call.rs (CallEnvelope, parse_call_signal,
// build_call_signal_json) at Pika dd226e2 (MIT). Pika's four types keep its bodies; `call.offer`, `call.answer` and
// `call.candidates` are ours, because Pika carries media over MoQ relays and has no SDP (docs/calls.md).
//
// The envelope travels as the content of a Marmot application message of kind 10 (Pika's CALL_SIGNAL_KIND_NUM). That
// sending is #993's; this file only builds, parses and ages the JSON.

use serde::{Deserialize, Serialize};

/// Pika's namespace and version: a signal with another one is not a call signal.
pub const NAMESPACE: &str = "pika.call";
pub const VERSION: u8 = 1;
/// Pika's Marmot application message kind for call signals (`CALL_SIGNAL_KIND_NUM`).
pub const KIND: u16 = 10;
/// How long a signal counts. An offer older than this belongs to a call that has rung out, so it is dropped, not
/// answered. Pika's own ring timeout is longer; this is the spike's choice, for #993 to settle.
pub const MAX_AGE_MS: i64 = 60_000;

/// One gathered ICE candidate, as `RTCIceCandidate` names its parts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Candidate {
    pub mid: String,
    pub mline: i32,
    pub candidate: String,
}

/// What a signal says. Pika's `call.invite` and `call.accept` carry MoQ session parameters, which this app has no use
/// for, so they are kept as they came.
#[derive(Debug, Clone, PartialEq)]
pub enum Body {
    Invite(serde_json::Value),
    Accept(serde_json::Value),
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
    /// Candidates found after the offer or answer went out: at most one such message per side, never one per candidate.
    Candidates {
        candidates: Vec<Candidate>,
    },
}

impl Body {
    pub fn message_type(&self) -> &'static str {
        match self {
            Body::Invite(_) => "call.invite",
            Body::Accept(_) => "call.accept",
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
    pub from: Option<String>,
    pub body: Body,
}

/// Pika's `CallEnvelope`, field for field: the type travels as `type`.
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

impl Signal {
    pub fn to_json(&self) -> String {
        let body = match &self.body {
            Body::Invite(v) | Body::Accept(v) => v.clone(),
            Body::Reject { reason } | Body::End { reason } => serde_json::to_value(ReasonBody {
                reason: reason.clone(),
            })
            .expect("a string serializes"),
            Body::Offer { sdp, candidates } | Body::Answer { sdp, candidates } => {
                serde_json::to_value(SdpBody {
                    sdp: sdp.clone(),
                    candidates: candidates.clone(),
                })
                .expect("strings serialize")
            }
            Body::Candidates { candidates } => serde_json::to_value(CandidatesBody {
                candidates: candidates.clone(),
            })
            .expect("strings serialize"),
        };
        serde_json::to_string(&Envelope {
            v: VERSION,
            ns: NAMESPACE.to_string(),
            message_type: self.body.message_type().to_string(),
            call_id: self.call_id.clone(),
            ts_ms: self.ts_ms,
            from: self.from.clone(),
            body,
        })
        .expect("the envelope serializes")
    }

    /// Parses a message's content. Anything that is not a call signal of a known type is `None`, as in Pika's
    /// `parse_call_signal`, so a newer app's types are ignored rather than shown.
    pub fn parse(content: &str) -> Option<Signal> {
        let env: Envelope = serde_json::from_str(content).ok()?;
        if env.v != VERSION || env.ns != NAMESPACE || env.call_id.is_empty() {
            return None;
        }
        let body = match env.message_type.as_str() {
            "call.invite" => Body::Invite(env.body),
            "call.accept" => Body::Accept(env.body),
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
            from: env.from,
            body,
        })
    }

    /// Whether the signal is recent enough to act on at `now_ms`. A signal from the future by more than the allowed
    /// age (a wrong clock) does not count either.
    pub fn is_fresh(&self, now_ms: i64) -> bool {
        (now_ms - self.ts_ms).abs() <= MAX_AGE_MS
    }
}

pub fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer() -> Signal {
        Signal {
            call_id: "c1".into(),
            ts_ms: 1_000,
            from: None,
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
    }

    #[test]
    fn every_type_survives_a_round_trip() {
        let bodies = [
            Body::Invite(serde_json::json!({"moq_url": "x"})),
            Body::Accept(serde_json::json!({})),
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
                from: Some("ab".into()),
                body,
            };
            assert_eq!(Signal::parse(&signal.to_json()), Some(signal));
        }
    }

    #[test]
    fn a_pika_end_signal_parses() {
        // As Pika's build_call_signal_json writes it.
        let pika = r#"{"v":1,"ns":"pika.call","type":"call.end","call_id":"abc","ts_ms":42,"body":{"reason":"user_hangup"}}"#;
        let signal = Signal::parse(pika).unwrap();
        assert_eq!(
            signal.body,
            Body::End {
                reason: "user_hangup".into()
            }
        );
        assert_eq!(signal.call_id, "abc");
    }

    #[test]
    fn other_namespaces_versions_and_types_are_not_signals() {
        let good = offer().to_json();
        assert!(Signal::parse(&good.replace("pika.call", "other")).is_none());
        assert!(Signal::parse(&good.replace("\"v\":1", "\"v\":2")).is_none());
        assert!(Signal::parse(&good.replace("call.offer", "call.dance")).is_none());
        assert!(Signal::parse("hello").is_none());
        assert!(Signal::parse(&good.replace("\"call_id\":\"c1\"", "\"call_id\":\"\"")).is_none());
    }

    #[test]
    fn signals_expire() {
        let s = offer();
        assert!(s.is_fresh(1_000 + MAX_AGE_MS));
        assert!(!s.is_fresh(1_000 + MAX_AGE_MS + 1));
        assert!(!s.is_fresh(1_000 - MAX_AGE_MS - 1));
    }
}
