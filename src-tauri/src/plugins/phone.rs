// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (scene phases, onOpenURL),
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/MainActivity.kt (the pending link) and
// whitenoise-ios/whitenoise-ios/Core/AppLock.swift (what the system answers)
//! The plugin `phone`, and the links the system opens the app with. Here too: the system as the core asks it
//! (`ports::OwnerAuth` and `ports::Platform`), a phone's through the plugin and a computer's through its own
//! (desktop/owner.rs, the window). See plugins/phone/README.md.

use std::sync::{Mutex, PoisonError};

use pc_domain::{
    Core,
    ports::platform::{
        Appearance, Biometry, CameraAccess, LockCapability, OwnerAuth, PhoneSystem, Platform,
        SceneChange, ScenePhase, ScreenPrivacy, ThemeChoice,
    },
};
use tauri::{AppHandle, Manager};
use tauri_plugin_phone::{Error, PhoneExt};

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

/// Keeps the link for the page, and tells it through the core. It can come before the app's setup: then there is no
/// core yet and no page that listens, and the page takes the link when it starts. Links are not logged: they name
/// people.
pub(crate) fn opened(app: &AppHandle, link: String) {
    app.state::<OpenedLink>().put(link);
    if let Some(core) = app.try_state::<Core>() {
        core.link_opened();
    }
}

/// Tells the page when the app comes and goes.
pub(crate) fn launch(app: &AppHandle) {
    if cfg!(desktop) {
        return;
    }
    let (phone, core) = (app.phone(), app.state::<Core>().inner().clone());
    tauri::async_runtime::spawn(async move {
        let listening = phone.listen(move |change| core.scene_changed(scene_change(change)));
        // Without it the app lock still holds at launch, and the cover stays until the app is started again.
        let _ = listening.await;
    });
}

/// The system for the app's core.
pub(crate) struct System(pub(crate) AppHandle);

/// The phone's system; none on a computer, which has no scanner and locks with its own prompt.
fn phone_system() -> Option<PhoneSystem> {
    if cfg!(target_os = "ios") {
        Some(PhoneSystem::Ios)
    } else if cfg!(target_os = "android") {
        Some(PhoneSystem::Android)
    } else {
        None
    }
}

/// What the phone answered, as the page gets it. A system the plugin does not know cannot authenticate; a phone that
/// did not answer says nothing, so that the lock does not open because the plugin failed.
fn capability(answer: Result<tauri_plugin_phone::LockCapability, Error>) -> Option<LockCapability> {
    match answer {
        Ok(capability) => Some(LockCapability {
            available: capability.available,
            biometry: match capability.biometry {
                tauri_plugin_phone::Biometry::None => Biometry::None,
                tauri_plugin_phone::Biometry::FaceId => Biometry::FaceId,
                tauri_plugin_phone::Biometry::TouchId => Biometry::TouchId,
                tauri_plugin_phone::Biometry::OpticId => Biometry::OpticId,
            },
        }),
        Err(Error::Unsupported) => Some(LockCapability {
            available: false,
            biometry: Biometry::None,
        }),
        Err(Error::Native) => None,
    }
}

fn access(answer: tauri_plugin_phone::CameraAccess) -> CameraAccess {
    match answer {
        tauri_plugin_phone::CameraAccess::Granted => CameraAccess::Granted,
        tauri_plugin_phone::CameraAccess::NotDetermined => CameraAccess::NotDetermined,
        tauri_plugin_phone::CameraAccess::Denied => CameraAccess::Denied,
        tauri_plugin_phone::CameraAccess::Restricted => CameraAccess::Restricted,
    }
}

/// The app came or went, as the native side says it, in the core's type.
fn scene_change(change: tauri_plugin_phone::SceneChange) -> SceneChange {
    SceneChange {
        phase: match change.phase {
            tauri_plugin_phone::ScenePhase::Active => ScenePhase::Active,
            tauri_plugin_phone::ScenePhase::Inactive => ScenePhase::Inactive,
            tauri_plugin_phone::ScenePhase::Background => ScenePhase::Background,
        },
        at_ms: change.at_ms,
        cover: change.cover,
    }
}

/// What is kept from sight, as the native side takes it.
fn native_privacy(privacy: ScreenPrivacy) -> tauri_plugin_phone::ScreenPrivacy {
    tauri_plugin_phone::ScreenPrivacy {
        hide_content: privacy.hide_content,
        lock: privacy.lock,
        locked: privacy.locked,
    }
}

