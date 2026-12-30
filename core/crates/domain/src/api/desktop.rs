// SPDX-License-Identifier: AGPL-3.0-only
//! The computer's integration: see docs/desktop.md. A phone's core has no shell (`ports::DesktopShell`): there every
//! command answers `unsupported`, or nothing.

use crate::Core;
use crate::{
    notify::desktop_follow,
    ports::desktop::DesktopShell,
    session::desktop::{
        apply_preferences, download, draw_menu_bar, draw_tray, launch_at_login as login, lock,
        shown_preferences,
    },
};
pub use crate::{
    notify::{
        NotificationRoute,
        desktop::{ShownNotification, VisibleChat},
    },
    ports::desktop::DesktopSystem,
    session::desktop::{
        DesktopError, DesktopErrorCode, SaveOutcome,
        launch_at_login::LaunchAtLoginState,
        menu::{DesktopLabels, MenuState},
        preferences::DesktopPreferences,
    },
};

crate::api! { $ desktop as desktop_api;
    /// Which computer this is; none on a phone.
    fn desktop_system(core) -> Option<DesktopSystem>;
    /// The chat the user has open, or none. A notification of it is not shown while the window has the focus.
    fn set_desktop_notification_focus(core, visible: Option<VisibleChat>);
    /// Shows a notification that `desktopNotificationDue` brought, in the page's words.
    async fn show_desktop_notification(core, notification: ShownNotification) -> Result<(), DesktopError>;
    /// Where the last click on a notification goes, once.
    fn take_opened_notification(core) -> Option<NotificationRoute>;
    /// The words of the menus and the tray, in the user's language.
    fn set_desktop_labels(core, labels: DesktopLabels);
    /// What the page has on screen, which decides what the menu bar offers.
    fn set_menu_state(core, state: MenuState);
    /// The computer's choices.
    fn desktop_preferences(core) -> Result<DesktopPreferences, DesktopError>;
    /// Close to tray: closing the window hides it while the tray is there.
    fn set_close_to_tray(core, enabled: bool) -> Result<DesktopPreferences, DesktopError>;
    /// Start minimized to tray: from the next launch.
    fn set_start_in_tray(core, enabled: bool) -> Result<DesktopPreferences, DesktopError>;
    /// Whether every download asks where it goes. Off at first.
    fn set_always_ask_where_to_save(core, enabled: bool) -> Result<DesktopPreferences, DesktopError>;
    /// Asks for the folder downloads go to. Cancelled, nothing changes.
    async fn choose_save_folder(core, title: String) -> Result<DesktopPreferences, DesktopError>;
    /// Saves an attachment from its `attachment:` address. `folderTitle` is the panel's title when a folder has to be chosen.
    async fn save_attachment(core, url: String, file_name: String, media_type: String, folder_title: String) -> Result<SaveOutcome, DesktopError>;
    /// Whether the app starts when the user logs in.
    fn launch_at_login(core) -> Result<LaunchAtLoginState, DesktopError>;
    fn set_launch_at_login(core, enabled: bool) -> Result<LaunchAtLoginState, DesktopError>;
}

const UNSUPPORTED: DesktopError = DesktopError::new(DesktopErrorCode::Unsupported);

fn shell(core: &Core) -> Result<&dyn DesktopShell, DesktopError> {
    core.desktop_shell().ok_or(UNSUPPORTED)
}

pub fn desktop_system(core: &Core) -> Option<DesktopSystem> {
    core.desktop_shell().map(DesktopShell::system)
}

pub fn set_desktop_notification_focus(core: &Core, visible: Option<VisibleChat>) {
    lock(&core.desktop().deliveries).set_visible(visible);
}

pub async fn show_desktop_notification(
    core: &Core,
    notification: ShownNotification,
) -> Result<(), DesktopError> {
    desktop_follow::show(core, shell(core)?, &notification)
}

pub fn take_opened_notification(core: &Core) -> Option<NotificationRoute> {
    core.desktop().take_opened()
}

pub fn set_desktop_labels(core: &Core, labels: DesktopLabels) {
    *lock(&core.desktop().labels) = labels;
    if let Some(shell) = core.desktop_shell() {
        draw_tray(core, shell);
        draw_menu_bar(core, shell);
    }
}

pub fn set_menu_state(core: &Core, state: MenuState) {
    let changed = {
        let mut current = lock(&core.desktop().menu_state);
        let changed = *current != state;
        *current = state;
        changed
    };
    if changed && let Some(shell) = core.desktop_shell() {
        draw_menu_bar(core, shell);
    }
}

