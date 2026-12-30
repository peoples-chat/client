// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (a secret expires after 120 s and stays on
// this device) and whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/common/Clipboard.kt
// (copySensitiveToClipboard: kept out of clipboard history, a later copy replaces the pending clear, and only the copy itself is
// cleared: what the user copied since stays)
//! A secret on the clipboard for two minutes, on this device only. A computer's clipboard is put on and cleared from
//! here (`ports::Board`); a phone's system takes the secret with its lifetime (`ports::ExpiringClipboard`).

use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use specta::Type;
use zeroize::Zeroizing;

use crate::ports::{Board, ExpiringClipboard};

/// How long a copied secret stays on the clipboard: White Noise iOS's `defaultExpirationInterval`.
pub const SECRET_LIFETIME: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CopySecretOutcome {
    /// On the clipboard, until it is taken away after `seconds`, or the user copies something else.
    Copied { seconds: u32 },
    /// The system's clipboard could not be written. Nothing was copied.
    Failed,
}

impl CopySecretOutcome {
    pub(crate) fn copied() -> Self {
        Self::Copied {
            seconds: SECRET_LIFETIME.as_secs() as u32,
        }
    }
}

struct Held<B> {
    board: Option<B>,
    /// Counts the copies: an older copy's deadline clears nothing.
    copies: u64,
    /// Of the last copy, while it may still be there. The secret itself is not kept.
    digest: Option<[u8; 32]>,
}

/// The secret last copied, and the clipboard it went to. The board is opened once and kept: on Linux the clipboard's text is
/// served by the process that put it there, for as long as that holds it.
pub struct SecretClipboard<B> {
    held: Mutex<Held<B>>,
    open: Box<dyn Fn() -> Option<B> + Send + Sync>,
}

fn digest(text: &str) -> [u8; 32] {
    Sha256::digest(text.as_bytes()).into()
}

impl<B: Board> SecretClipboard<B> {
    pub fn new(open: impl Fn() -> Option<B> + Send + Sync + 'static) -> Self {
        Self {
            held: Mutex::new(Held {
                board: None,
                copies: 0,
                digest: None,
            }),
            open: Box::new(open),
        }
    }

    fn held(&self) -> MutexGuard<'_, Held<B>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Copies a secret. The number names this copy for `expire`; none when nothing was copied.
    pub(crate) fn copy(&self, text: &str) -> Option<u64> {
        let mut held = self.held();
        if held.board.is_none() {
            held.board = (self.open)();
        }
        if !held.board.as_mut()?.put(text) {
            return None;
        }
        held.copies += 1;
        held.digest = Some(digest(text));
        Some(held.copies)
    }

    /// The deadline of copy `copy`: clears the clipboard when that is still the last copy and the clipboard still holds it.
    /// True when it cleared.
    pub(crate) fn expire(&self, copy: u64) -> bool {
        let mut held = self.held();
        if held.copies != copy {
            return false;
        }
        self.clear_held(&mut held)
    }

    /// The app ends: a secret it copied does not stay behind.
    pub(crate) fn clear_now(&self) -> bool {
        let mut held = self.held();
        self.clear_held(&mut held)
    }

    fn clear_held(&self, held: &mut Held<B>) -> bool {
        let Some(copied) = held.digest.take() else {
            return false;
        };
        let Some(board) = held.board.as_mut() else {
            return false;
        };
        // What the user copied since, or anything that is not text, is theirs and stays.
        if board.text().is_none_or(|text| digest(&text) != copied) {
            return false;
        }
        board.clear();
        true
    }
}

