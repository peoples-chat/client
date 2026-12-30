// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: Stickers.swift (StickerLibrary,
// StickerLoadPolicy) and EmojiSets.swift (EmojiSetLibrary); whether pictures come by themselves: whitenoise-ios/
// whitenoise-ios/Core/MediaAutoDownloadPolicy.swift (MediaAutoDownloadStore.shouldAutoDownload)
//! One account's sticker packs and emoji sets, as the pickers, the browsers and the timeline share them: what is
//! installed, the installs under way and how far each is, and whose stickers load without a tap. The page follows it
//! (`openLibrary`); the commands of api/stickers.rs and api/emoji.rs change it. It lives as long as the account's scope.

use std::{
    future::Future,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
};

use nostr::prelude::FromBech32 as _;
use serde::Serialize;
use specta::Type;
use tokio::sync::{Mutex, watch};

use super::{EmojiSet, EmojiSetInstallProgress, InstalledCustomEmoji};
use crate::{
    media::read::{MediaAutoDownloadType, policy::AttachmentPolicy},
    scope::AccountScope,
    stickers::StickerPack,
    subscriptions::{Received, SubscriptionSource},
};

/// The account's library. Each update is the whole of it.
#[derive(Clone, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    /// The installed packs; null until they were read.
    pub packs: Option<Vec<StickerPack>>,
    /// The relays are being read for packs.
    pub syncing_packs: bool,
    /// The installed sets, in the order they were installed; null until they were read.
    pub sets: Option<Vec<EmojiSet>>,
    /// Every installed emoji, for a picker.
    pub installed_emoji: Vec<InstalledCustomEmoji>,
    /// The installs of sets under way, in the order they started.
    pub installs: Vec<SetInstall>,
    /// The installed packs whose stickers load without a tap: every one while pictures are downloaded by themselves,
    /// else none. Loading asks the pack author's server. A sticker the account sent was loaded to send it.
    pub automatic_packs: Vec<String>,
}

/// An install of a set under way. `progress.totalEmoji` is 0 until it has read the set.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetInstall {
    pub coordinate: String,
    pub progress: EmojiSetInstallProgress,
}

/// The account's library, once something asked for it.
#[derive(Default)]
pub struct LibrarySlot(OnceLock<Arc<LibraryService>>);

impl LibrarySlot {
    /// None when nothing asked for it yet: then nobody follows it either.
    pub fn get(&self) -> Option<Arc<LibraryService>> {
        self.0.get().cloned()
    }
}

pub struct LibraryService {
    state: watch::Sender<Library>,
    /// Whether pictures are downloaded by themselves now.
    images: AtomicBool,
    /// Whether the relays were read this session: for packs, and for the newest sets. Held while they are read, so that
    /// whoever comes meanwhile waits for it.
    packs_synced: Mutex<bool>,
    sets_synced: Mutex<bool>,
}

/// The account's library: made the first time, and then follows what may be downloaded until the scope ends.
pub fn service(scope: &AccountScope, attachments: &AttachmentPolicy) -> Arc<LibraryService> {
    let slot = &scope.library().0;
    Arc::clone(slot.get_or_init(|| {
        let auto_download = attachments.auto_download.clone();
        let account = scope.account().account_id_hex.clone();
        let images = move || auto_download.allows_now(&account, MediaAutoDownloadType::Image);
        let library = Arc::new(LibraryService {
            state: watch::Sender::new(Library::default()),
            images: AtomicBool::new(images()),
            packs_synced: Mutex::new(false),
            sets_synced: Mutex::new(false),
        });
        let weak = Arc::downgrade(&library);
        let mut applied = attachments.applied();
        scope.own(tokio::spawn(async move {
            while applied.changed().await.is_ok() {
                let Some(library) = weak.upgrade() else { break };
                library.images.store(images(), Ordering::SeqCst);
                library.publish(|_| ());
            }
        }));
        library
    }))
}

impl LibraryService {
    pub fn changes(&self) -> watch::Receiver<Library> {
        self.state.subscribe()
    }

    fn publish(&self, change: impl FnOnce(&mut Library)) {
        let images = self.images.load(Ordering::SeqCst);
        self.state.send_modify(|library| {
            change(library);
            library.automatic_packs = match (&library.packs, images) {
                (Some(packs), true) => packs.iter().map(|pack| pack.coordinate.clone()).collect(),
                _ => Vec::new(),
            };
        });
    }

    pub fn set_packs(&self, packs: Vec<StickerPack>) {
        self.publish(|library| library.packs = Some(packs));
    }

    pub fn set_sets(&self, sets: Vec<EmojiSet>, installed_emoji: Vec<InstalledCustomEmoji>) {
        self.publish(|library| {
            library.sets = Some(sets);
            library.installed_emoji = installed_emoji;
        });
    }

    /// How far an install is: the first time it is said, it is under way.
    pub fn install_progress(&self, coordinate: &str, progress: EmojiSetInstallProgress) {
        self.publish(|library| {
            match library
                .installs
                .iter_mut()
                .find(|install| install.coordinate == coordinate)
            {
                Some(install) => install.progress = progress,
                None => library.installs.push(SetInstall {
                    coordinate: coordinate.to_owned(),
                    progress,
                }),
            }
        });
    }

