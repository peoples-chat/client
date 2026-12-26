// SPDX-License-Identifier: AGPL-3.0-only
// This app's own (#1048, docs/calls.md, "How the build separates BoringSSL from OpenSSL"): White Noise links no call engine.
//! libwebrtc carries BoringSSL, and MDK's SQLCipher carries OpenSSL; both define C functions of the same names (`SSL_new`,
//! `EVP_EncryptInit_ex`, ...). Linked as they come, the linker keeps one of each, and SQLCipher calls BoringSSL's with
//! OpenSSL's structures: the app aborts as an account's database opens. The build links a copy of the engine whose
//! BoringSSL symbols start with `PC_BSSL_` (scripts/webrtc-engine.ts). These tests fail when the two libraries the build
//! really linked define a symbol in common, and when the app binary takes an OpenSSL name from the wrong one.
#![cfg(feature = "calls-media")]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The libwebrtc.a (Windows: webrtc.lib) webrtc-sys bundled (src-tauri/build.rs passes LK_CUSTOM_WEBRTC's archive on).
const WEBRTC: &str = env!("PC_WEBRTC_LIBRARY");
/// The app binary, built for the tests.
const APP: &str = env!("CARGO_BIN_EXE_peoples-chat");

/// llvm-nm of the pinned toolchain (`llvm-tools-preview` in rust-toolchain.toml), as scripts/webrtc-engine.ts uses it.
fn llvm_nm() -> PathBuf {
    let rustc = |args: &[&str]| {
        let out = Command::new("rustc")
            .args(args)
            .output()
            .expect("run rustc");
        String::from_utf8(out.stdout).expect("rustc prints UTF-8")
    };
    let sysroot = rustc(&["--print", "sysroot"]);
    let version = rustc(&["-vV"]);
    let host = version
        .lines()
        .find_map(|line| line.strip_prefix("host: "))
        .expect("rustc names its host");
    let nm = Path::new(sysroot.trim())
        .join("lib/rustlib")
        .join(host)
        .join("bin")
        .join(format!("llvm-nm{}", std::env::consts::EXE_SUFFIX));
    assert!(nm.exists(), "{} is missing", nm.display());
    nm
}

/// The C names `file` defines: of a library, the external ones, which the linker matches up (a file's own statics, such
/// as OpenSSL's `BIO_str_reasons`, cannot collide); of the linked app, all, as the linker makes them local there. Apple's
/// leading underscore is taken off.
fn defined(file: &Path, external_only: bool) -> BTreeSet<String> {
    let mut command = Command::new(llvm_nm());
    command.arg("--defined-only");
    if external_only {
        command.arg("--extern-only");
    }
    let out = command.arg(file).output().expect("run llvm-nm");
    assert!(
        out.status.success(),
        "llvm-nm {}: {}",
        file.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|line| !line.is_empty() && !line.ends_with(':'))
        .filter_map(|line| line.split_whitespace().last())
        .map(|symbol| {
            if cfg!(target_vendor = "apple") {
                symbol.strip_prefix('_').unwrap_or(symbol)
            } else {
                symbol
            }
        })
        // C++ names (Itanium, Microsoft) are never OpenSSL's.
        .filter(|symbol| !symbol.starts_with("_Z") && !symbol.starts_with('?'))
        .map(str::to_owned)
        .collect()
}

/// The OpenSSL that openssl-src built for SQLCipher in this target folder: libcrypto.a and libssl.a.
fn openssl_archives() -> Vec<PathBuf> {
    let exe = std::env::current_exe().expect("this test's path");
    // Cargo 1.100+ places test binaries under `target/<profile>/build/<pkg>/<hash>/out/<bin>` and build scripts under
    // `target/<profile>/build/<pkg>/<hash>/out`; earlier Cargo used `target/<profile>/deps/<bin>` and
    // `target/<profile>/build/<pkg>-<hash>/out`.
    let build = exe
        .ancestors()
        .find(|dir| dir.file_name().and_then(|n| n.to_str()) == Some("build"))
        .map(Path::to_path_buf)
        .unwrap_or_else(|| {
            exe.parent()
                .and_then(Path::parent)
                .expect("target/<profile>/deps")
                .join("build")
        });
    let mut out_dirs = Vec::new();
    for entry in std::fs::read_dir(&build).expect("the build folder") {
        let dir = entry.expect("an entry").path();
        let name = dir.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if name == "openssl-sys" && dir.is_dir() {
            for hash in std::fs::read_dir(&dir).expect("openssl-sys build dir") {
                out_dirs.push(hash.expect("an entry").path().join("out"));
            }
        } else if name.starts_with("openssl-sys-") {
            out_dirs.push(dir.join("out"));
        }
    }
    let mut found = Vec::new();
    for out in out_dirs {
        let lib = out.join("openssl-build/install/lib");
        // openssl-src names them libcrypto.lib and libssl.lib for MSVC.
        for archive in ["libcrypto.a", "libssl.a", "libcrypto.lib", "libssl.lib"] {
            if lib.join(archive).exists() {
                found.push(lib.join(archive));
            }
        }
    }
    assert!(!found.is_empty(), "no OpenSSL built in {}", build.display());
    found
}

