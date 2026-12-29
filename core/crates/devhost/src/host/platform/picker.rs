// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! The picker of a world's computer: its open panel and, on a Mac, the Photos picker. Nobody is there to choose, so
//! each closes at once with what the fake back end's give (src/backend/fake/areas/media_write.ts): a picture and a
//! film for "Photos and videos", a document for "Files". They are real files in the folders of the world's user,
//! since the core reads what was chosen; the picture and the film are small, where the fake only says a size.
//!
//! A computer always has an open panel, so a world on a computer has this one whatever its address says, and its + does
//! not open the browser's file field. A phone's picker, its photo library and its share sheet are not here yet.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

use async_trait::async_trait;
use pc_domain::{
    media::share::PickingKind,
    ports::{
        desktop::DesktopSystem,
        picker::{
            OnChosen, OpenPanel, Outbound, OutboundFile, Picked, PickedMedia, PickerError,
            PickerSystem, RecentMedia,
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
            copies: AtomicU64::new(0),
        }
    }

    /// Copies of the user's pictures and films in the app's own folder, as the Photos picker makes them: the core
    /// deletes a copy when it has taken it.
    fn copied(&self, files: &[&File]) -> io::Result<PickedMedia> {
        let mut copies = Vec::new();
        for file in files {
            let number = self.copies.fetch_add(1, Ordering::SeqCst);
            let path = self
                .folder
                .join("cache/picked")
                .join(number.to_string())
                .join(file.name);
            file.write(&path)?;
            copies.push(Picked {
                path: path.to_string_lossy().into_owned(),
                file_name: file.name.to_owned(),
                media_type: file.media_type.to_owned(),
                byte_count: file.byte_count(),
            });
        }
        Ok(PickedMedia {
            files: copies,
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
        Err(PickerError::Unsupported)
    }

    async fn save_to_photos(&self, _: OutboundFile) -> Result<(), PickerError> {
        Err(PickerError::Unsupported)
    }

    async fn pick_media(&self, limit: u32, chosen: OnChosen) -> Result<PickedMedia, PickerError> {
        if !matches!(self.system, PickerSystem::Mac { .. }) {
            return Err(PickerError::Unsupported);
        }
        let files: Vec<&File> = self.media.iter().take(limit as usize).collect();
        chosen(files.iter().filter_map(|file| file.kind).collect());
        self.copied(&files).map_err(|_| PickerError::Native)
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
        self.copied(&photos).map_err(|_| PickerError::Native)
    }

    async fn recent_media(&self, _: u32) -> Result<RecentMedia, PickerError> {
        Err(PickerError::Unsupported)
    }

    async fn take_recent(&self, _: String) -> Result<PickedMedia, PickerError> {
        Err(PickerError::Unsupported)
    }
}
