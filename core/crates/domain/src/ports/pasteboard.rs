// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (SensitivePasteboard)
// and whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/common/Clipboard.kt (copySensitiveToClipboard)
//! The system's clipboard, as far as a key needs it: a pasted one is taken off it (`Pasteboard`; when is decided in
//! `identity::onboarding::clipboard`), and a copied one stays for two minutes (`Board` and `ExpiringClipboard`; the
//! rule is `identity::key_export::clipboard`).

use std::time::Duration;

use async_trait::async_trait;
use zeroize::Zeroizing;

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

/// A clipboard a secret is put on and taken off again, as a computer has one.
pub trait Board: Send + 'static {
    /// Puts the text there, kept out of clipboard history and the cloud clipboard where the system has those. False
    /// when it could not.
    fn put(&mut self, text: &str) -> bool;
    /// What it holds as text; none when it holds no text, or cannot be read.
    fn text(&mut self) -> Option<String>;
    fn clear(&mut self);
}

/// A clipboard that takes a secret with its lifetime, keeps it on this device, and takes it away itself, as a phone's
/// system does.
#[async_trait]
pub trait ExpiringClipboard: Send + Sync {
    /// False when nothing was copied.
    async fn copy(&self, text: Zeroizing<String>, lifetime: Duration) -> bool;
}