pub fn desktop_preferences(core: &Core) -> Result<DesktopPreferences, DesktopError> {
    Ok(shown_preferences(core, shell(core)?))
}

pub fn set_close_to_tray(core: &Core, enabled: bool) -> Result<DesktopPreferences, DesktopError> {
    apply_preferences(core, shell(core)?, |stored| stored.close_to_tray = enabled)
}

pub fn set_start_in_tray(core: &Core, enabled: bool) -> Result<DesktopPreferences, DesktopError> {
    apply_preferences(core, shell(core)?, |stored| stored.start_in_tray = enabled)
}

pub fn set_always_ask_where_to_save(
    core: &Core,
    enabled: bool,
) -> Result<DesktopPreferences, DesktopError> {
    apply_preferences(core, shell(core)?, |stored| {
        stored.always_ask_where_to_save = enabled;
    })
}

pub async fn choose_save_folder(
    core: &Core,
    title: String,
) -> Result<DesktopPreferences, DesktopError> {
    let shell = shell(core)?;
    let current = lock(&core.desktop().preferences).clone();
    let open_in = current.save_folder.clone().or_else(|| shell.downloads());
    match shell.choose_folder(title, open_in).await {
        Some(folder) => apply_preferences(core, shell, |stored| stored.save_folder = Some(folder)),
        None => Ok(current.shown(shell.downloads().as_deref())),
    }
}

pub async fn save_attachment(
    core: &Core,
    url: String,
    file_name: String,
    media_type: String,
    folder_title: String,
) -> Result<SaveOutcome, DesktopError> {
    download::save_attachment(core, shell(core)?, url, file_name, media_type, folder_title).await
}

pub fn launch_at_login(core: &Core) -> Result<LaunchAtLoginState, DesktopError> {
    Ok(login::state(shell(core)?.login_items()))
}

pub fn set_launch_at_login(core: &Core, enabled: bool) -> Result<LaunchAtLoginState, DesktopError> {
    Ok(login::set_enabled(shell(core)?.login_items(), enabled))
}

#[cfg(test)]
mod tests {
    use std::{
        path::{Path, PathBuf},
        sync::{Arc, Mutex},
    };

    use serde_json::json;
    use tempfile::TempDir;

    use super::*;
    use crate::{
        api::app::AppInfo,
        notify::{
            ChatNotifyMode, NotificationPreviewMode,
            desktop::{ChatVerdict, Reads},
            fixtures::update,
            preferences::PreferencesStore,
        },
        ports::{CoreEvent, desktop::testing::Scripted},
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
        session::desktop::{self, menu::MenuCommand},
    };

    /// A computer in a test: a core that asks nothing of its runtime, the system it was given, and what it told.
    struct Computer {
        core: Core,
        shell: Arc<Scripted>,
        told: Arc<Mutex<Vec<&'static str>>>,
    }

    fn builder(app_data: Option<&Path>) -> (crate::CoreBuilder, Arc<Mutex<Vec<&'static str>>>) {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        let told: Arc<Mutex<Vec<&'static str>>> = Arc::default();
        let heard = told.clone();
        let sink = move |event: CoreEvent| {
            let name = match event {
                CoreEvent::DesktopNotificationDue(_) => "due",
                CoreEvent::DesktopNotificationOpened(_) => "opened",
                CoreEvent::MenuCommandChosen(chosen) => match chosen.command {
                    MenuCommand::Settings => "settings",
                    MenuCommand::NewChat => "new chat",
                    MenuCommand::ToggleSidebar => "sidebar",
                    MenuCommand::ToggleInfo => "info",
                },
                _ => return,
            };
            heard.lock().expect("told").push(name);
        };
        let runtime = RuntimeOwner::new(MarmotHost::new(app_data.map(Path::to_owned), config));
        (Core::builder(runtime, about, Arc::new(sink)), told)
    }

    /// A computer that keeps its choices in `app_data`, opened as the app opens it.
    fn computer(app_data: Option<&Path>, shell: Scripted) -> Computer {
        let shell = Arc::new(shell);
        let (builder, told) = builder(app_data);
        let core = builder.desktop_shell(shell.clone()).build();
        desktop::open(&core);
        Computer { core, shell, told }
    }

