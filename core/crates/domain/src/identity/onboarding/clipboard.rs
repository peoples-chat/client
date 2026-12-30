// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (capture, shouldClear,
// clear(matching:)) and whitenoise-ios/whitenoise-iosTests/SensitiveClipboardTests.swift
//! A private key that was pasted is taken off the system's clipboard once it was used, while the clipboard still holds
//! it. Whether it does is told by the clipboard's change count, taken at the paste: the clipboard's text is never read,
//! so no notice of a paste shows, and what the user copied since is never cleared.
//!
//! Only Apple's systems count the clipboard's changes. Elsewhere whoever runs the core gives it no clipboard
//! (`ports::Pasteboard`): there is no generation, and nothing is cleared.

use std::sync::{Mutex, MutexGuard, PoisonError};

use zeroize::Zeroizing;

use super::key_input::{KeyInput, KeyInputFrom, classify};
use crate::ports::Pasteboard;

/// The clipboard's generation, kept from the paste to the clear.
pub type Generation = u32;

/// The low bits are enough to tell a change.
fn generation_of(change_count: i64) -> Generation {
    change_count as Generation
}

/// Whether the clipboard provably still holds what was pasted when `captured` was taken: its generation is unchanged,
/// and it holds text.
pub fn should_clear(captured: Generation, current: Generation, has_strings: bool) -> bool {
    captured == current && has_strings
}

/// The generation now, at a paste.
pub fn capture(pasteboard: &(impl Pasteboard + ?Sized)) -> Generation {
    generation_of(pasteboard.change_count())
}

/// Empties the clipboard when it still holds what was pasted at `captured`. True when it did.
pub fn clear_matching(pasteboard: &(impl Pasteboard + ?Sized), captured: Generation) -> bool {
    let current = generation_of(pasteboard.change_count());
    if !should_clear(captured, current, pasteboard.has_strings()) {
        return false;
    }
    pasteboard.clear();
    true
}

/// The private key a paste put in the sign-in's key field, with the clipboard's generation at that paste, from the
/// paste until the sign-in used the key or the form was left. The page kept this before, and the key with it.
#[derive(Default)]
pub struct PastedKeys(Mutex<Paste>);

#[derive(Default)]
struct Paste {
    /// A paste has begun: the generation at it, taken before its text was used. None where the system does not count
    /// the clipboard's changes.
    began: Option<Option<Generation>>,
    /// What the last paste left in the field, when that was a private key.
    key: Option<(Generation, Zeroizing<String>)>,
}

fn private_key(text: &str) -> Option<Zeroizing<String>> {
    match classify(text, KeyInputFrom::Field) {
        KeyInput::PrivateKey { nsec } => Some(Zeroizing::new(nsec)),
        _ => None,
    }
}

impl PastedKeys {
    fn paste(&self) -> MutexGuard<'_, Paste> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A paste begins.
    pub fn began(&self, pasteboard: Option<&(impl Pasteboard + ?Sized)>) {
        self.paste().began = Some(pasteboard.map(capture));
    }

    /// The field's text after the paste that began. Anything but a private key leaves no paste to clear by.
    pub fn made(&self, text: &str) {
        let mut paste = self.paste();
        let Some(generation) = paste.began.take() else {
            return;
        };
        paste.key = generation.zip(private_key(text));
    }

    /// A sign-in starts with `nsec`, so the paste is used up. The generation to clear by once the sign-in ended: only
    /// when it is the key that was pasted, not one edited since.
    pub fn used_for(&self, nsec: &str) -> Option<Generation> {
        let (generation, pasted) = self.paste().key.take()?;
        (private_key(nsec)? == pasted).then_some(generation)
    }

