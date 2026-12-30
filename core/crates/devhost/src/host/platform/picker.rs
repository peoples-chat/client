// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! The picker of a world's device. Nobody is there to choose, so everything closes at once with what the fake back
//! end's give (src/backend/fake/areas/media_write.ts and share.ts), in real files, since the core reads what was
//! chosen; the picture and the film are small, where the fake only says a size.
//!
//! A computer has its open panel and, on a Mac, the Photos picker: a picture and a film for "Photos and videos", a
//! document for "Files", in the folders of the world's user. A computer always has an open panel, so a world on a
//! computer has this one whatever its address says, and its + does not open the browser's file field.
//!
//! A phone has its photo picker, its photo library with the newest 24 (every fifth a film), its share sheet, which
//! takes everything, and the library's answer to a picture to keep.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

use async_trait::async_trait;
use pc_domain::{
    media::share::{PhotoAccess, PickingKind},
    ports::{
        desktop::DesktopSystem,
        picker::{
            OnChosen, OpenPanel, Outbound, OutboundFile, Picked, PickedMedia, PickerError,
            PickerSystem, RecentAsset, RecentMedia,
        },
    },
};

/// A file of the world's user: the folder it is in, its name, what it is, and its bytes.
struct File {
    folder: &'static str,
    name: &'static str,
    media_type: &'static str,
    kind: Option<PickingKind>,
    bytes: &'static [u8],
    /// How long the file is, when it is longer than its bytes: the rest is empty.
    length: Option<u64>,
}

const HARBOUR: File = File {
    folder: "Pictures",
    name: "Harbour.jpg",
    media_type: "image/jpeg",
    kind: Some(PickingKind::Image),
    bytes: include_bytes!("files/harbour.jpg"),
    length: None,
};

const FERRY: File = File {
    folder: "Movies",
    name: "Ferry.mov",
    media_type: "video/quicktime",
    kind: Some(PickingKind::Video),
    bytes: include_bytes!("files/ferry.mov"),
    length: None,
};

/// A film of 120 MB, too large to send (`dialog=long-video`): the same two seconds, and nothing after them.
const LONG_VIDEO: File = File {
    folder: "Movies",
    name: "Long video.mov",
    media_type: "video/quicktime",
    kind: Some(PickingKind::Video),
    bytes: FERRY.bytes,
    length: Some(120_000_000),
};

const PLAN: File = File {
    folder: "Documents",
    name: "Plan.pdf",
    media_type: "application/pdf",
    kind: None,
    bytes: b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n\
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
    length: None,
};

/// What a phone's photo picker gives: the fake's two, by its names.
const PHONE_PHOTO: File = File {
    name: "IMG_0001.jpg",
    ..HARBOUR
};

const PHONE_FILM: File = File {
    name: "IMG_0002.mov",
    ..FERRY
};

/// How many photos and films a phone's library has, newest first. Every fifth is a film, and when its owner lets the
/// app see only some, every fourth is among them.
const LIBRARY: u32 = 24;
const fn is_film(asset: u32) -> bool {
    asset % 5 == 2
}
const fn is_chosen(asset: u32) -> bool {
    asset % 4 == 1
}

/// The small squares of the library's strip, a line each, as `data:image/jpeg;base64,…`: five gradients of 48 by 48,
/// in the colours of the fake's five.
const SCENES: &str = include_str!("files/scenes.txt");

/// A phone's photo library.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Library {
    /// How much of it its owner lets the app see.
    pub(crate) access: PhotoAccess,
    /// Why it does not take a picture or film to keep, if it does not: `Denied` is an owner who refused, `Native` a
    /// library that failed.
    pub(crate) refuses: Option<PickerError>,
}

impl Default for Library {
    /// Its owner lets the app see all of it, and it keeps what it is given.
    fn default() -> Self {
        Self {
            access: PhotoAccess::Full,
            refuses: None,
        }
    }
}

impl Library {
    /// Whether it has that one and its owner lets the app see it.
    fn shows(self, asset: u32) -> bool {
        asset < LIBRARY
            && match self.access {
                PhotoAccess::Full => true,
                PhotoAccess::Limited => is_chosen(asset),
                PhotoAccess::Denied => false,
            }
    }
}

impl File {
    /// Writes it at `path`, unless it is there.
    fn write(&self, path: &Path) -> io::Result<()> {
        if path.exists() {
            return Ok(());
        }
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        fs::write(path, self.bytes)?;
        match self.length {
            Some(length) => fs::File::options().write(true).open(path)?.set_len(length),
            None => Ok(()),
        }
    }

    fn byte_count(&self) -> u64 {
        self.length.unwrap_or(self.bytes.len() as u64)
    }
}

pub(super) struct Picker {
    system: PickerSystem,
    /// The folder of the world's person: the user's folders are in it, and the app's.
    folder: PathBuf,
    /// What "Photos and videos" gives, and what "Files" gives.
    media: Vec<File>,
    documents: Vec<File>,
    /// A phone's photo library. A computer has none.
    library: Option<Library>,
    /// How many copies the Photos picker made: each has a folder of its own.
    copies: AtomicU64,
}

