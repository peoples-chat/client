// SPDX-License-Identifier: AGPL-3.0-only
// The spike's measurements as tests (docs/calls.md): they run against the real engine, so `npm run calls-spike -- test`
// needs the prebuilt libwebrtc (LK_CUSTOM_WEBRTC or a download).

use std::process::Command;
use std::time::Duration;

use calls_spike::engine::{self, Options, Role, Wire};
use calls_spike::signal::{Body, Signal};
use libwebrtc::peer_connection_factory::PeerConnectionFactory;
use tokio::sync::mpsc;

#[tokio::test(flavor = "multi_thread")]
async fn a_loopback_call_carries_audio_and_video_with_echo_cancellation_on() {
    let report = calls_spike::run_loopback(&Options::default())
        .await
        .unwrap();
    for leg in [&report.caller, &report.callee] {
        assert!(leg.connected, "{leg:?}");
        assert!(leg.fingerprint_verified, "{leg:?}");
        assert_eq!(leg.audio_codec, "audio/opus");
        assert!(leg.audio_packets_received > 50, "{leg:?}");
        // The tone goes out at -10 dBFS and comes back through Opus, not as silence.
        assert!(leg.audio_level_dbfs > -20.0, "{leg:?}");
        assert!(leg.video_frames_received > 20, "{leg:?}");
        assert_eq!((leg.video_width, leg.video_height), (320, 240));
        // All candidates in the one offer or answer: one signal each way to set the call up.
        assert_eq!(leg.signals_sent, 1);
        assert!(leg.candidates_sent > 0);
    }
    assert!(report.echo.passed(), "{:?}", report.echo);
    assert!(report.passed);
}

#[test]
fn the_echo_canceller_takes_out_the_echo() {
    let echo = calls_spike::echo::measure();
    assert!(echo.uncancelled_db.abs() < 1.0, "{echo:?}");
    assert!(echo.cancelled_db >= 20.0, "{echo:?}");
}

/// A wire that hands the caller's signals to the callee through `rewrite`, as a relay or a forged message would.
fn tampered(rewrite: fn(String) -> String) -> (Wire, Wire) {
    let (caller_send, mut caller_out) = mpsc::unbounded_channel::<String>();
    let (callee_in, callee_recv) = mpsc::unbounded_channel();
    let (callee_send, callee_out) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Some(text) = caller_out.recv().await {
            if callee_in.send(rewrite(text)).is_err() {
                return;
            }
        }
    });
    (
        Wire {
            send: caller_send,
            recv: callee_out,
        },
        Wire {
            send: callee_send,
            recv: callee_recv,
        },
    )
}

fn swap_fingerprint(text: String) -> String {
    let Some(mut signal) = Signal::parse(&text) else {
        return text;
    };
    if let Body::Offer { sdp, .. } = &mut signal.body {
        let start = sdp.find("a=fingerprint:sha-256 ").expect("a fingerprint")
            + "a=fingerprint:sha-256 ".len();
        // Another certificate's hash: flip the first byte.
        let first = if &sdp[start..start + 2] == "00" {
            "11"
        } else {
            "00"
        };
        let rest: String = sdp
            .lines()
            .map(|l| {
                if l.starts_with("a=fingerprint:sha-256 ") {
                    format!("a=fingerprint:sha-256 {first}{}", &l[24..])
                } else {
                    l.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\r\n");
        *sdp = rest + "\r\n";
    }
    signal.to_json()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_whose_offer_names_another_certificate_does_not_connect() {
    let factory = PeerConnectionFactory::default();
    let (caller, callee) = tampered(swap_fingerprint);
    let options = Options {
        seconds: 0.5,
        video: false,
        stun: vec![],
    };
    let (caller, callee) = tokio::join!(
        engine::run_leg(&factory, Role::Caller, "c", caller, &options),
        engine::run_leg(&factory, Role::Callee, "c", callee, &options),
    );
    let callee = callee.unwrap();
    assert!(!callee.connected, "{callee:?}");
    assert!(!callee.fingerprint_verified);
    assert!(!caller.unwrap().connected);
}

#[tokio::test(flavor = "multi_thread")]
async fn stale_and_foreign_signals_are_ignored() {
    fn age(text: String) -> String {
        // The real offer arrives after an old one of the same call and one of another call.
        let mut old = Signal::parse(&text).unwrap();
        old.ts_ms -= calls_spike::signal::MAX_AGE_MS + 1_000;
        let mut other = Signal::parse(&text).unwrap();
        other.call_id = "another".into();
        format!("{}\n{}\n{text}", old.to_json(), other.to_json())
    }
    // The tampering wire sends one text; split it back into three signals on the callee's side.
    let (caller, mut callee) = tampered(age);
    let (split_in, split_out) = mpsc::unbounded_channel();
    let mut joined = std::mem::replace(&mut callee.recv, split_out);
    tokio::spawn(async move {
        while let Some(text) = joined.recv().await {
            for line in text.lines() {
                let _ = split_in.send(line.to_string());
            }
        }
    });
    let factory = PeerConnectionFactory::default();
    let options = Options {
        seconds: 0.5,
        video: false,
        stun: vec![],
    };
    let (caller, callee) = tokio::join!(
        engine::run_leg(&factory, Role::Caller, "c", caller, &options),
        engine::run_leg(&factory, Role::Callee, "c", callee, &options),
    );
    assert!(caller.unwrap().connected);
    assert!(callee.unwrap().connected);
}

#[test]
fn two_processes_call_each_other() {
    let dir = std::env::temp_dir().join(format!("calls-spike-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let spawn = |role: &str| {
        Command::new(env!("CARGO_BIN_EXE_calls-spike"))
            .args([
                "call",
                role,
                "--dir",
                dir.to_str().unwrap(),
                "--seconds",
                "2",
            ])
            .output()
    };
    let callee = std::thread::scope(|s| {
        let callee = s.spawn(|| spawn("callee"));
        std::thread::sleep(Duration::from_millis(200));
        let caller = spawn("caller").unwrap();
        assert!(
            caller.status.success(),
            "{}",
            String::from_utf8_lossy(&caller.stdout)
        );
        callee.join().unwrap().unwrap()
    });
    let report: serde_json::Value = serde_json::from_slice(&callee.stdout).unwrap();
    assert!(callee.status.success(), "{report}");
    assert_eq!(report["leg"]["fingerprintVerified"], true);
    assert!(report["leg"]["videoFramesReceived"].as_u64().unwrap() > 10);
    let _ = std::fs::remove_dir_all(&dir);
}
