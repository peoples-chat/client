// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (UIPasteboard as a
// SensitivePasteboard)
//! The system's clipboard for the core (`ports::Pasteboard`): AppKit's and UIKit's general pasteboard. When it is
//! emptied is the core's rule (`identity::onboarding::clipboard`).
//!
//! Only Apple's systems count the clipboard's changes. Elsewhere the core is given none.

use pc_domain::ports::SystemPasteboard;

/// The system's clipboard; none where the system does not count the clipboard's changes.
pub(crate) fn system() -> Option<SystemPasteboard> {
    system::pasteboard()
}

#[cfg(target_os = "ios")]
mod system {
    use std::sync::Arc;

    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSArray, NSDate, NSDictionary, NSString};
    use objc2_ui_kit::{UIPasteboard, UIPasteboardOptionExpirationDate};
    use pc_domain::ports::{Pasteboard, SystemPasteboard};

    /// The general pasteboard, asked for at each call: UIKit hands out the same one.
    struct General;

    pub fn pasteboard() -> Option<SystemPasteboard> {
        Some(Arc::new(General))
    }

    impl Pasteboard for General {
        fn change_count(&self) -> i64 {
            // SAFETY: reading a property of the general pasteboard; UIKit allows it from any thread.
            unsafe { UIPasteboard::generalPasteboard().changeCount() as i64 }
        }

        fn has_strings(&self) -> bool {
            // SAFETY: as above. It does not read the text, so no paste notice shows.
            unsafe { UIPasteboard::generalPasteboard().hasStrings() }
        }

        fn clear(&self) {
            // No items, expiring now: the pasteboard is not republished with an empty string (SensitiveClipboard.clear).
            let items = NSArray::<NSDictionary<NSString, AnyObject>>::new();
            let now = NSDate::now();
            // SAFETY: a constant of UIKit.
            let key = unsafe { UIPasteboardOptionExpirationDate };
            let options = NSDictionary::<NSString, AnyObject>::from_slices(&[key], &[now.as_ref()]);
            // SAFETY: an empty list of items, and the expiration date as an `NSDate`, as UIKit asks.
            unsafe { UIPasteboard::generalPasteboard().setItems_options(&items, &options) };
        }
    }
}

#[cfg(target_os = "macos")]
mod system {
    use std::sync::Arc;

    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    use objc2_foundation::NSArray;
    use pc_domain::ports::{Pasteboard, SystemPasteboard};

    /// The general pasteboard, asked for at each call: AppKit hands out the same one.
    struct General;

    pub fn pasteboard() -> Option<SystemPasteboard> {
        Some(Arc::new(General))
    }

    impl Pasteboard for General {
        fn change_count(&self) -> i64 {
            NSPasteboard::generalPasteboard().changeCount() as i64
        }

        fn has_strings(&self) -> bool {
            // SAFETY: a constant of AppKit. Asking for the types does not read the text.
            let string = unsafe { NSPasteboardTypeString };
            NSPasteboard::generalPasteboard()
                .availableTypeFromArray(&NSArray::from_slice(&[string]))
                .is_some()
        }

        fn clear(&self) {
            NSPasteboard::generalPasteboard().clearContents();
        }
    }
}

#[cfg(not(any(target_os = "ios", target_os = "macos")))]
mod system {
    use pc_domain::ports::SystemPasteboard;

    /// No system here counts the clipboard's changes.
    pub fn pasteboard() -> Option<SystemPasteboard> {
        None
    }
}

#[cfg(test)]
mod tests {
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    #[test]
    fn elsewhere_the_core_is_given_no_clipboard() {
        assert!(super::system().is_none());
    }
}
