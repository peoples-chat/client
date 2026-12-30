// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! The shell of a world's computer: `pc-domain`'s scripted one, which keeps what it is asked, with panels whose user
//! agrees at once, since nobody is there to choose. The save panel saves under the name it offers, in the folder it
//! opens in; the folder panel gives the folder the fake's gives, `Documents/Chats`.

use std::path::{Path, PathBuf};

use async_trait::async_trait;
use pc_domain::{
    notify::desktop::ShownNotification,
    ports::desktop::{DesktopShell, DesktopSystem, NotShown, OnClicked, Tray, testing::Scripted},
    session::desktop::{
        launch_at_login::LaunchAtLoginService,
        menu::{DesktopLabels, MenuState},
    },
};

/// The folder its user chooses in the folder panel, in the world's person's own.
const CHOSEN_FOLDER: &str = "Documents/Chats";

pub(super) struct Shell {
    scripted: Scripted,
    chosen_folder: PathBuf,
}

impl Shell {
    /// Of that system, with `downloads` and `documents` as its user's folders, both in `folder`.
    pub(super) fn of(
        system: DesktopSystem,
        folder: &Path,
        [downloads, documents]: [&str; 2],
    ) -> Self {
        Self {
            scripted: Scripted {
                system,
                downloads: Some(folder.join(downloads)),
                documents: Some(folder.join(documents)),
                ..Scripted::default()
            },
            chosen_folder: folder.join(CHOSEN_FOLDER),
        }
    }
}

#[async_trait]
impl DesktopShell for Shell {
    fn system(&self) -> DesktopSystem {
        self.scripted.system()
    }

    fn app_name(&self) -> String {
        self.scripted.app_name()
    }

    fn downloads(&self) -> Option<PathBuf> {
        self.scripted.downloads()
    }

    fn documents(&self) -> Option<PathBuf> {
        self.scripted.documents()
    }

    fn show_notification(
        &self,
        shown: &ShownNotification,
        clicked: OnClicked,
    ) -> Result<(), NotShown> {
        self.scripted.show_notification(shown, clicked)
    }

    fn tray(&self, tray: Option<Tray>) {
        self.scripted.tray(tray);
    }

    fn tray_tooltip(&self, tooltip: String) {
        self.scripted.tray_tooltip(tooltip);
    }

    fn menu_bar(&self, labels: &DesktopLabels, state: MenuState) {
        self.scripted.menu_bar(labels, state);
    }

    fn badge(&self, label: Option<String>) {
        self.scripted.badge(label);
    }

    async fn choose_folder(&self, title: String, open_in: Option<PathBuf>) -> Option<PathBuf> {
        // The scripted one's panel is closed; it is asked so that it keeps the question.
        let _ = self.scripted.choose_folder(title, open_in).await;
        // A folder that is chosen in a panel is there.
        std::fs::create_dir_all(&self.chosen_folder).ok()?;
        Some(self.chosen_folder.clone())
    }

    async fn choose_file(&self, name: String, open_in: Option<PathBuf>) -> Option<PathBuf> {
        let _ = self
            .scripted
            .choose_file(name.clone(), open_in.clone())
            .await;
        // A panel that opens nowhere has no folder its user agrees to.
        Some(open_in?.join(name))
    }

    fn login_items(&self) -> &dyn LaunchAtLoginService {
        self.scripted.login_items()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn its_panels_answer_as_a_user_who_agrees_at_once() {
        crate::host::testing::runtime().block_on(async {
            let folder = tempfile::tempdir().expect("a folder");
            let shell = Shell::of(
                DesktopSystem::Linux,
                folder.path(),
                ["Downloads", "Documents"],
            );
            assert_eq!(shell.system(), DesktopSystem::Linux);
            assert_eq!(shell.downloads(), Some(folder.path().join("Downloads")));
            let documents = shell.documents().expect("documents");
            assert_eq!(documents, folder.path().join("Documents"));

            let saved = shell.choose_file("key.txt".to_owned(), Some(documents.clone()));
            assert_eq!(saved.await, Some(documents.join("key.txt")));
            assert_eq!(shell.choose_file("key.txt".to_owned(), None).await, None);

            let chosen = shell.choose_folder("Save to".to_owned(), None).await;
            let chosen = chosen.expect("a folder");
            assert_eq!(chosen, documents.join("Chats"));
            assert!(chosen.is_dir());
            // It keeps what it was asked, as the scripted one does.
            let asked = shell.scripted.asked();
            assert_eq!(asked.len(), 3, "{asked:?}");
            assert!(asked[0].starts_with("save panel key.txt in "), "{asked:?}");
            assert!(
                asked[2].starts_with("folder panel Save to in "),
                "{asked:?}"
            );
        });
    }
}