    fn folder() -> TempDir {
        tempfile::tempdir().expect("folder")
    }

    fn code<T>(result: Result<T, DesktopError>) -> Option<DesktopErrorCode> {
        result.err().map(|error| error.code)
    }

    #[tokio::test]
    async fn a_phone_has_no_desktop_and_says_so() {
        let app_data = folder();
        let (builder, _) = builder(Some(app_data.path()));
        let phone = builder.build();
        desktop::open(&phone);
        let unsupported = Some(DesktopErrorCode::Unsupported);
        assert_eq!(desktop_system(&phone), None);
        assert_eq!(code(desktop_preferences(&phone)), unsupported);
        assert_eq!(code(set_close_to_tray(&phone, true)), unsupported);
        assert_eq!(code(set_start_in_tray(&phone, true)), unsupported);
        assert_eq!(
            code(set_always_ask_where_to_save(&phone, true)),
            unsupported
        );
        assert_eq!(
            code(choose_save_folder(&phone, "Folder".into()).await),
            unsupported
        );
        let saved = save_attachment(
            &phone,
            "attachment://localhost/1/aa".into(),
            "a.jpg".into(),
            "image/jpeg".into(),
            "Folder".into(),
        )
        .await;
        assert_eq!(code(saved), unsupported);
        assert_eq!(code(launch_at_login(&phone)), unsupported);
        assert_eq!(code(set_launch_at_login(&phone, true)), unsupported);
        let shown = ShownNotification {
            identifier: "n".into(),
            title: "Alice".into(),
            body: "hello".into(),
        };
        assert_eq!(
            code(show_desktop_notification(&phone, shown).await),
            unsupported
        );
        // What only keeps state answers nothing, as before.
        set_desktop_notification_focus(&phone, None);
        set_desktop_labels(&phone, DesktopLabels::default());
        set_menu_state(&phone, MenuState::default());
        assert_eq!(take_opened_notification(&phone), None);
        // Nothing was written for a phone.
        assert_eq!(std::fs::read_dir(app_data.path()).expect("list").count(), 0);
    }

    #[test]
    fn the_choices_are_kept_and_the_tray_is_there_while_one_of_them_wants_it() {
        let app_data = folder();
        let first = computer(Some(app_data.path()), Scripted::default());
        assert_eq!(desktop_system(&first.core), Some(DesktopSystem::Linux));
        // Opened with every choice off: no tray, and the menu bar in English.
        assert_eq!(
            first.shell.take_asked(),
            [
                "no tray",
                "menu File MenuState { messenger: false, new_chat_open: false, chat_open: false, info_open: false }"
            ]
        );
        let shown = set_close_to_tray(&first.core, true).expect("kept");
        assert!(shown.close_to_tray && !shown.start_in_tray);
        assert_eq!(
            first.shell.take_asked(),
            ["tray Show / Quit / peoples.chat"]
        );
        assert!(first.core.desktop().hides_on_close(true));
        assert_eq!(desktop_preferences(&first.core), Ok(shown));
        let shown = set_always_ask_where_to_save(&first.core, true).expect("kept");
        assert!(shown.always_ask_where_to_save);

        // The app starts again: the choices are read, and the tray is drawn before anything asks.
        let again = computer(Some(app_data.path()), Scripted::default());
        assert_eq!(desktop_preferences(&again.core), Ok(shown));
        assert_eq!(
            again.shell.take_asked()[0],
            "tray Show / Quit / peoples.chat"
        );
        set_start_in_tray(&again.core, true).expect("kept");
        assert!(again.core.desktop().starts_hidden(true));
        // The tray goes with the last choice that wants it.
        set_close_to_tray(&again.core, false).expect("kept");
        assert_eq!(
            again.shell.take_asked(),
            ["tray Show / Quit / peoples.chat"; 2]
        );
        set_start_in_tray(&again.core, false).expect("kept");
        assert_eq!(again.shell.take_asked(), ["no tray"]);
    }

    #[test]
    fn choices_that_cannot_be_written_change_nothing() {
        // No folder for the app's data at all.
        let nowhere = computer(None, Scripted::default());
        nowhere.shell.take_asked();
        assert_eq!(
            code(set_close_to_tray(&nowhere.core, true)),
            Some(DesktopErrorCode::PreferencesUnwritable)
        );
        assert!(!nowhere.core.desktop().hides_on_close(true));
        assert!(nowhere.shell.take_asked().is_empty(), "no tray is drawn");
        let shown = desktop_preferences(&nowhere.core).expect("shown");
        assert!(!shown.close_to_tray);
    }

