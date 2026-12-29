// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: the fixture joins this app's Rust collector to its Swift notification extension.
//! The one test of the wake collector that reads a file of the iOS project. The collector's own tests are in the crate
//! pc-domain (`notify/wake/tests.rs`).

use std::fs;

use crate::{
    notify::{
        NotificationPreviewMode, ServiceDecision, fixtures::update, projection::make_presentation,
    },
    wake::WakeReport,
};

/// The notification extension's Swift test (src-tauri/gen/apple/NotificationServiceTests/) decodes this file: what the
/// collector answers for a wake with a primary, one more message and a badge. `UPDATE_FIXTURES=1` writes it again.
#[test]
fn the_extensions_swift_test_decodes_what_the_collector_answers() {
    let present = |group, message, at| {
        make_presentation(
            &update(group, message, at),
            &|_, _| None,
            NotificationPreviewMode::SenderAndMessage,
        )
        .unwrap()
    };
    let report = WakeReport::decided(
        ServiceDecision::Decorate {
            primary: Box::new(present("g1", "m2", 2)),
            additional: vec![present("g2", "m1", 1)],
        },
        Some(3),
    );
    let json = serde_json::to_string_pretty(&report).unwrap() + "\n";
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("gen/apple/NotificationServiceTests/report.json");
    if std::env::var_os("UPDATE_FIXTURES").is_some() {
        fs::write(&path, &json).expect("write the fixture");
    }
    if fs::read_to_string(&path).unwrap_or_default() != json {
        eprintln!("{json}");
        panic!(
            "the extension's fixture differs from the above: run this test with UPDATE_FIXTURES=1"
        );
    }
}