impl Picker {
    /// A computer's. With `long_video` its user has one film, too large to send, and no other file.
    pub(super) fn of(system: DesktopSystem, folder: &Path, long_video: bool) -> Self {
        let (media, documents) = if long_video {
            (vec![LONG_VIDEO], Vec::new())
        } else {
            (vec![HARBOUR, FERRY], vec![PLAN])
        };
        Self {
            system: match system {
                DesktopSystem::Macos => PickerSystem::Mac {
                    photos_picker: true,
                },
                DesktopSystem::Windows | DesktopSystem::Linux => PickerSystem::OtherComputer,
            },
            folder: folder.to_owned(),
            media,
            documents,
            library: None,
            copies: AtomicU64::new(0),
        }
    }

    /// A phone's, with that photo library.
    pub(super) fn of_phone(folder: &Path, library: Library) -> Self {
        Self {
            system: PickerSystem::Phone,
            folder: folder.to_owned(),
            media: vec![PHONE_PHOTO, PHONE_FILM],
            documents: Vec::new(),
            library: Some(library),
            copies: AtomicU64::new(0),
        }
    }

    /// A copy of a picture or film in the app's own folder, as a picker makes it: the core deletes a copy when it has
    /// taken it.
    fn copy(&self, file: &File, name: &str) -> io::Result<Picked> {
        let number = self.copies.fetch_add(1, Ordering::SeqCst);
        let path = self
            .folder
            .join("cache/picked")
            .join(number.to_string())
            .join(name);
        file.write(&path)?;
        Ok(Picked {
            path: path.to_string_lossy().into_owned(),
            file_name: name.to_owned(),
            media_type: file.media_type.to_owned(),
            byte_count: file.byte_count(),
        })
    }

    fn copied(&self, files: &[&File]) -> Result<PickedMedia, PickerError> {
        let copies = files.iter().map(|file| self.copy(file, file.name));
        Ok(PickedMedia {
            files: copies
                .collect::<io::Result<_>>()
                .map_err(|_| PickerError::Native)?,
            failed: 0,
        })
    }
}

#[async_trait]
impl pc_domain::ports::Picker for Picker {
    fn system(&self) -> PickerSystem {
        self.system
    }

    async fn choose_files(&self, _: String, extensions: Vec<&'static str>) -> OpenPanel {
        if self.system == PickerSystem::Phone {
            return OpenPanel::Unsupported;
        }
        // "Files" takes documents too; "Photos and videos" does not.
        let files = if extensions.contains(&"pdf") {
            &self.documents
        } else {
            &self.media
        };
        let mut chosen = Vec::new();
        for file in files {
            let path = self.folder.join(file.folder).join(file.name);
            if file.write(&path).is_err() {
                return OpenPanel::Failed;
            }
            chosen.push(path);
        }
        OpenPanel::Chosen(chosen)
    }

    async fn share(&self, _: Outbound) -> Result<bool, PickerError> {
        // A phone's sheet takes it, and its owner chose where it went.
        self.library.map(|_| true).ok_or(PickerError::Unsupported)
    }

    async fn save_to_photos(&self, _: OutboundFile) -> Result<(), PickerError> {
        let library = self.library.ok_or(PickerError::Unsupported)?;
        library.refuses.map_or(Ok(()), Err)
    }

    async fn pick_media(&self, limit: u32, chosen: OnChosen) -> Result<PickedMedia, PickerError> {
        let files: Vec<&File> = self.media.iter().take(limit as usize).collect();
        match self.system {
            PickerSystem::OtherComputer => return Err(PickerError::Unsupported),
            // The Mac's says what was chosen as it closes; a phone's only answers.
            PickerSystem::Mac { .. } => chosen(files.iter().filter_map(|file| file.kind).collect()),
            PickerSystem::Phone => {}
        }
        self.copied(&files)
    }

    async fn pick_photo(&self) -> Result<PickedMedia, PickerError> {
        if !matches!(self.system, PickerSystem::Mac { .. }) {
            return Err(PickerError::Unsupported);
        }
        let photos: Vec<&File> = self
            .media
            .iter()
            .filter(|file| file.kind == Some(PickingKind::Image))
            .take(1)
            .collect();
        self.copied(&photos)
    }

    async fn recent_media(&self, limit: u32) -> Result<RecentMedia, PickerError> {
        let library = self.library.ok_or(PickerError::Unsupported)?;
        let scenes: Vec<&str> = SCENES.lines().collect();
        let seen = (0..LIBRARY).filter(|asset| library.shows(*asset));
        let items = seen.take(limit as usize);
        let items = items.map(|asset| RecentAsset {
            id: format!("asset-{asset}"),
            video: is_film(asset),
            duration_ms: is_film(asset).then(|| 4_000 + u64::from(asset) * 3_100),
            thumbnail: scenes[asset as usize % scenes.len()].to_owned(),
        });
        Ok(RecentMedia {
            access: library.access,
            items: items.collect(),
        })
    }