    #[tokio::test]
    async fn the_folder_for_downloads_is_what_the_panel_answers_and_a_closed_panel_changes_nothing()
    {
        let (app_data, downloads, chosen) = (folder(), folder(), folder());
        let closed = computer(
            Some(app_data.path()),
            Scripted {
                downloads: Some(downloads.path().to_owned()),
                ..Scripted::default()
            },
        );
        closed.shell.take_asked();
        let shown = choose_save_folder(&closed.core, "Where downloads go".into())
            .await
            .expect("shown");
        assert_eq!(
            (shown.save_folder.as_deref(), shown.save_folder_chosen),
            (downloads.path().to_str(), false)
        );
        // The panel opens where downloads go now.
        assert_eq!(
            closed.shell.take_asked(),
            [format!(
                "folder panel Where downloads go in {}",
                downloads.path().display()
            )]
        );

        let answered = computer(
            Some(app_data.path()),
            Scripted {
                downloads: Some(downloads.path().to_owned()),
                folder: Some(chosen.path().to_owned()),
                ..Scripted::default()
            },
        );
        let shown = choose_save_folder(&answered.core, "Where downloads go".into())
            .await
            .expect("kept");
        assert_eq!(
            (shown.save_folder.as_deref(), shown.save_folder_chosen),
            (chosen.path().to_str(), true)
        );
        // The next time the panel opens in the folder that was chosen.
        answered.shell.take_asked();
        choose_save_folder(&answered.core, "Again".into())
            .await
            .expect("kept");
        assert_eq!(
            answered.shell.take_asked()[0],
            format!("folder panel Again in {}", chosen.path().display())
        );
    }

    #[test]
    fn the_page_s_words_are_drawn_and_a_menu_that_did_not_change_is_not_drawn_again() {
        let app_data = folder();
        let computer = computer(Some(app_data.path()), Scripted::default());
        set_close_to_tray(&computer.core, true).expect("kept");
        computer.shell.take_asked();
        let labels = DesktopLabels {
            show: "Vis".into(),
            quit: "Afslut".into(),
            file: "Arkiv".into(),
            ..DesktopLabels::default()
        };
        set_desktop_labels(&computer.core, labels);
        let asked = computer.shell.take_asked();
        assert_eq!(asked[0], "tray Vis / Afslut / peoples.chat");
        assert!(asked[1].starts_with("menu Arkiv "), "{asked:?}");

        set_menu_state(&computer.core, MenuState::default());
        assert!(computer.shell.take_asked().is_empty());
        let chats = MenuState {
            messenger: true,
            ..MenuState::default()
        };
        set_menu_state(&computer.core, chats);
        set_menu_state(&computer.core, chats);
        let asked = computer.shell.take_asked();
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert!(asked[0].contains("messenger: true"), "{asked:?}");
    }

    /// A message of the chat `group` is admitted and its batch window is over: the page has it to word.
    fn due(core: &Core, group: &str, message: &str) -> String {
        let folder = folder();
        let store = PreferencesStore::in_folder(folder.path());
        store
            .set_preview_mode(NotificationPreviewMode::SenderAndMessage)
            .expect("write");
        let reads = Reads {
            local_notifications_enabled: Some(true),
            verdict: ChatVerdict::Ring,
            notify_mode: Some(ChatNotifyMode::All),
            names: Default::default(),
        };
        let mut deliveries = lock(&core.desktop().deliveries);
        let scheduled = deliveries
            .admit(
                &update(group, message, 10),
                &reads,
                &store.snapshot(),
                false,
                1_000,
            )
            .expect("admitted");
        assert!(deliveries.due(&scheduled.presentation, scheduled.generation));
        scheduled.presentation.identifier
    }

