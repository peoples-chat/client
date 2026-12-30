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
    // copy joins the categories to a symbol pc-calls' src/webrtc.rs refers to instead (scripts/webrtc-engine.ts).
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if env::var_os("CARGO_FEATURE_CALLS_MEDIA").is_some() {
        if os == "macos" {
            println!("cargo:rustc-link-arg=-ObjC");
        }
        renamed_engine();
    }
    updater_key();
    build_id(&os);
    tauri_build::build();
}

#[path = "src/updates/key.rs"]
mod key;

/// No release build has the updater without the real public key (docs/updates.md, #511): the plugin would check every
/// download against the placeholder and install nothing, and the app would still ask GitHub.
fn updater_key() {
    let conf = Path::new(&env::var("CARGO_MANIFEST_DIR").expect("manifest directory"))
        .join("tauri.updater.conf.json");
    println!("cargo:rerun-if-changed={}", conf.display());
    if env::var_os("CARGO_FEATURE_UPDATER").is_none()
        || env::var("PROFILE").as_deref() != Ok("release")
    {
        return;
    }
    if let Some(refusal) = key::release_refusal(&fs::read_to_string(&conf).unwrap_or_default()) {
        panic!("{refusal}");
    }
}

/// A GNU build id in the ELF binaries (#1098): a tombstone names the library by it, Google Play matches the symbols of
/// the App Bundle to a crash by it, and `npm run symbolicate` finds the symbol file by it. Rust's links for Android
/// have none without this; Linux's linker usually adds one, which this makes sure of.
fn build_id(os: &str) {
    match os {
        "android" => println!("cargo:rustc-link-arg-cdylib=-Wl,--build-id=sha1"),
        "linux" => println!("cargo:rustc-link-arg-bins=-Wl,--build-id=sha1"),
        _ => {}
    }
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
    // Windows' engine is an MSVC library (scripts/webrtc-engine.ts, `engineLibrary`).
    let file = if target.contains("windows") {
        "webrtc.lib"
    } else {
        "libwebrtc.a"
    };
    let library = Path::new(&dir).join("lib").join(file);
    println!("cargo:rustc-env=PC_WEBRTC_LIBRARY={}", library.display());
    if target.contains("android") {
        jni_exports(Path::new(&dir));
    }
}

/// Android: Java finds the native methods of libwebrtc.jar's classes (the audio device's `nativeDataIsRecorded`, ...) by
/// name in the app's library, so the library must keep them and export them. webrtc-sys prints the link arguments for
/// that, but a dependency's `rustc-link-arg` reaches only its own targets (as with `-ObjC` above): without these the
/// library has none of them, and the first call fails in Java. scripts/webrtc-engine.ts lists them (`jni-symbols.txt`).
/// The version script is anonymous, as rustc's own: names listed here win over its `local: *`.
fn jni_exports(engine: &Path) {
    let list = engine.join("jni-symbols.txt");
    println!("cargo:rerun-if-changed={}", list.display());
    let symbols: Vec<String> = fs::read_to_string(&list)
        .unwrap_or_default()
        .lines()
        .filter(|line| line.starts_with("Java_"))
        .map(str::to_owned)
        .collect();
    if symbols.is_empty() {
        panic!(
            "{} lists no JNI functions of libwebrtc: run `node scripts/webrtc-engine.ts {}` (docs/calls.md)",
            list.display(),
            env::var("TARGET").unwrap_or_default()
        );
    }
    let script = Path::new(&env::var("OUT_DIR").expect("OUT_DIR")).join("webrtc-jni.map");
    fs::write(
        &script,
        format!("{{\n  global:\n    {};\n}};\n", symbols.join(";\n    ")),
    )
    .expect("write the JNI version script");
    for symbol in &symbols {
        println!("cargo:rustc-link-arg-cdylib=-Wl,--undefined={symbol}");
    }
    println!(
        "cargo:rustc-link-arg-cdylib=-Wl,--version-script={}",
        script.display()
    );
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
