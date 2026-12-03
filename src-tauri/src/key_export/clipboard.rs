// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (a secret expires after 120 s and stays on
// this device) and whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/common/Clipboard.kt
// (copySensitiveToClipboard: kept out of clipboard history, a later copy replaces the pending clear, and only the copy itself is
// cleared: what the user copied since stays)
//! A secret on the clipboard for two minutes, on this device only. Phones: the native side (plugins/phone). Computers: here.

use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use specta::Type;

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

/// The computer's clipboard, as far as a secret needs it.
pub(crate) trait Board: Send + 'static {
    /// Puts the text there, kept out of clipboard history and the cloud clipboard where the system has those. False when
    /// it could not.
    fn put(&mut self, text: &str) -> bool;
    /// What it holds as text; none when it holds no text, or cannot be read.
    fn text(&mut self) -> Option<String>;
    fn clear(&mut self);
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
pub(crate) struct SecretClipboard<B> {
    held: Mutex<Held<B>>,
    open: fn() -> Option<B>,
}

fn digest(text: &str) -> [u8; 32] {
    Sha256::digest(text.as_bytes()).into()
}

impl<B: Board> SecretClipboard<B> {
    pub(crate) fn new(open: fn() -> Option<B>) -> Self {
        Self {
            held: Mutex::new(Held {
                board: None,
                copies: 0,
                digest: None,
            }),
            open,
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
    text: zeroize::Zeroizing<String>,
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

/// The clipboard of macOS, Windows and Linux (X11, also through XWayland).
#[cfg(desktop)]
pub(crate) struct SystemBoard(arboard::Clipboard);

#[cfg(desktop)]
impl SystemBoard {
    pub(crate) fn open() -> Option<Self> {
        arboard::Clipboard::new().ok().map(Self)
    }
}

#[cfg(desktop)]
impl Board for SystemBoard {
    fn put(&mut self, text: &str) -> bool {
        let set = self.0.set();
        #[cfg(target_os = "macos")]
        let set = {
            use arboard::SetExtApple;
            set.exclude_from_history()
        };
        #[cfg(target_os = "windows")]
        let set = {
            use arboard::SetExtWindows;
            set.exclude_from_cloud().exclude_from_history()
        };
        #[cfg(all(unix, not(target_os = "macos")))]
        let set = {
            use arboard::SetExtLinux;
            set.exclude_from_history()
        };
        set.text(text).is_ok()
    }

    fn text(&mut self) -> Option<String> {
        self.0.get_text().ok()
    }

    fn clear(&mut self) {
        let _ = self.0.clear();
    }
}

#[cfg(desktop)]
pub(crate) type DesktopSecretClipboard = Arc<SecretClipboard<SystemBoard>>;

#[cfg(desktop)]
pub(crate) fn desktop() -> DesktopSecretClipboard {
    Arc::new(SecretClipboard::new(SystemBoard::open))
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

    thread_local! {
        static BOARD: std::cell::RefCell<Option<Memory>> = const { std::cell::RefCell::new(None) };
    }

    fn opened() -> Option<Memory> {
        BOARD.with(|board| board.borrow().clone())
    }

    fn clipboard(board: &Memory) -> SecretClipboard<Memory> {
        let clipboard = SecretClipboard::new(opened);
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

        BOARD.with(|opened| *opened.borrow_mut() = None);
        let none = SecretClipboard::<Memory>::new(opened);
        assert_eq!(none.copy("nsec1secret"), None, "no clipboard to open");
    }

    #[test]
    fn the_clipboard_is_opened_once_and_kept() {
        let board = Memory::default();
        BOARD.with(|opened| *opened.borrow_mut() = Some(board.clone()));
        let clipboard = SecretClipboard::<Memory>::new(opened);
        clipboard.copy("one").expect("copied");
        BOARD.with(|opened| *opened.borrow_mut() = None);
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
            zeroize::Zeroizing::new("nsec1secret".into()),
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
            zeroize::Zeroizing::new("nsec1secret".into()),
            SECRET_LIFETIME,
        )
        .await;
        assert_eq!(outcome, CopySecretOutcome::Failed);
    }
}