/// The app's theme, as the native side takes it.
#[cfg_attr(desktop, allow(dead_code))]
fn native_appearance(appearance: Appearance) -> tauri_plugin_phone::Appearance {
    tauri_plugin_phone::Appearance {
        theme: match appearance.theme {
            ThemeChoice::System => tauri_plugin_phone::ThemeChoice::System,
            ThemeChoice::Light => tauri_plugin_phone::ThemeChoice::Light,
            ThemeChoice::Dark => tauri_plugin_phone::ThemeChoice::Dark,
        },
        dark: appearance.dark,
    }
}

/// False without the window.
#[cfg_attr(mobile, allow(dead_code))]
fn set_window_theme<R: tauri::Runtime>(app: &AppHandle<R>, theme: ThemeChoice) -> bool {
    app.get_webview_window("main")
        .is_some_and(|window| window.set_theme(window_theme(theme)).is_ok())
}

/// None follows the system.
#[cfg_attr(mobile, allow(dead_code))]
fn window_theme(theme: ThemeChoice) -> Option<tauri::Theme> {
    match theme {
        ThemeChoice::System => None,
        ThemeChoice::Light => Some(tauri::Theme::Light),
        ThemeChoice::Dark => Some(tauri::Theme::Dark),
    }
}

#[async_trait::async_trait]
impl OwnerAuth for System {
    /// A computer asks its own system: Touch ID or the password on a Mac, Windows Hello on Windows; Linux cannot
    /// (desktop/owner.rs).
    async fn capability(&self) -> Option<LockCapability> {
        if cfg!(desktop) {
            return Some(crate::desktop::owner::capability().await);
        }
        capability(self.0.phone().capability().await)
    }

    async fn authenticate(&self, reason: String) -> bool {
        if cfg!(desktop) {
            return crate::desktop::owner::authenticate(reason).await;
        }
        self.0.phone().authenticate(reason).await.unwrap_or(false)
    }

    async fn set_privacy(&self, privacy: ScreenPrivacy) -> bool {
        let privacy = native_privacy(privacy);
        self.0.phone().set_privacy(privacy).await.is_ok()
    }

    async fn release_cover(&self, cover: u32) {
        let _ = self.0.phone().release_cover(cover).await;
    }
}

#[async_trait::async_trait]
impl Platform for System {
    fn phone_system(&self) -> Option<PhoneSystem> {
        phone_system()
    }

    /// The window's title bar on a computer; the status bar, the keyboard and the privacy cover on a phone.
    async fn set_appearance(&self, appearance: Appearance) -> bool {
        #[cfg(desktop)]
        {
            set_window_theme(&self.0, appearance.theme)
        }
        #[cfg(mobile)]
        {
            let appearance = native_appearance(appearance);
            self.0.phone().set_appearance(appearance).await.is_ok()
        }
    }

    async fn camera_access(&self) -> CameraAccess {
        let answer = self.0.phone().camera_access().await;
        answer.map_or(CameraAccess::NotDetermined, access)
    }

    async fn open_app_settings(&self) -> bool {
        self.0.phone().open_settings().await.unwrap_or(false)
    }

    fn take_opened_link(&self) -> Option<String> {
        self.0.state::<OpenedLink>().take()
    }

    fn protect_file(&self, path: &std::path::Path) -> bool {
        crate::media::read::protection::protect(path)
    }
}

#[cfg(test)]
mod tests {
    use tauri::test::{mock_builder, mock_context, noop_assets};

    use super::*;

    #[test]
    fn a_computer_is_no_phone_and_a_silent_phone_is_not_taken_for_one() {
        assert_eq!(phone_system(), None);
        let none = capability(Err(Error::Unsupported)).expect("an answer");
        assert!(!none.available);
        // The lock must not open because the plugin failed.
        assert_eq!(capability(Err(Error::Native)), None);
        let answered = tauri_plugin_phone::LockCapability {
            available: true,
            biometry: tauri_plugin_phone::Biometry::FaceId,
        };
        assert_eq!(
            capability(Ok(answered)),
            Some(LockCapability {
                available: true,
                biometry: Biometry::FaceId,
            })
        );
    }