    pub fn install_ended(&self, coordinate: &str) {
        self.publish(|library| {
            library
                .installs
                .retain(|install| install.coordinate != coordinate)
        });
    }

    /// Reads the relays for packs once a session, or again when `force`d. Whoever comes while they are read waits, and
    /// then reads nothing unless `force`d. None when nothing was read.
    pub async fn sync_packs<T, E>(
        &self,
        force: bool,
        read: impl Future<Output = Result<T, E>>,
    ) -> Result<Option<T>, E> {
        let mut synced = self.packs_synced.lock().await;
        if *synced && !force {
            return Ok(None);
        }
        self.publish(|library| library.syncing_packs = true);
        let read = read.await;
        self.publish(|library| library.syncing_packs = false);
        *synced |= read.is_ok();
        read.map(Some)
    }

    /// The same for the newest sets.
    pub async fn sync_sets<T, E>(
        &self,
        force: bool,
        read: impl Future<Output = Result<T, E>>,
    ) -> Result<Option<T>, E> {
        let mut synced = self.sets_synced.lock().await;
        if *synced && !force {
            return Ok(None);
        }
        let read = read.await;
        *synced |= read.is_ok();
        read.map(Some)
    }
}

/// Follows the library for the page.
pub struct LibraryChanges(pub watch::Receiver<Library>);

impl SubscriptionSource for LibraryChanges {
    type Item = Library;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<Library> {
        match self.0.changed().await {
            Ok(()) => Received::Item(self.0.borrow_and_update().clone()),
            Err(_) => Received::Ended(None),
        }
    }
}

/// Whether a search names an author whose sets are read from the relays: only a whole `npub` or hex key, so that typing
/// one does not read the relays at each key.
pub fn names_author(search: &str) -> bool {
    let text = search.trim().to_lowercase();
    if text.starts_with("npub1") {
        return text.len() <= 100 && nostr::prelude::PublicKey::from_bech32(&text).is_ok();
    }
    text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[cfg(test)]
mod tests {
    use tokio::sync::oneshot;

    use super::*;

    fn library() -> LibraryService {
        LibraryService {
            state: watch::Sender::new(Library::default()),
            images: AtomicBool::new(false),
            packs_synced: Mutex::new(false),
            sets_synced: Mutex::new(false),
        }
    }

    #[tokio::test]
    async fn the_relays_are_read_once_and_whoever_comes_meanwhile_waits() {
        let library = library();
        let changes = library.changes();
        let (answer, answered) = oneshot::channel::<Result<u32, ()>>();
        let first = library.sync_packs(false, async { answered.await.expect("an answer") });
        let second = library.sync_packs(false, async { Ok::<u32, ()>(2) });
        let (outcomes, ()) = tokio::join!(async { tokio::join!(first, second) }, async {
            tokio::task::yield_now().await;
            assert!(changes.borrow().syncing_packs, "said while they are read");
            answer.send(Ok(1)).expect("sent");
        });
        assert_eq!(outcomes, (Ok(Some(1)), Ok(None)));
        assert!(!changes.borrow().syncing_packs);
        assert_eq!(
            library.sync_packs(true, async { Ok::<u32, ()>(3) }).await,
            Ok(Some(3))
        );

        // A failure is read again by the next one who asks.
        assert_eq!(
            library.sync_sets(false, async { Err::<u32, ()>(()) }).await,
            Err(())
        );
        assert_eq!(
            library.sync_sets(false, async { Ok::<u32, ()>(4) }).await,
            Ok(Some(4))
        );
        assert_eq!(
            library.sync_sets(false, async { Ok::<u32, ()>(5) }).await,
            Ok(None)
        );
    }

    #[test]
    fn an_install_is_said_until_it_ends() {
        let library = library();
        let progress = |completed_emoji| EmojiSetInstallProgress {
            completed_emoji,
            total_emoji: 2,
            transferred_bytes: 0,
        };
        library.install_progress("a", progress(0));
        library.install_progress("b", progress(0));
        library.install_progress("a", progress(1));
        let installs = library.changes().borrow().installs.clone();
        let said: Vec<_> = installs
            .iter()
            .map(|install| {
                (
                    install.coordinate.as_str(),
                    install.progress.completed_emoji,
                )
            })
            .collect();
        assert_eq!(said, [("a", 1), ("b", 0)]);
        library.install_ended("a");
        assert_eq!(library.changes().borrow().installs.len(), 1);
    }

    #[test]
    fn only_a_whole_key_names_an_author() {
        let npub = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
        for (search, named) in [
            (npub, true),
            (&format!("  {}  ", npub.to_uppercase()), true),
            ("npub1qqq", false),
            (&"a".repeat(64), true),
            (&"a".repeat(63), false),
            (&"g".repeat(64), false),
            ("blobs", false),
            ("", false),
        ] {
            assert_eq!(names_author(search), named, "{search}");
        }
    }
}