    #[tokio::test]
    async fn a_click_on_a_notification_waits_for_the_page_and_is_taken_once() {
        let computer = computer(None, Scripted::default());
        computer.shell.take_asked();
        let words = |identifier: String| ShownNotification {
            identifier,
            title: "Alice".into(),
            body: "hello".into(),
        };
        let first = due(&computer.core, "a1", "m1");
        let second = due(&computer.core, "b2", "m2");
        for identifier in [&first, &second] {
            show_desktop_notification(&computer.core, words(identifier.clone()))
                .await
                .expect("shown");
        }
        assert_eq!(
            computer.shell.take_asked(),
            [
                format!("notification {first}: Alice / hello"),
                format!("notification {second}: Alice / hello")
            ]
        );
        assert_eq!(take_opened_notification(&computer.core), None);
        assert!(computer.told.lock().expect("told").is_empty());

        // Both are clicked before the page asks: the newer click is the one that counts.
        assert!(computer.shell.click() && computer.shell.click());
        assert_eq!(*computer.told.lock().expect("told"), ["opened", "opened"]);
        let route = take_opened_notification(&computer.core).expect("a click");
        assert_eq!(
            (route.group_id_hex.as_str(), route.message_id_hex.as_deref()),
            ("b2", Some("m2"))
        );
        assert_eq!(take_opened_notification(&computer.core), None);

        // A notification the app knows no chat for is shown, and a click on it goes nowhere.
        show_desktop_notification(&computer.core, words("unknown".into()))
            .await
            .expect("shown");
        assert!(computer.shell.click());
        assert_eq!(take_opened_notification(&computer.core), None);
        assert_eq!(computer.told.lock().expect("told").len(), 2);
    }

    #[tokio::test]
    async fn a_notification_the_system_does_not_show_fails_and_leaves_no_click() {
        let computer = computer(
            None,
            Scripted {
                shows: Err(crate::ports::desktop::NotShown),
                ..Scripted::default()
            },
        );
        let identifier = due(&computer.core, "a1", "m1");
        let shown = ShownNotification {
            identifier,
            title: "Alice".into(),
            body: "hello".into(),
        };
        assert_eq!(
            code(show_desktop_notification(&computer.core, shown).await),
            Some(DesktopErrorCode::NotificationFailed)
        );
        assert!(!computer.shell.click());
    }

    #[test]
    fn the_chat_on_screen_is_quiet_only_while_the_window_has_the_focus() {
        let computer = computer(None, Scripted::default());
        let visible = VisibleChat {
            account_ref: "me".into(),
            group_id_hex: "a1".into(),
        };
        set_desktop_notification_focus(&computer.core, Some(visible));
        let admitted = |message: &str| {
            let folder = folder();
            let store = PreferencesStore::in_folder(folder.path());
            store
                .set_preview_mode(NotificationPreviewMode::SenderAndMessage)
                .expect("write");
            let reads = Reads {
                local_notifications_enabled: Some(true),
                verdict: ChatVerdict::Ring,
                notify_mode: Some(ChatNotifyMode::All),
                names: Default::default(),
            };
            let desktop = computer.core.desktop();
            let active = desktop.app_active.load(std::sync::atomic::Ordering::SeqCst);
            lock(&desktop.deliveries)
                .admit(
                    &update("a1", message, 10),
                    &reads,
                    &store.snapshot(),
                    active,
                    1_000,
                )
                .is_some()
        };
        computer.core.focus_changed(true);
        assert!(!admitted("m1"), "the user is looking at it");
        computer.core.focus_changed(false);
        assert!(admitted("m2"), "the window is behind another");
    }

    #[test]
    fn the_app_starts_at_login_when_the_system_s_login_items_say_so() {
        let computer = computer(None, Scripted::default());
        computer.shell.take_asked();
        let off = LaunchAtLoginState {
            enabled: false,
            failed: false,
        };
        assert_eq!(launch_at_login(&computer.core), Ok(off));
        // Already off: the system is asked nothing.
        assert_eq!(set_launch_at_login(&computer.core, false), Ok(off));
        assert!(computer.shell.take_asked().is_empty());
        let on = LaunchAtLoginState {
            enabled: true,
            failed: false,
        };
        assert_eq!(set_launch_at_login(&computer.core, true), Ok(on));
        assert_eq!(launch_at_login(&computer.core), Ok(on));
        assert_eq!(computer.shell.take_asked(), ["login item true"]);

        let broken = self::computer(
            None,
            Scripted {
                login_items_work: false,
                ..Scripted::default()
            },
        );
        let failed = set_launch_at_login(&broken.core, true).expect("answered");
        assert_eq!(
            serde_json::to_value(failed).expect("JSON"),
            json!({ "enabled": false, "failed": true })
        );
    }