    #[test]
    fn what_the_native_side_sends_and_gets_is_in_camel_case() {
        let change: tauri_plugin_phone::SceneChange =
            serde_json::from_str(r#"{"phase":"background","atMs":1764675600123.5,"cover":3}"#)
                .expect("a change");
        assert_eq!(change.cover, 3);
        assert_eq!(change.phase, tauri_plugin_phone::ScenePhase::Background);
        let privacy = native_privacy(ScreenPrivacy {
            hide_content: true,
            ..Default::default()
        });
        assert_eq!(
            serde_json::to_value(privacy).expect("JSON"),
            serde_json::json!({ "hideContent": true, "lock": false, "locked": false })
        );
        let answered: tauri_plugin_phone::LockCapability =
            serde_json::from_str(r#"{"available":true,"biometry":"touchId"}"#).expect("capability");
        assert_eq!(
            capability(Ok(answered)).map(|capability| capability.biometry),
            Some(Biometry::TouchId)
        );
        for (text, expected) in [
            (r#""granted""#, CameraAccess::Granted),
            (r#""notDetermined""#, CameraAccess::NotDetermined),
            (r#""denied""#, CameraAccess::Denied),
            (r#""restricted""#, CameraAccess::Restricted),
        ] {
            let parsed: tauri_plugin_phone::CameraAccess =
                serde_json::from_str(text).expect("access");
            assert_eq!(access(parsed), expected);
        }
    }

    /// The page's types and the native side's have the same shape: what the page gets and sends is what the native
    /// side sent and gets.
    #[test]
    fn the_page_and_the_native_side_say_the_same_in_json() {
        let json = |value: serde_json::Result<serde_json::Value>| value.expect("JSON");
        for (lock, locked) in [(false, false), (true, false), (true, true)] {
            let privacy = ScreenPrivacy {
                hide_content: !lock,
                lock,
                locked,
            };
            assert_eq!(
                json(serde_json::to_value(privacy)),
                json(serde_json::to_value(native_privacy(privacy)))
            );
        }
        for theme in [ThemeChoice::System, ThemeChoice::Light, ThemeChoice::Dark] {
            let appearance = Appearance { theme, dark: true };
            assert_eq!(
                json(serde_json::to_value(appearance)),
                json(serde_json::to_value(native_appearance(appearance)))
            );
        }
        for biometry in ["none", "faceId", "touchId", "opticId"] {
            let text = format!(r#"{{"available":true,"biometry":"{biometry}"}}"#);
            let native: tauri_plugin_phone::LockCapability =
                serde_json::from_str(&text).expect("capability");
            let ours = capability(Ok(native)).expect("an answer");
            assert_eq!(
                json(serde_json::to_value(ours)),
                json(serde_json::from_str(&text))
            );
        }
        for phase in ["active", "inactive", "background"] {
            let text = format!(r#"{{"phase":"{phase}","atMs":1764675600123.5,"cover":3}}"#);
            let native: tauri_plugin_phone::SceneChange =
                serde_json::from_str(&text).expect("a change");
            assert_eq!(
                json(serde_json::to_value(scene_change(native))),
                json(serde_json::from_str(&text))
            );
        }
        for answer in ["granted", "notDetermined", "denied", "restricted"] {
            let text = format!(r#""{answer}""#);
            let native: tauri_plugin_phone::CameraAccess =
                serde_json::from_str(&text).expect("access");
            assert_eq!(
                json(serde_json::to_value(access(native))),
                json(serde_json::from_str(&text))
            );
        }
    }

    #[test]
    fn the_apps_theme_goes_to_the_window_and_the_phone_as_chosen() {
        assert_eq!(window_theme(ThemeChoice::System), None);
        assert_eq!(window_theme(ThemeChoice::Light), Some(tauri::Theme::Light));
        assert_eq!(window_theme(ThemeChoice::Dark), Some(tauri::Theme::Dark));
        // What the native sides read: `theme` on iOS, `dark` on Android.
        let appearance = native_appearance(Appearance {
            theme: ThemeChoice::Dark,
            dark: true,
        });
        assert_eq!(
            serde_json::to_value(appearance).expect("JSON"),
            serde_json::json!({ "theme": "dark", "dark": true })
        );
    }

    #[test]
    fn the_window_takes_the_apps_theme() {
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("app");
        // No window: nothing was told.
        assert!(!set_window_theme(app.handle(), ThemeChoice::Dark));
        tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("window");
        assert!(set_window_theme(app.handle(), ThemeChoice::Dark));
        assert!(set_window_theme(app.handle(), ThemeChoice::System));
    }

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
