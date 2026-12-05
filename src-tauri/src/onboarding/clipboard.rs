// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (capture, shouldClear,
// clear(matching:)) and whitenoise-ios/whitenoise-iosTests/SensitiveClipboardTests.swift
//! A private key that was pasted is taken off the system's clipboard once it was used, while the clipboard still holds
//! it. Whether it does is told by the clipboard's change count, taken at the paste: the clipboard's text is never read,
//! so no notice of a paste shows, and what the user copied since is never cleared.
//!
//! Only Apple's systems count the clipboard's changes. Elsewhere there is no generation, and nothing is cleared.

/// The system's clipboard, as far as this needs it: `SensitivePasteboard`.
pub trait Pasteboard {
    /// Goes up with every change of what the clipboard holds.
    fn change_count(&self) -> i64;
    /// It holds text. Asking does not read it.
    fn has_strings(&self) -> bool;
    /// Empties it, without publishing an empty text as a new copy.
    fn clear(&self);
}

/// The clipboard's generation, as the front end keeps it from the paste to the clear.
pub type Generation = u32;

/// What the front end is given: the low bits are enough to tell a change.
fn generation_of(change_count: i64) -> Generation {
    change_count as Generation
}

/// Whether the clipboard provably still holds what was pasted when `captured` was taken: its generation is unchanged,
/// and it holds text.
pub fn should_clear(captured: Generation, current: Generation, has_strings: bool) -> bool {
    captured == current && has_strings
}

/// The generation now, at a paste.
pub fn capture(pasteboard: &impl Pasteboard) -> Generation {
    generation_of(pasteboard.change_count())
}

/// Empties the clipboard when it still holds what was pasted at `captured`. True when it did.
pub fn clear_matching(pasteboard: &impl Pasteboard, captured: Generation) -> bool {
    let current = generation_of(pasteboard.change_count());
    if !should_clear(captured, current, pasteboard.has_strings()) {
        return false;
    }
    pasteboard.clear();
    true
}

/// The system's generation now; none where the system does not count the clipboard's changes.
pub fn system_generation() -> Option<Generation> {
    system::pasteboard().map(|pasteboard| capture(&pasteboard))
}

/// Empties the system's clipboard when it still holds what was pasted at `captured`.
pub fn clear_system(captured: Generation) -> bool {
    system::pasteboard().is_some_and(|pasteboard| clear_matching(&pasteboard, captured))
}

#[cfg(target_os = "ios")]
mod system {
    use objc2::{rc::Retained, runtime::AnyObject};
    use objc2_foundation::{NSArray, NSDate, NSDictionary, NSString};
    use objc2_ui_kit::{UIPasteboard, UIPasteboardOptionExpirationDate};

    pub struct General(Retained<UIPasteboard>);

    pub fn pasteboard() -> Option<General> {
        Some(General(UIPasteboard::generalPasteboard()))
    }

    impl super::Pasteboard for General {
        fn change_count(&self) -> i64 {
            // SAFETY: reading a property of the general pasteboard; UIKit allows it from any thread.
            unsafe { self.0.changeCount() as i64 }
        }

        fn has_strings(&self) -> bool {
            // SAFETY: as above. It does not read the text, so no paste notice shows.
            unsafe { self.0.hasStrings() }
        }

        fn clear(&self) {
            // No items, expiring now: the pasteboard is not republished with an empty string (SensitiveClipboard.clear).
            let items = NSArray::<NSDictionary<NSString, AnyObject>>::new();
            let now = NSDate::now();
            // SAFETY: a constant of UIKit.
            let key = unsafe { UIPasteboardOptionExpirationDate };
            let options = NSDictionary::<NSString, AnyObject>::from_slices(&[key], &[now.as_ref()]);
            // SAFETY: an empty list of items, and the expiration date as an `NSDate`, as UIKit asks.
            unsafe { self.0.setItems_options(&items, &options) };
        }
    }
}

#[cfg(target_os = "macos")]
mod system {
    use objc2::rc::Retained;
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    use objc2_foundation::NSArray;

    pub struct General(Retained<NSPasteboard>);

    pub fn pasteboard() -> Option<General> {
        Some(General(NSPasteboard::generalPasteboard()))
    }

    impl super::Pasteboard for General {
        fn change_count(&self) -> i64 {
            self.0.changeCount() as i64
        }

        fn has_strings(&self) -> bool {
            // SAFETY: a constant of AppKit. Asking for the types does not read the text.
            let string = unsafe { NSPasteboardTypeString };
            self.0
                .availableTypeFromArray(&NSArray::from_slice(&[string]))
                .is_some()
        }

        fn clear(&self) {
            self.0.clearContents();
        }
    }
}

#[cfg(not(any(target_os = "ios", target_os = "macos")))]
mod system {
    /// No system here counts the clipboard's changes.
    pub enum General {}

    pub fn pasteboard() -> Option<General> {
        None
    }

    impl super::Pasteboard for General {
        fn change_count(&self) -> i64 {
            match *self {}
        }

        fn has_strings(&self) -> bool {
            match *self {}
        }

        fn clear(&self) {
            match *self {}
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use super::*;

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

    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    #[test]
    fn elsewhere_there_is_no_generation_and_nothing_is_cleared() {
        assert_eq!(system_generation(), None);
        assert!(!clear_system(0));
    }
}
