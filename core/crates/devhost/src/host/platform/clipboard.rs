// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! The clipboard of a world's device, in memory. A key that is copied in a world is not on the clipboard of the
//! computer the dev host runs on: a test would replace what its person copied there, and a key would lie about. So
//! what is copied in a world can be pasted nowhere.
//!
//! It is one clipboard for all a core asks of one: where a computer's core puts a key and takes it off again, where a
//! phone's system keeps a key for as long as it is told, and what an Apple system counts the changes of.

use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use async_trait::async_trait;
use pc_domain::ports::{Board, ExpiringClipboard, Pasteboard};
use zeroize::Zeroizing;

#[derive(Clone, Default)]
pub(super) struct Clipboard(Arc<Mutex<Held>>);

#[derive(Default)]
struct Held {
    text: Option<String>,
    /// Goes up with every change, as an Apple system counts them.
    changes: i64,
}

impl Clipboard {
    fn held(&self) -> MutexGuard<'_, Held> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Which change this was.
    fn hold(&self, text: Option<String>) -> i64 {
        let mut held = self.held();
        held.text = text;
        held.changes += 1;
        held.changes
    }
}

impl Board for Clipboard {
    fn put(&mut self, text: &str) -> bool {
        self.hold(Some(text.to_owned()));
        true
    }

    fn text(&mut self) -> Option<String> {
        self.held().text.clone()
    }

    fn clear(&mut self) {
        self.hold(None);
    }
}

impl Pasteboard for Clipboard {
    fn change_count(&self) -> i64 {
        self.held().changes
    }

    fn has_strings(&self) -> bool {
        self.held().text.is_some()
    }

    fn clear(&self) {
        self.hold(None);
    }
}

#[async_trait]
impl ExpiringClipboard for Clipboard {
    async fn copy(&self, text: Zeroizing<String>, lifetime: Duration) -> bool {
        let copy = self.hold(Some(text.to_string()));
        let kept = self.clone();
        // The system takes it away itself, unless something else was copied since.
        tokio::spawn(async move {
            tokio::time::sleep(lifetime).await;
            let mut held = kept.held();
            if held.changes == copy {
                held.text = None;
                held.changes += 1;
            }
        });
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_computer_s_core_puts_a_text_on_it_and_takes_it_off_and_every_change_is_counted() {
        let clipboard = Clipboard::default();
        let mut board = clipboard.clone();
        assert_eq!(clipboard.change_count(), 0);
        assert!(!clipboard.has_strings());
        assert_eq!(board.text(), None);
        assert!(board.put("nsec1…"));
        assert_eq!(board.text().as_deref(), Some("nsec1…"));
        assert!(clipboard.has_strings());
        assert_eq!(clipboard.change_count(), 1);
        Board::clear(&mut board);
        assert_eq!(board.text(), None);
        assert_eq!(clipboard.change_count(), 2);
        // An Apple system's clear is the same clipboard's.
        board.put("again");
        Pasteboard::clear(&clipboard);
        assert!(!clipboard.has_strings());
        assert_eq!(clipboard.change_count(), 4);
    }

    #[test]
    fn a_phone_s_system_takes_a_key_away_after_its_time_unless_something_else_was_copied() {
        crate::host::testing::runtime().block_on(async {
            let brief = Duration::from_millis(40);
            let clipboard = Clipboard::default();
            let key = || Zeroizing::new("nsec1…".to_owned());
            assert!(clipboard.copy(key(), brief).await);
            assert!(clipboard.has_strings());
            tokio::time::sleep(brief * 5).await;
            assert!(!clipboard.has_strings());

            // What was copied since stays.
            assert!(clipboard.copy(key(), brief).await);
            clipboard.clone().put("a recipe");
            tokio::time::sleep(brief * 5).await;
            assert_eq!(clipboard.clone().text().as_deref(), Some("a recipe"));
        });
    }
}
