// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise's apps link MDK as one library and have no workspace of this kind.
//! What a plain build of this workspace is compiled with.
//!
//! Tauri builds the app for a release with `cargo build --bins --release` in this folder. That selects every default
//! member of the workspace, and Cargo then compiles each crate once, with the features any selected member asks for.
//! So a member that asks MDK for `test-support` outside its tests puts MDK's test paths into the app people install: a
//! panic where the app would go on, and hooks that fail a write on purpose. The test kit did for a while (#584).

use std::process::Command;

/// Every crate of a build without tests, as `cargo tree` lists it: the name, then its features.
fn crates_of_a_plain_build() -> Vec<String> {
    let manifest = concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml");
    let tree = Command::new(env!("CARGO"))
        // As `cargo build` selects: the default members, without what only tests, examples and benchmarks need. For
        // every system the app is built for, not only the one the test runs on.
        .args(["tree", "--manifest-path", manifest])
        .args(["--edges", "normal,build", "--target", "all"])
        .args(["--prefix", "none", "--format", "{p} features: {f}"])
        .output()
        .expect("run cargo tree");
    assert!(
        tree.status.success(),
        "cargo tree failed: {}",
        String::from_utf8_lossy(&tree.stderr)
    );
    let mut crates: Vec<String> = String::from_utf8(tree.stdout)
        .expect("text")
        .lines()
        .map(|line| line.trim().trim_end_matches(" (*)").to_owned())
        .filter(|line| !line.is_empty())
        .collect();
    crates.sort();
    crates.dedup();
    crates
}

#[test]
fn a_plain_build_of_the_workspace_has_no_test_feature() {
    let crates = crates_of_a_plain_build();
    // The list is the whole build, not a part of it.
    for name in [
        "peoples-chat ",
        "pc-domain ",
        "marmot-app ",
        "storage-sqlite ",
    ] {
        assert!(
            crates.iter().any(|line| line.starts_with(name)),
            "{name}is not in the build: {} crates",
            crates.len()
        );
    }
    let with_tests: Vec<&String> = crates
        .iter()
        .filter(|line| {
            let (_, features) = line.split_once(" features:").expect("a crate's line");
            features
                .split(',')
                .map(str::trim)
                .any(|feature| feature.contains("test") || feature == "e2e" || feature == "kit")
        })
        .collect();
    assert!(
        with_tests.is_empty(),
        "a plain build of the workspace, which is a release build of the app, has test features: {with_tests:#?}. \
         A member of the workspace asks for them outside its dev-dependencies."
    );
}