    #[test]
    fn an_item_of_the_menu_bar_tells_the_page_its_command_and_the_tray_s_items_tell_nothing() {
        let computer = computer(None, Scripted::default());
        for command in MenuCommand::ALL {
            computer.core.menu_item_chosen(command.id());
        }
        computer.core.menu_item_chosen(desktop::menu::TRAY_SHOW);
        computer.core.menu_item_chosen(desktop::menu::TRAY_QUIT);
        computer.core.menu_item_chosen("something else");
        assert_eq!(
            *computer.told.lock().expect("told"),
            ["settings", "new chat", "sidebar", "info"]
        );
    }

    #[tokio::test]
    async fn only_an_attachment_of_the_app_is_saved_and_a_closed_panel_saves_nothing() {
        let (app_data, downloads) = (folder(), folder());
        let computer = computer(
            Some(app_data.path()),
            Scripted {
                downloads: Some(downloads.path().to_owned()),
                ..Scripted::default()
            },
        );
        computer.shell.take_asked();
        let save = |url: &str| {
            save_attachment(
                &computer.core,
                url.to_owned(),
                "../holiday.jpg".to_owned(),
                "image/jpeg".to_owned(),
                "Folder".to_owned(),
            )
        };
        // Refused before any panel and before anything is read.
        for url in ["https://example.com/a.jpg", "file:///etc/passwd"] {
            assert_eq!(
                code(save(url).await),
                Some(DesktopErrorCode::AttachmentUnreadable)
            );
        }
        assert!(computer.shell.take_asked().is_empty());

        // Asked where every download goes, the panel offers a safe name in the download folder; closed, nothing is
        // read or written.
        set_always_ask_where_to_save(&computer.core, true).expect("kept");
        computer.shell.take_asked();
        let outcome = save("attachment://localhost/1/aa").await.expect("answered");
        assert!(outcome == SaveOutcome::Cancelled);
        assert_eq!(
            computer.shell.take_asked(),
            [format!(
                "save panel holiday.jpg in {}",
                downloads.path().display()
            )]
        );
        assert_eq!(
            std::fs::read_dir(downloads.path()).expect("list").count(),
            0
        );

        // An attachment that is not there fails, and leaves no file where the panel said.
        let answering = self::computer(
            Some(app_data.path()),
            Scripted {
                downloads: Some(downloads.path().to_owned()),
                file: Some(PathBuf::from("picture.jpg")),
                ..Scripted::default()
            },
        );
        let failed = save_attachment(
            &answering.core,
            "attachment://localhost/1/aa".to_owned(),
            "holiday.jpg".to_owned(),
            "image/jpeg".to_owned(),
            "Folder".to_owned(),
        )
        .await;
        assert_eq!(code(failed), Some(DesktopErrorCode::AttachmentUnreadable));
        assert_eq!(
            std::fs::read_dir(downloads.path()).expect("list").count(),
            0
        );
    }

    #[tokio::test]
    async fn without_a_folder_for_downloads_a_save_asks_for_one_and_keeps_the_answer() {
        let (app_data, chosen) = (folder(), folder());
        // No download folder on this system, and none chosen: the folder panel asks. Closed, nothing changes.
        let closed = computer(Some(app_data.path()), Scripted::default());
        closed.shell.take_asked();
        async fn save(core: &Core) -> Result<SaveOutcome, DesktopError> {
            save_attachment(
                core,
                "attachment://localhost/1/aa".to_owned(),
                "holiday.jpg".to_owned(),
                "image/jpeg".to_owned(),
                "Where downloads go".to_owned(),
            )
            .await
        }
        assert!(save(&closed.core).await.expect("answered") == SaveOutcome::Cancelled);
        assert_eq!(
            closed.shell.take_asked(),
            ["folder panel Where downloads go in -"]
        );
        assert_eq!(
            desktop_preferences(&closed.core)
                .expect("shown")
                .save_folder,
            None
        );

        // Answered, the folder is where the next downloads go, also when this attachment cannot be read.
        let answered = computer(
            Some(app_data.path()),
            Scripted {
                folder: Some(chosen.path().to_owned()),
                ..Scripted::default()
            },
        );
        assert_eq!(
            code(save(&answered.core).await),
            Some(DesktopErrorCode::AttachmentUnreadable)
        );
        let shown = desktop_preferences(&answered.core).expect("shown");
        assert_eq!(
            (shown.save_folder.as_deref(), shown.save_folder_chosen),
            (chosen.path().to_str(), true)
        );
        assert_eq!(std::fs::read_dir(chosen.path()).expect("list").count(), 0);
    }
}
