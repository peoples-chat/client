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
    // `-ObjC`, which webrtc-sys asks for on iOS only and a dependency cannot pass to the final binary anyway. On iOS
    // `-ObjC` would load every Tauri plugin's copy of Tauri's Swift code too, and Xcode links the app there: the engine's
    // copy joins the categories to a symbol src/calls/webrtc.rs refers to instead (scripts/webrtc-engine.ts).
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if env::var_os("CARGO_FEATURE_CALLS_MEDIA").is_some() {
        if os == "macos" {
            println!("cargo:rustc-link-arg=-ObjC");
        }
        renamed_engine();
    }
    tauri_build::build();
}

/// The engine webrtc-sys links must be the copy with BoringSSL's symbols renamed (scripts/webrtc-engine.ts,
/// docs/calls.md): the prebuilt one defines OpenSSL's names too, and SQLCipher would call BoringSSL with OpenSSL's
/// structures. scripts/with-tools.ts, which every npm script and Tauri's runner go through, points LK_CUSTOM_WEBRTC at
/// it. The archive's path is passed on to the tests that check it (tests/ssl_symbols.rs).
fn renamed_engine() {
    println!("cargo:rerun-if-env-changed=LK_CUSTOM_WEBRTC");
    let target = env::var("TARGET").expect("target");
    let dir = env::var("LK_CUSTOM_WEBRTC").unwrap_or_default();
    let marker = Path::new(&dir).join("pc-bssl-renamed.json");
    println!("cargo:rerun-if-changed={}", marker.display());
    let renamed = fs::read_to_string(&marker).unwrap_or_default();
    if dir.is_empty() || !renamed.contains(&format!("\"target\": \"{target}\"")) {
        panic!(
            "the feature `calls-media` needs libwebrtc with BoringSSL's symbols renamed for {target}, and LK_CUSTOM_WEBRTC \
             ({dir:?}) is not that. Build through the npm scripts (`npm run cargo -- ...`, `npm run tauri -- ...`), which \
             prepare it, or run `node scripts/webrtc-engine.ts {target}` and set LK_CUSTOM_WEBRTC to the folder it prints. \
             See docs/calls.md."
        );
    }
    let library = Path::new(&dir).join("lib").join("libwebrtc.a");
    println!("cargo:rustc-env=PC_WEBRTC_LIBRARY={}", library.display());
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
