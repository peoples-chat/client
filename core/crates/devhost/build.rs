// SPDX-License-Identifier: AGPL-3.0-only
//! Which MDK the dev host links, for its About: the version and commit of `marmot-app` in the workspace's
//! Cargo.lock, as the app's build script reads them for the app (`src-tauri/build.rs`).
use std::{env, fs, path::Path};

fn main() {
    let lock = Path::new(&env::var("CARGO_MANIFEST_DIR").expect("manifest directory"))
        .join("../../../src-tauri/Cargo.lock");
    println!("cargo:rerun-if-changed={}", lock.display());
    let lock = fs::read_to_string(&lock).expect("read the workspace's Cargo.lock");
    let (version, commit) = mdk(&lock).expect("marmot-app in Cargo.lock, from a commit");
    println!("cargo:rustc-env=MDK_VERSION={version}");
    println!("cargo:rustc-env=MDK_COMMIT={commit}");
}

/// A package of Cargo.lock is its lines up to the next empty one.
fn mdk(lock: &str) -> Option<(&str, &str)> {
    let mut lines = lock.lines().map(str::trim);
    lines.find(|line| *line == r#"name = "marmot-app""#)?;
    let package: Vec<_> = lines.take_while(|line| !line.is_empty()).collect();
    let value = |key: &str| {
        package.iter().find_map(|line| {
            line.strip_prefix(key)?
                .strip_prefix(" = \"")?
                .strip_suffix('"')
        })
    };
    let (_, commit) = value("source")?.rsplit_once('#')?;
    Some((value("version")?, commit))
}