/// Copies a secret and takes it away after `lifetime`, unless it was replaced. Waits for nothing but the copy.
pub(crate) async fn copy_for_a_while<B: Board>(
    clipboard: &Arc<SecretClipboard<B>>,
    text: Zeroizing<String>,
    lifetime: Duration,
) -> CopySecretOutcome {
    let writing = Arc::clone(clipboard);
    let copied = tokio::task::spawn_blocking(move || writing.copy(&text))
        .await
        .ok()
        .flatten();
    let Some(copy) = copied else {
        return CopySecretOutcome::Failed;
    };
    let expiring = Arc::clone(clipboard);
    tokio::spawn(async move {
        tokio::time::sleep(lifetime).await;
        let _ = tokio::task::spawn_blocking(move || expiring.expire(copy)).await;
    });
    CopySecretOutcome::copied()
}

impl Board for Box<dyn Board> {
    fn put(&mut self, text: &str) -> bool {
        (**self).put(text)
    }
    fn text(&mut self) -> Option<String> {
        (**self).text()
    }
    fn clear(&mut self) {
        (**self).clear();
    }
}

/// Where a core copies a secret to.
#[derive(Clone)]
pub enum SecretCopies {
    /// A clipboard the core puts the secret on and takes it off again: a computer's.
    Board(Arc<SecretClipboard<Box<dyn Board>>>),
    /// A system that takes the secret with its lifetime and takes it away itself: a phone's.
    System(Arc<dyn ExpiringClipboard>),
}

impl SecretCopies {
    /// A computer's clipboard. `open` is asked at the first copy, and what it answers is kept.
    pub fn board(open: impl Fn() -> Option<Box<dyn Board>> + Send + Sync + 'static) -> Self {
        Self::Board(Arc::new(SecretClipboard::new(open)))
    }

    /// Puts a secret on the clipboard for `SECRET_LIFETIME`.
    pub async fn copy(&self, text: Zeroizing<String>) -> CopySecretOutcome {
        match self {
            Self::Board(clipboard) => copy_for_a_while(clipboard, text, SECRET_LIFETIME).await,
            Self::System(system) => {
                if system.copy(text, SECRET_LIFETIME).await {
                    CopySecretOutcome::copied()
                } else {
                    CopySecretOutcome::Failed
                }
            }
        }
    }