    /// The form is left without a sign-in: the generation to clear a pasted key by.
    pub fn left(&self) -> Option<Generation> {
        let mut paste = self.paste();
        paste.began = None;
        paste.key.take().map(|(generation, _)| generation)
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use super::*;

    const NSEC: &str = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";

    /// A clipboard the key was just copied to, and a form it is pasted into.
    fn pasted(text: &str) -> (InMemory, PastedKeys, Generation) {
        let (pasteboard, pastes) = (InMemory::default(), PastedKeys::default());
        pasteboard.copy(NSEC);
        let generation = capture(&pasteboard);
        pastes.began(Some(&pasteboard));
        pastes.made(text);
        (pasteboard, pastes, generation)
    }

    #[test]
    fn a_pasted_key_is_cleared_by_after_the_sign_in_that_used_it() {
        let (_, pastes, generation) = pasted(&format!(" {NSEC}\n"));
        assert_eq!(pastes.used_for(&NSEC.to_uppercase()), Some(generation));
        // Once.
        assert_eq!(pastes.used_for(NSEC), None);
        assert_eq!(pastes.left(), None);
    }

    #[test]
    fn a_key_that_was_edited_since_the_paste_is_not_the_clipboard_s() {
        use nostr::prelude::{Keys, ToBech32};
        let other = Keys::generate().secret_key().to_bech32().expect("a key");
        assert!(private_key(&other).is_some());
        let (_, pastes, _) = pasted(NSEC);
        assert_eq!(pastes.used_for(&other), None);
        // The paste is used up all the same.
        assert_eq!(pastes.used_for(NSEC), None);
    }

    #[test]
    fn a_paste_of_something_else_leaves_nothing_to_clear_by() {
        let (_, pastes, _) = pasted("hello");
        assert_eq!(pastes.used_for(NSEC), None);
        // A later paste replaces an earlier one, also with nothing.
        let (pasteboard, pastes, _) = pasted(NSEC);
        pastes.began(Some(&pasteboard));
        pastes.made("hello");
        assert_eq!(pastes.left(), None);
    }

    #[test]
    fn only_the_change_a_paste_made_is_its_text() {
        let (pasteboard, pastes) = (InMemory::default(), PastedKeys::default());
        // Typed, not pasted.
        pastes.made(NSEC);
        assert_eq!(pastes.used_for(NSEC), None);
        // Pasted, and typed on after it.
        pasteboard.copy(NSEC);
        pastes.began(Some(&pasteboard));
        pastes.made(NSEC);
        pastes.made("hello");
        assert_eq!(pastes.left(), Some(capture(&pasteboard)));
    }

    #[test]
    fn leaving_the_form_clears_by_the_paste_and_nothing_without_a_count_of_changes() {
        let (_, pastes, generation) = pasted(NSEC);
        assert_eq!(pastes.left(), Some(generation));
        assert_eq!(pastes.left(), None);
        let nowhere = PastedKeys::default();
        nowhere.began(None::<&InMemory>);
        nowhere.made(NSEC);
        assert_eq!(nowhere.used_for(NSEC), None);
    }

    /// `InMemorySensitivePasteboard`: never the system's, whose contents are the user's.
    #[derive(Default)]
    struct InMemory {
        count: Cell<i64>,
        text: RefCell<Option<String>>,
    }

    impl InMemory {
        fn copy(&self, text: &str) {
            self.count.set(self.count.get() + 1);
            *self.text.borrow_mut() = Some(text.to_owned());
        }
    }

    impl Pasteboard for InMemory {
        fn change_count(&self) -> i64 {
            self.count.get()
        }

        fn has_strings(&self) -> bool {
            self.text.borrow().is_some()
        }

        fn clear(&self) {
            self.count.set(self.count.get() + 1);
            *self.text.borrow_mut() = None;
        }
    }

    const SECRET: &str = "nsec1examplesecretkeythatshouldnotleak";

    #[test]
    fn clear_wipes_the_pasteboard_when_it_did_not_change_since_the_paste() {
        let pasteboard = InMemory::default();
        pasteboard.copy(SECRET);
        let token = capture(&pasteboard);
        assert!(clear_matching(&pasteboard, token));
        assert!(!pasteboard.has_strings());
    }

    #[test]
    fn clear_leaves_what_the_user_copied_after_the_paste() {
        let pasteboard = InMemory::default();
        pasteboard.copy(SECRET);
        let token = capture(&pasteboard);
        pasteboard.copy("https://example.com/some-link");
        assert!(!clear_matching(&pasteboard, token));
        assert_eq!(
            pasteboard.text.borrow().as_deref(),
            Some("https://example.com/some-link")
        );
    }

    #[test]
    fn clear_does_nothing_when_the_pasteboard_holds_no_text() {
        let pasteboard = InMemory::default();
        let token = capture(&pasteboard);
        let before = pasteboard.change_count();
        assert!(!clear_matching(&pasteboard, token));
        assert_eq!(pasteboard.change_count(), before);
    }

    #[test]
    fn should_clear_only_an_unchanged_generation_with_text() {
        assert!(should_clear(4, 4, true));
        assert!(!should_clear(4, 5, true));
        assert!(!should_clear(4, 4, false));
    }

    #[test]
    fn the_generation_keeps_its_low_bits() {
        assert_eq!(generation_of(7), 7);
        assert_ne!(generation_of(1 << 32 | 7), generation_of(1 << 32 | 8));
    }
}