fn openssl() -> BTreeSet<String> {
    openssl_archives()
        .iter()
        .flat_map(|archive| defined(archive, true))
        .collect()
}

/// A name of OpenSSL's API, or BoringSSL's renamed copy of one.
fn openssl_name(symbol: &str) -> bool {
    let name = symbol.strip_prefix("PC_BSSL_").unwrap_or(symbol);
    [
        "SSL_", "EVP_", "BIO_", "ERR_", "CRYPTO_", "OPENSSL_", "X509_", "BN_", "RSA_", "EC_",
    ]
    .iter()
    .any(|prefix| name.starts_with(prefix))
}

#[test]
fn libwebrtc_and_openssl_define_no_symbol_in_common() {
    let webrtc = defined(Path::new(WEBRTC), true);
    let openssl = openssl();
    let common: Vec<_> = webrtc.intersection(&openssl).collect();
    assert!(
        common.is_empty(),
        "libwebrtc and OpenSSL both define {} symbols, such as {:?}",
        common.len(),
        &common[..common.len().min(20)]
    );
    // Neither list is empty or unrenamed, so the check above was not vacuous. LiveKit's Linux engine has BoringSSL's names
    // with its own `LK_` already (LK_SSL_new); the Mac's has them bare. Ours goes in front of either (2026-12-07, CI).
    let renamed = |name: &str| {
        webrtc.contains(&format!("PC_BSSL_{name}"))
            || webrtc.contains(&format!("PC_BSSL_LK_{name}"))
    };
    assert!(renamed("SSL_new"), "{WEBRTC} is not the renamed engine");
    assert!(renamed("EVP_EncryptInit_ex"));
    assert!(
        openssl.contains("EVP_EncryptInit_ex"),
        "OpenSSL defines EVP_EncryptInit_ex"
    );
}

#[test]
#[cfg_attr(
    windows,
    ignore = "a Windows .exe keeps its symbols in a .pdb, which llvm-nm does not read; the test above still runs"
)]
fn the_app_binary_takes_each_openssl_name_from_one_library() {
    let webrtc = defined(Path::new(WEBRTC), true);
    let openssl = openssl();
    let app = defined(Path::new(APP), false);
    let names: Vec<_> = app.iter().filter(|s| openssl_name(s)).collect();
    let wrong: Vec<_> = names
        .iter()
        .filter(|s| match s.strip_prefix("PC_BSSL_") {
            // A renamed name comes from libwebrtc, and only from it.
            Some(_) => !webrtc.contains(s.as_str()) || openssl.contains(s.as_str()),
            // Another one may come from one library only, and never from BoringSSL unrenamed: a name libwebrtc has a
            // renamed copy of and OpenSSL does not define can only be BoringSSL's own.
            None => {
                let renamed = format!("PC_BSSL_{s}");
                (webrtc.contains(s.as_str()) && openssl.contains(s.as_str()))
                    || (webrtc.contains(&renamed) && !openssl.contains(s.as_str()))
            }
        })
        .collect();
    assert!(
        wrong.is_empty(),
        "{} names in the app come from both libraries, or from BoringSSL unrenamed, such as {:?}",
        wrong.len(),
        &wrong[..wrong.len().min(20)]
    );
    // Both are linked into the app: libwebrtc's DTLS uses BoringSSL, SQLCipher uses OpenSSL.
    assert!(
        names.iter().any(|s| s.starts_with("PC_BSSL_SSL_")),
        "the app links BoringSSL, renamed"
    );
    assert!(
        names
            .iter()
            .any(|s| s.starts_with("EVP_") && openssl.contains(s.as_str())),
        "the app links OpenSSL"
    );
}