    /// Whoever runs the core ends: a secret it copied, and that is still there, goes with it. A phone's system keeps
    /// the lifetime itself.
    pub fn clear_now(&self) -> bool {
        match self {
            Self::Board(clipboard) => clipboard.clear_now(),
            Self::System(_) => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A clipboard in memory, which other apps can write to as well.
    #[derive(Clone, Default)]
    struct Memory(Arc<Mutex<MemoryState>>);

    #[derive(Default)]
    struct MemoryState {
        text: Option<String>,
        refuses: bool,
        clears: u32,
    }

    impl Memory {
        fn state(&self) -> MutexGuard<'_, MemoryState> {
            self.0.lock().unwrap_or_else(PoisonError::into_inner)
        }
        fn holds(&self) -> Option<String> {
            self.state().text.clone()
        }
        fn another_app_copies(&self, text: &str) {
            self.state().text = Some(text.into());
        }
    }

    impl Board for Memory {
        fn put(&mut self, text: &str) -> bool {
            let mut state = self.state();
            if state.refuses {
                return false;
            }
            state.text = Some(text.into());
            true
        }
        fn text(&mut self) -> Option<String> {
            self.state().text.clone()
        }
        fn clear(&mut self) {
            let mut state = self.state();
            state.text = None;
            state.clears += 1;
        }
    }

    fn clipboard(board: &Memory) -> SecretClipboard<Memory> {
        let clipboard = SecretClipboard::new(|| None);
        clipboard.held().board = Some(board.clone());
        clipboard
    }

    #[test]
    fn a_copied_secret_is_cleared_at_its_deadline() {
        let board = Memory::default();
        let clipboard = clipboard(&board);
        let copy = clipboard.copy("nsec1secret").expect("copied");
        assert_eq!(board.holds().as_deref(), Some("nsec1secret"));
        assert!(clipboard.expire(copy));
        assert_eq!(board.holds(), None);
        assert!(!clipboard.expire(copy), "once");
        assert_eq!(board.state().clears, 1);
    }

    #[test]
    fn what_the_user_copied_since_stays() {
        let board = Memory::default();
        let clipboard = clipboard(&board);
        let copy = clipboard.copy("nsec1secret").expect("copied");
        board.another_app_copies("a shopping list");
        assert!(!clipboard.expire(copy));
        assert_eq!(board.holds().as_deref(), Some("a shopping list"));
        assert_eq!(board.state().clears, 0);
    }

    #[test]
    fn a_later_copy_replaces_the_pending_clear() {
        let board = Memory::default();
        let clipboard = clipboard(&board);
        let first = clipboard.copy("ncryptsec1first").expect("copied");
        let second = clipboard.copy("ncryptsec1second").expect("copied");
        assert!(
            !clipboard.expire(first),
            "the first deadline is not the second copy's"
        );
        assert_eq!(board.holds().as_deref(), Some("ncryptsec1second"));
        assert!(clipboard.expire(second));
        assert_eq!(board.holds(), None);
    }

    #[test]
    fn a_secret_still_there_is_cleared_when_the_app_ends() {
        let board = Memory::default();
        let clipboard = clipboard(&board);
        assert!(!clipboard.clear_now(), "nothing copied, nothing cleared");
        board.another_app_copies("theirs");
        clipboard.copy("nsec1secret").expect("copied");
        assert!(clipboard.clear_now());
        assert_eq!(board.holds(), None);
        board.another_app_copies("theirs again");
        assert!(!clipboard.clear_now());
        assert_eq!(board.holds().as_deref(), Some("theirs again"));
    }

    #[test]
    fn a_clipboard_that_cannot_be_written_copies_nothing() {
        let board = Memory::default();
        board.state().refuses = true;
        let clipboard = clipboard(&board);
        assert_eq!(clipboard.copy("nsec1secret"), None);
        assert_eq!(board.holds(), None);

        let none = SecretClipboard::<Memory>::new(|| None);
        assert_eq!(none.copy("nsec1secret"), None, "no clipboard to open");
    }

    #[test]
    fn the_clipboard_is_opened_once_and_kept() {
        let board = Memory::default();
        // What opening the system's clipboard answers: once this one, then none.
        let system = Arc::new(Mutex::new(Some(board.clone())));
        let opened = Arc::clone(&system);
        let clipboard = SecretClipboard::<Memory>::new(move || {
            opened.lock().unwrap_or_else(PoisonError::into_inner).take()
        });
        clipboard.copy("one").expect("copied");
        assert!(system.lock().expect("system").is_none(), "opened");
        clipboard
            .copy("two")
            .expect("the board kept from the first copy");
        assert_eq!(board.holds().as_deref(), Some("two"));
    }

    #[tokio::test(start_paused = true)]
    async fn the_copy_is_taken_away_after_two_minutes_and_not_before() {
        let board = Memory::default();
        let clipboard = Arc::new(clipboard(&board));
        let outcome = copy_for_a_while(
            &clipboard,
            Zeroizing::new("nsec1secret".into()),
            SECRET_LIFETIME,
        )
        .await;
        assert_eq!(outcome, CopySecretOutcome::Copied { seconds: 120 });
        tokio::time::sleep(Duration::from_secs(119)).await;
        assert_eq!(board.holds().as_deref(), Some("nsec1secret"));
        tokio::time::sleep(Duration::from_secs(2)).await;
        // The clear runs on a blocking thread: let it finish.
        for _ in 0..100 {
            if board.holds().is_none() {
                break;
            }
            tokio::task::yield_now().await;
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(board.holds(), None);
    }

    #[tokio::test]
    async fn a_failed_copy_says_so() {
        let board = Memory::default();
        board.state().refuses = true;
        let clipboard = Arc::new(clipboard(&board));
        let outcome = copy_for_a_while(
            &clipboard,
            Zeroizing::new("nsec1secret".into()),
            SECRET_LIFETIME,
        )
        .await;
        assert_eq!(outcome, CopySecretOutcome::Failed);
    }
}
