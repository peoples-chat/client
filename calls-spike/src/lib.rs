// SPDX-License-Identifier: AGPL-3.0-only
// The calls spike (#992): Google's libwebrtc, through LiveKit's `libwebrtc` crate, called from Rust. See docs/calls.md
// for what it measured and what the app takes from it. Nothing here is White Noise's: White Noise has no calls.

pub mod echo;
pub mod engine;
pub mod folder;
pub mod sdp;
pub mod signal;

use serde::Serialize;

/// The prebuilt engine webrtc-sys 0.3.55 links: LiveKit's build of Google's libwebrtc at this tag.
pub const ENGINE: &str = "libwebrtc webrtc-a545de4 (LiveKit libwebrtc 0.4.2, webrtc-sys 0.3.55)";

/// The result of a spike run, as the command line prints it (JSON) and the app's test page will show it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub platform: String,
    pub engine: String,
    pub echo: echo::Echo,
    pub caller: engine::Leg,
    pub callee: engine::Leg,
    pub passed: bool,
}

/// A loopback call and the echo measurement, on this machine.
pub async fn run_loopback(options: &engine::Options) -> Result<Report, String> {
    let echo = tokio::task::spawn_blocking(echo::measure)
        .await
        .map_err(|e| e.to_string())?;
    let (caller, callee) = engine::loopback(options).await?;
    let passed = echo.passed() && caller.passed(options.video) && callee.passed(options.video);
    Ok(Report {
        platform: platform(),
        engine: ENGINE.into(),
        echo,
        caller,
        callee,
        passed,
    })
}

pub fn platform() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

/// A call id as Pika makes them: random, and never reused.
pub fn new_call_id() -> String {
    libwebrtc::native::create_random_uuid()
}
