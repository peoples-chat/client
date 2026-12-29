// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (a secret stays on this device) and
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/common/Clipboard.kt (copySensitiveToClipboard: kept out
// of clipboard history)
//! The system's clipboard for a copied key. When it is cleared is the core's rule
//! (core/crates/domain/src/identity/key_export/clipboard.rs); a phone's native side (plugins/phone) keeps the time itself.

use pc_domain::identity::key_export::clipboard::SecretCopies;
use tauri::AppHandle;

/// The clipboard of macOS, Windows and Linux (X11, also through XWayland).
#[cfg(desktop)]
struct SystemBoard(arboard::Clipboard);

#[cfg(desktop)]
impl pc_domain::ports::Board for SystemBoard {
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

/// The phone's own way: iOS lets the copy expire and keeps it from other devices; Android marks it sensitive and clears
/// it then, unless something else was copied meanwhile.
#[cfg(mobile)]
struct Phone(AppHandle);

#[cfg(mobile)]
#[async_trait::async_trait]
impl pc_domain::ports::ExpiringClipboard for Phone {
    async fn copy(&self, text: zeroize::Zeroizing<String>, lifetime: std::time::Duration) -> bool {
        use tauri_plugin_phone::PhoneExt;
        self.0
            .phone()
            .copy_secret(text.to_string(), lifetime.as_secs())
            .await
            .is_ok()
    }
}

/// Where the app's core copies a key to.
pub(crate) fn system(app: &AppHandle) -> Option<SecretCopies> {
    #[cfg(desktop)]
    {
        use pc_domain::ports::Board;
        let _ = app;
        // Opened at the first copy and kept: on Linux the clipboard's text is served by the process that put it there.
        Some(SecretCopies::board(|| {
            let board = arboard::Clipboard::new().ok()?;
            Some(Box::new(SystemBoard(board)) as Box<dyn Board>)
        }))
    }
    #[cfg(mobile)]
    {
        Some(SecretCopies::System(std::sync::Arc::new(Phone(
            app.clone(),
        ))))
    }
}
