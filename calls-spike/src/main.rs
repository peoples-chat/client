// SPDX-License-Identifier: AGPL-3.0-only
// The spike's command line (docs/calls.md). Prints one JSON report and exits 0 when the call passed.
//
//   calls-spike loopback [--seconds N] [--no-video]
//       Both sides of a call in this process, and the echo canceller measured.
//   calls-spike call caller|callee --dir DIR [--seconds N] [--no-video] [--stun stun:host:port]
//       One side of a call between two processes (or two machines sharing DIR), signalling through files in DIR.

use std::path::PathBuf;

use calls_spike::engine::{self, Options, Role};
use libwebrtc::peer_connection_factory::PeerConnectionFactory;

fn usage() -> ! {
    eprintln!("usage: calls-spike loopback [--seconds N] [--no-video]");
    eprintln!(
        "       calls-spike call caller|callee --dir DIR [--seconds N] [--no-video] [--stun URL]"
    );
    std::process::exit(2);
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut options = Options::default();
    let mut dir: Option<PathBuf> = None;
    let mut positional = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--seconds" => {
                i += 1;
                options.seconds = args
                    .get(i)
                    .and_then(|s| s.parse().ok())
                    .unwrap_or_else(|| usage());
            }
            "--no-video" => options.video = false,
            "--stun" => {
                i += 1;
                options
                    .stun
                    .push(args.get(i).cloned().unwrap_or_else(|| usage()));
            }
            "--dir" => {
                i += 1;
                dir = Some(args.get(i).map(PathBuf::from).unwrap_or_else(|| usage()));
            }
            other => positional.push(other.to_string()),
        }
        i += 1;
    }

    let (json, passed) = match positional
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["loopback"] => match calls_spike::run_loopback(&options).await {
            Ok(report) => (
                serde_json::to_string_pretty(&report).unwrap(),
                report.passed,
            ),
            Err(e) => (serde_json::json!({ "error": e }).to_string(), false),
        },
        ["call", role] => {
            let role = match *role {
                "caller" => Role::Caller,
                "callee" => Role::Callee,
                _ => usage(),
            };
            let dir = dir.unwrap_or_else(|| usage());
            let factory = PeerConnectionFactory::default();
            // Both processes must agree on the call id; in the app it comes in the invite. The folder is one call.
            let call_id = "spike-call".to_string();
            let wire = calls_spike::folder::wire(&dir, role);
            match engine::run_leg(&factory, role, &call_id, wire, &options).await {
                Ok(leg) => {
                    let passed = leg.passed(options.video);
                    let report = serde_json::json!({
                        "platform": calls_spike::platform(),
                        "engine": calls_spike::ENGINE,
                        "role": if role == Role::Caller { "caller" } else { "callee" },
                        "leg": leg,
                        "passed": passed,
                    });
                    (serde_json::to_string_pretty(&report).unwrap(), passed)
                }
                Err(e) => (serde_json::json!({ "error": e }).to_string(), false),
            }
        }
        _ => usage(),
    };
    println!("{json}");
    std::process::exit(if passed { 0 } else { 1 });
}
