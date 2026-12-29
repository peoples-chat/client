// SPDX-License-Identifier: AGPL-3.0-only
//! A pasted key and the clipboard a core was given. The commands as the front end calls them are tested with the
//! app's (src-tauri/src/onboarding/command_tests.rs).

use super::*;
use crate::{
    api::chats::command_tests::{about, core},
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
};

/// A clipboard that counts its changes, as Apple's do.
#[derive(Default)]
struct Clipboard {
    held: std::sync::Mutex<(i64, Option<String>)>,
}

impl Clipboard {
    fn copy(&self, text: &str) {
        let mut held = self.held.lock().expect("lock");
        *held = (held.0 + 1, Some(text.to_owned()));
    }

    fn text(&self) -> Option<String> {
        self.held.lock().expect("lock").1.clone()
    }
}

impl crate::ports::Pasteboard for Clipboard {
    fn change_count(&self) -> i64 {
        self.held.lock().expect("lock").0
    }

    fn has_strings(&self) -> bool {
        self.held.lock().expect("lock").1.is_some()
    }

    fn clear(&self) {
        let mut held = self.held.lock().expect("lock");
        *held = (held.0 + 1, None);
    }
}

fn unopened() -> AppRuntime {
    let config = testing::config(Vec::new(), MemorySecretStore::default());
    RuntimeOwner::new(MarmotHost::new(None, config))
}

#[test]
fn a_pasted_key_is_taken_off_the_clipboard_the_core_was_given_unless_it_changed() {
    let clipboard = std::sync::Arc::new(Clipboard::default());
    let told = std::sync::Arc::new(|_: crate::ports::CoreEvent| {});
    let core = crate::Core::builder(unopened(), about(), told)
        .pasteboard(Some(clipboard.clone()))
        .build();

    clipboard.copy("nsec1examplesecretkeythatshouldnotleak");
    let pasted = pasted_key_generation(&core).expect("a generation");
    assert!(clear_pasted_key(&core, pasted));
    assert_eq!(clipboard.text(), None);

    // What the user copied after the paste is theirs.
    clipboard.copy("nsec1examplesecretkeythatshouldnotleak");
    let pasted = pasted_key_generation(&core).expect("a generation");
    clipboard.copy("https://example.com/some-link");
    assert!(!clear_pasted_key(&core, pasted));
    assert_eq!(
        clipboard.text().as_deref(),
        Some("https://example.com/some-link")
    );
}

#[test]
fn a_core_without_a_clipboard_has_no_generation_and_clears_nothing() {
    let core = core(&unopened());
    assert_eq!(pasted_key_generation(&core), None);
    assert!(!clear_pasted_key(&core, 0));
}
