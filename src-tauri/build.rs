// SPDX-License-Identifier: AGPL-3.0-only
use std::{env, fs, path::Path};

fn main() {
    let lock =
        Path::new(&env::var("CARGO_MANIFEST_DIR").expect("manifest directory")).join("Cargo.lock");
    println!("cargo:rerun-if-changed={}", lock.display());
    let (version, commit) = mdk(&fs::read_to_string(&lock).expect("read Cargo.lock"));
    println!("cargo:rustc-env=MDK_VERSION={version}");
    println!("cargo:rustc-env=MDK_COMMIT={commit}");
    // The call media engine (feature `calls-media`, docs/calls.md): libwebrtc's Objective-C categories link only with
    // `-ObjC`, which webrtc-sys asks for on iOS only and a dependency cannot pass to the final binary anyway.
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if env::var_os("CARGO_FEATURE_CALLS_MEDIA").is_some() && (os == "macos" || os == "ios") {
        println!("cargo:rustc-link-arg=-ObjC");
    }
    tauri_build::build();
}

/// The version and commit of `marmot-app` in Cargo.lock: what the build really links, whatever Cargo.toml asks for.
fn mdk(lock: &str) -> (String, String) {
    let lock: toml::Table = lock.parse().expect("parse Cargo.lock");
    let package = lock["package"]
        .as_array()
        .expect("packages in Cargo.lock")
        .iter()
        .find(|package| package["name"].as_str() == Some("marmot-app"))
        .expect("marmot-app in Cargo.lock");
    let version = package["version"]
        .as_str()
        .expect("marmot-app version")
        .to_owned();
    let source = package["source"].as_str().expect("marmot-app source");
    let (_, commit) = source
        .rsplit_once('#')
        .expect("commit in the marmot-app source");
    (version, commit.to_owned())
}
