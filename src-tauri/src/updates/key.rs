// SPDX-License-Identifier: AGPL-3.0-only
//! The updater's public key. Brian makes the key pair and keeps the private half (docs/updates-plan.md, answer 3, #511);
//! until his public key is in `tauri.updater.conf.json`, that file holds a placeholder. A release build with the feature
//! `updater` does not compile while it does (build.rs includes this file), and the app runs no updater with it.
//! No dependencies: build.rs includes this file as it is.

/// What the placeholder carries. A minisign public key, base64 as Tauri takes it, never contains `-`.
pub const PLACEHOLDER_MARKER: &str = "PLACEHOLDER-UPDATER-PUBLIC-KEY";

/// Whether `pubkey` is no real key: the placeholder, or nothing.
pub fn is_placeholder(pubkey: &str) -> bool {
    pubkey.trim().is_empty() || pubkey.contains(PLACEHOLDER_MARKER)
}

/// Why a release build with the feature `updater` must not be made from this configuration, if it must not.
#[allow(dead_code)] // build.rs uses it, and the tests.
pub fn release_refusal(updater_conf: &str) -> Option<&'static str> {
    is_placeholder(updater_conf).then_some(
        "the feature `updater` needs the updater's public key in src-tauri/tauri.updater.conf.json, and it has the \
         placeholder (#511). Build without `--features updater` until the key is there: see docs/updates.md.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONF: &str = include_str!("../../tauri.updater.conf.json");

    #[test]
    fn the_placeholder_and_nothing_are_no_key() {
        assert!(is_placeholder(""));
        assert!(is_placeholder("  \n"));
        assert!(is_placeholder(&format!("{PLACEHOLDER_MARKER}: #511")));
        // The base64 of a minisign public key file, as `tauri signer generate` writes it.
        assert!(!is_placeholder(
            "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDEyMzQ1Njc4OUFCQ0RFRgpSV1FBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBCg=="
        ));
    }

    /// Brian's answer 3 (11 December 2026): the key comes with #511. Until then the file has the placeholder, and a release
    /// build with the updater is refused. When the key is there, this test fails: delete it with the placeholder.
    #[test]
    fn until_the_key_is_there_a_release_build_with_the_updater_is_refused() {
        let conf: serde_json::Value = serde_json::from_str(CONF).expect("tauri.updater.conf.json");
        let pubkey = conf["plugins"]["updater"]["pubkey"]
            .as_str()
            .expect("a pubkey");
        assert!(is_placeholder(pubkey));
        assert!(release_refusal(CONF).is_some());
        assert!(release_refusal(r#"{"plugins":{"updater":{"pubkey":"RWQ"}}}"#).is_none());
    }

    #[test]
    fn the_build_script_checks_release_builds_with_the_feature() {
        let build = include_str!("../../build.rs");
        assert!(build.contains("#[path = \"src/updates/key.rs\"]"));
        assert!(build.contains("CARGO_FEATURE_UPDATER"));
        assert!(build.contains("key::release_refusal("));
    }
}
