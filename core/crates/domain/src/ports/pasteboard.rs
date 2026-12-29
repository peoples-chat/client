// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (SensitivePasteboard)
//! The system's clipboard, as far as a pasted key needs it. When the clipboard is emptied is decided in
//! `identity::onboarding::clipboard`.

/// A clipboard that counts its changes. Only Apple's systems have one: elsewhere a core is given none.
pub trait Pasteboard {
    /// Goes up with every change of what the clipboard holds.
    fn change_count(&self) -> i64;
    /// It holds text. Asking does not read it.
    fn has_strings(&self) -> bool;
    /// Empties it, without publishing an empty text as a new copy.
    fn clear(&self);
}

/// The clipboard as a core holds it: asked from any thread.
pub type SystemPasteboard = std::sync::Arc<dyn Pasteboard + Send + Sync>;
