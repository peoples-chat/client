// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (scene phases, onOpenURL) and
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/MainActivity.kt (the pending link)
//! The plugin `phone`, and the links the system opens the app with. See plugins/phone/README.md.

use std::sync::{Mutex, PoisonError};

use tauri::{AppHandle, Manager};
use tauri_plugin_phone::PhoneExt;
use tauri_specta::Event;

use crate::events::{LinkOpened, ScenePhaseChanged};

/// The link that waits for the page: it can come before the page listens. A newer one replaces it.
#[derive(Default)]
pub struct OpenedLink(Mutex<Option<String>>);

impl OpenedLink {
    pub(crate) fn put(&self, link: String) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(link);
    }

    pub(crate) fn take(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).take()
    }
}

/// The link of the system's latest open, whole: an invite link's token is its `#` part (docs/invite-protocol.md),
/// which iOS's universal links and Android's App Links hand over with the rest.
#[cfg_attr(desktop, allow(dead_code))]
pub(crate) fn link_of(urls: Vec<tauri::Url>) -> Option<String> {
    urls.into_iter().next_back().map(String::from)
}

/// Keeps the link for the page, and tells it. It can come before the app's setup. Links are not logged: they name people.
pub(crate) fn opened(app: &AppHandle, link: String) {
    app.state::<OpenedLink>().put(link);
    // The only failure is a window that is closing, which needs no event.
    let _ = LinkOpened {}.emit(app);
}

/// Tells the page when the app comes and goes.
pub(crate) fn launch(app: &AppHandle) {
    if cfg!(desktop) {
        return;
    }
    let (phone, handle) = (app.phone(), app.clone());
    tauri::async_runtime::spawn(async move {
        let listening = phone.listen(move |change| {
            let _ = ScenePhaseChanged { change }.emit(&handle);
        });
        // Without it the app lock still holds at launch, and the cover stays until the app is started again.
        let _ = listening.await;
    });
}

#[cfg(test)]
mod tests {
    use super::{OpenedLink, link_of};

    #[test]
    fn a_web_link_keeps_its_invite_token_and_the_latest_link_wins() {
        let npub = "npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsmf4d2";
        let token = "AbCdEfGhIjKlMnOpQrSt-_";
        let invite = format!("https://on.peoples.chat/{npub}#{token}");
        let urls = ["marmot://chat/aa", &invite]
            .map(|url| url.parse().unwrap())
            .to_vec();
        assert_eq!(link_of(urls), Some(invite));
        assert_eq!(link_of(Vec::new()), None);
    }

    #[test]
    fn a_link_waits_until_it_is_taken_and_a_newer_one_replaces_it() {
        let link = OpenedLink::default();
        assert_eq!(link.take(), None);
        link.put("marmot://chat/aa".into());
        link.put("marmot://chat/bb".into());
        assert_eq!(link.take().as_deref(), Some("marmot://chat/bb"));
        assert_eq!(link.take(), None);
    }
}
