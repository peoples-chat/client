// SPDX-License-Identifier: AGPL-3.0-only
//! What the window may do, as capabilities/main.json says. tauri-build checks that every permission exists; this checks
//! that the opener's is the narrow one.

use serde_json::{Value, json};

fn permissions() -> Vec<Value> {
    let text = include_str!("../capabilities/main.json");
    let capability: Value = serde_json::from_str(text).expect("capability");
    assert_eq!(capability["windows"], json!(["main"]));
    capability["permissions"]
        .as_array()
        .expect("permissions")
        .clone()
}

fn identifier(permission: &Value) -> &str {
    permission
        .as_str()
        .or_else(|| permission["identifier"].as_str())
        .expect("identifier")
}

#[test]
fn the_opener_may_open_http_https_and_geo_links_and_nothing_else() {
    let permissions = permissions();
    let opener: Vec<&Value> = permissions
        .iter()
        .filter(|permission| identifier(permission).starts_with("opener:"))
        .collect();
    // Not `opener:default`: that one opens `mailto:`, `tel:` and files too. `geo:` is a shared location for Android's maps
    // app (#1008).
    assert_eq!(
        opener,
        [&json!({
            "identifier": "opener:allow-open-url",
            "allow": [{ "url": "http://*" }, { "url": "https://*" }, { "url": "geo:*" }]
        })]
    );
}

#[test]
fn the_window_has_no_other_plugins_commands() {
    let permissions = permissions();
    let mut identifiers: Vec<&str> = permissions.iter().map(identifier).collect();
    identifiers.sort_unstable();
    assert_eq!(
        identifiers,
        [
            "core:event:allow-listen",
            "core:event:allow-unlisten",
            "opener:allow-open-url"
        ]
    );
}

/// The policy of the app's page lets it load what the scheme `attachment` serves (pc-tauri's `schemes`).
#[test]
fn the_web_view_may_load_pictures_films_and_sounds_from_the_scheme_attachment() {
    let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).expect("JSON");
    let policy = config["app"]["security"]["csp"].as_str().expect("a policy");
    for kind in ["connect-src", "img-src", "media-src"] {
        let directive = policy
            .split(';')
            .find(|directive| directive.trim().starts_with(kind))
            .expect("a directive");
        // Windows and Android have the second form.
        for source in [" attachment:", " http://attachment.localhost"] {
            assert!(directive.contains(source), "{kind}{source}");
        }
    }
}