    async fn take_recent(&self, id: String) -> Result<PickedMedia, PickerError> {
        let library = self.library.ok_or(PickerError::Unsupported)?;
        let asset = id.strip_prefix("asset-");
        let asset = asset.and_then(|number| number.parse::<u32>().ok());
        let Some(asset) = asset.filter(|asset| library.shows(*asset)) else {
            return Err(PickerError::Native);
        };
        let (file, extension) = if is_film(asset) {
            (&FERRY, "mov")
        } else {
            (&HARBOUR, "jpg")
        };
        let name = format!("IMG_{}.{extension}", 2400 - asset);
        let copy = self.copy(file, &name).map_err(|_| PickerError::Native)?;
        Ok(PickedMedia {
            files: vec![copy],
            failed: 0,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pc_domain::ports::Picker as _;

    fn phone(folder: &Path, access: PhotoAccess, refuses: Option<PickerError>) -> Picker {
        Picker::of_phone(folder, Library { access, refuses })
    }

    fn photo() -> OutboundFile {
        OutboundFile {
            path: "/nowhere/IMG_0001.jpg".to_owned(),
            media_type: "image/jpeg".to_owned(),
            file_name: "IMG_0001.jpg".to_owned(),
        }
    }

    /// The strip never has more than it was asked for, and only what the library's owner lets the app see; and only
    /// that can be taken, whatever id is asked for.
    #[test]
    fn a_phone_s_library_gives_what_its_owner_lets_the_app_see() {
        crate::host::testing::runtime().block_on(async {
            let folder = tempfile::tempdir().expect("a folder");
            let ids = |recent: RecentMedia| -> Vec<String> {
                recent.items.into_iter().map(|item| item.id).collect()
            };
            let all = phone(folder.path(), PhotoAccess::Full, None);
            let everything = all.recent_media(100).await.expect("recent");
            assert_eq!(everything.access, PhotoAccess::Full);
            assert_eq!(everything.items.len(), 24);
            assert_eq!(ids(all.recent_media(3).await.expect("recent")).len(), 3);
            assert!(all.take_recent("asset-23".to_owned()).await.is_ok());
            for none in ["asset-24", "asset--1", "asset", "23", ""] {
                let refused = all.take_recent(none.to_owned()).await;
                assert_eq!(refused.err(), Some(PickerError::Native), "{none}");
            }

            let some = phone(folder.path(), PhotoAccess::Limited, None);
            let chosen = ids(some.recent_media(100).await.expect("recent"));
            let every_fourth = [
                "asset-1", "asset-5", "asset-9", "asset-13", "asset-17", "asset-21",
            ];
            assert_eq!(chosen, every_fourth);
            let taken = some
                .take_recent("asset-17".to_owned())
                .await
                .expect("taken");
            assert_eq!(taken.files[0].file_name, "IMG_2383.mov");
            let copy = fs::read(&taken.files[0].path).expect("a copy");
            assert!(copy == FERRY.bytes);
            let hidden = some.take_recent("asset-2".to_owned()).await;
            assert_eq!(hidden.err(), Some(PickerError::Native));

            let nothing = phone(folder.path(), PhotoAccess::Denied, None);
            let recent = nothing.recent_media(100).await.expect("recent");
            assert_eq!(recent.access, PhotoAccess::Denied);
            assert!(recent.items.is_empty());
            let hidden = nothing.take_recent("asset-1".to_owned()).await;
            assert_eq!(hidden.err(), Some(PickerError::Native));
        });
    }

    #[test]
    fn a_phone_s_library_keeps_a_picture_unless_its_world_says_it_does_not() {
        crate::host::testing::runtime().block_on(async {
            let folder = tempfile::tempdir().expect("a folder");
            let keeps = phone(folder.path(), PhotoAccess::Denied, None);
            assert_eq!(keeps.save_to_photos(photo()).await, Ok(()));
            for refusal in [PickerError::Denied, PickerError::Native] {
                let refuses = phone(folder.path(), PhotoAccess::Full, Some(refusal));
                assert_eq!(refuses.save_to_photos(photo()).await, Err(refusal));
            }
        });
    }

    /// A computer has no photo library and no share sheet; a phone has no open panel and no picker of one photo.
    #[test]
    fn a_computer_has_no_photo_library_and_a_phone_no_open_panel() {
        crate::host::testing::runtime().block_on(async {
            let folder = tempfile::tempdir().expect("a folder");
            let unsupported = Some(PickerError::Unsupported);
            for system in [DesktopSystem::Macos, DesktopSystem::Windows] {
                let computer = Picker::of(system, folder.path(), false);
                assert_eq!(computer.recent_media(20).await.err(), unsupported);
                let taken = computer.take_recent("asset-1".to_owned()).await;
                assert_eq!(taken.err(), unsupported);
                assert_eq!(computer.save_to_photos(photo()).await.err(), unsupported);
            }
            let phone = phone(folder.path(), PhotoAccess::Full, None);
            assert_eq!(phone.system(), PickerSystem::Phone);
            let panel = phone.choose_files("Files".to_owned(), vec!["pdf"]).await;
            assert!(matches!(panel, OpenPanel::Unsupported));
            assert_eq!(phone.pick_photo().await.err(), unsupported);
        });
    }
}
