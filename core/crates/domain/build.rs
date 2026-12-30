// SPDX-License-Identifier: AGPL-3.0-only
//! The link argument this crate's tests need with the feature `calls-media` on a Mac: libwebrtc's Objective-C
//! categories load only with `-ObjC`, which a dependency cannot pass on (docs/calls.md). pc-calls' build.rs says the
//! same for its own tests, and the app's for the app. Without it a test that makes the real engine ends the process:
//! "unrecognized selector".
use std::env;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if env::var_os("CARGO_FEATURE_CALLS_MEDIA").is_some()
        && env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos")
    {
        println!("cargo:rustc-link-arg=-ObjC");
    }
}
