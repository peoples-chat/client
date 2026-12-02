// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (the composer's `.fileImporter`: several files,
// OutgoingMediaAttachmentPolicy.fileImporterAllowedTypes) and whitenoise-mac/whitenoise-mac/Models/MessengerModels.swift
// (fileImporterAllowedTypes, supportedDocumentExtensions)
//! The files a computer's open panel gave for a draft. The page never names a path: the back end opens the panel, keeps what
//! the user chose, and hands the page a handle for each; staging takes the handle back, once. See docs/uploads.md.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Mutex, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    kinds::{SUPPORTED_DOCUMENT_EXTENSIONS, media_type_for_extension},
    prepare::{AttachmentRefusal, AttachmentSource},
};
use crate::ipc::redact;

/// Which entry of the + menu opened the panel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ChooserKind {
    /// Pictures and films (the system's `image` and `movie`).
    PhotosAndVideos,
    /// What the Mac's importer allows: pictures, films, sound and documents.
    Files,
}

/// A chosen file, for the page: what it tells about itself, and the handle that names it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChosenFile {
    pub handle: String,
    pub file_name: String,
    /// What its extension says; empty when it says nothing.
    pub media_type: String,
    #[specta(type = u32)]
    pub byte_count: u64,
}
redact!(ChosenFile);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ChooseOutcome {
    /// In the order chosen; none when the user cancelled. `failed`: chosen, but not a file that can be read.
    Chosen { files: Vec<ChosenFile>, failed: u32 },
    /// No open panel here: a phone.
    Unsupported,
    /// The panel did not open.
    Failed,
}
redact!(ChooseOutcome);

/// Pictures the system calls images (`UTType.image`), as far as their extensions say.
const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "svg",
];
/// Films (`UTType.movie`).
const MOVIE_EXTENSIONS: &[&str] = &["mov", "mp4", "m4v"];
/// Sound (`UTType.audio`).
const AUDIO_EXTENSIONS: &[&str] = &["m4a", "mp3", "wav", "aac"];

/// The extensions the panel offers for `kind`. Files: the Mac's `fileImporterAllowedTypes`, pictures, films, sound, PDF, plain
/// text, RTF, CSV, JSON and the documents White Noise sends.
pub fn allowed_extensions(kind: ChooserKind) -> Vec<&'static str> {
    let mut extensions: Vec<&'static str> = IMAGE_EXTENSIONS
        .iter()
        .chain(MOVIE_EXTENSIONS)
        .copied()
        .collect();
    if kind == ChooserKind::Files {
        for extension in AUDIO_EXTENSIONS.iter().chain(SUPPORTED_DOCUMENT_EXTENSIONS) {
            if !extensions.contains(extension) {
                extensions.push(extension);
            }
        }
    }
    extensions
}

/// What the panel gave, until it is staged or dropped. Only a handle given here names a file.
#[derive(Default)]
pub struct ChosenFiles {
    files: Mutex<HashMap<String, PathBuf>>,
    next: AtomicU64,
}

impl ChosenFiles {
    /// Keeps each regular file that can be read, with a new handle. Folders and what cannot be read are counted, not kept.
    pub fn keep(&self, paths: Vec<PathBuf>) -> (Vec<ChosenFile>, u32) {
        let mut failed = 0;
        let mut chosen = Vec::new();
        for path in paths {
            match described(&path) {
                Some((file_name, media_type, byte_count)) => {
                    let handle = format!("chosen-{}", self.next.fetch_add(1, Ordering::Relaxed));
                    self.lock().insert(handle.clone(), path);
                    chosen.push(ChosenFile {
                        handle,
                        file_name,
                        media_type,
                        byte_count,
                    });
                }
                None => failed += 1,
            }
        }
        (chosen, failed)
    }

    /// The file a handle names, once. None for a handle this never gave, or gave and took back.
    pub fn take(&self, handle: &str) -> Option<PathBuf> {
        self.lock().remove(handle)
    }

    /// Forgets a handle that is not wanted. The file is the user's own and stays. False when it names nothing.
    pub fn release(&self, handle: &str) -> bool {
        self.take(handle).is_some()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, PathBuf>> {
        self.files.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The source to stage: a handle becomes the file it names, taken once; any other source is as it was. A handle this did not
/// give, or gave and took back, is refused as a file that cannot be read.
pub fn resolved(
    source: AttachmentSource,
    chosen: &ChosenFiles,
) -> Result<AttachmentSource, AttachmentRefusal> {
    match source {
        AttachmentSource::Chosen { handle } => chosen
            .take(&handle)
            .map(|path| AttachmentSource::File {
                path: path.to_string_lossy().into_owned(),
            })
            .ok_or(AttachmentRefusal::SourceUnavailable),
        other => Ok(other),
    }
}

/// Its name, the type its extension says, and its size: none unless it is a regular file that can be opened.
fn described(path: &Path) -> Option<(String, String, u64)> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() || fs::File::open(path).is_err() {
        return None;
    }
    let file_name = path.file_name()?.to_string_lossy().into_owned();
    let media_type = path
        .extension()
        .and_then(|extension| media_type_for_extension(&extension.to_string_lossy()))
        .unwrap_or_default()
        .to_owned();
    Some((file_name, media_type, metadata.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn photos_and_videos_offer_pictures_and_films_and_files_offer_what_the_mac_allows() {
        let photos = allowed_extensions(ChooserKind::PhotosAndVideos);
        for extension in ["jpg", "png", "heic", "gif", "mov", "mp4"] {
            assert!(photos.contains(&extension), "{extension}");
        }
        for extension in ["pdf", "mp3", "zip", "txt"] {
            assert!(!photos.contains(&extension), "{extension}");
        }
        let files = allowed_extensions(ChooserKind::Files);
        for extension in [
            "jpg", "mov", "m4a", "mp3", "pdf", "txt", "rtf", "csv", "json", "docx", "xlsx", "pptx",
            "md", "zip", "yaml", "html",
        ] {
            assert!(files.contains(&extension), "{extension}");
        }
        for extension in ["exe", "app", "dmg", "sh"] {
            assert!(!files.contains(&extension), "{extension}");
        }
        let mut unique = files.clone();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(unique.len(), files.len(), "each once");
    }

    #[test]
    fn chosen_files_get_handles_with_their_name_type_and_size() {
        let folder = tempfile::tempdir().expect("folder");
        let photo = folder.path().join("Harbour.JPG");
        fs::write(&photo, b"jpeg!").expect("file");
        let plan = folder.path().join("Plan.pdf");
        fs::write(&plan, b"%PDF").expect("file");
        let odd = folder.path().join("notes.unknown");
        fs::write(&odd, b"x").expect("file");

        let chosen = ChosenFiles::default();
        let (files, failed) = chosen.keep(vec![photo.clone(), plan.clone(), odd]);
        assert_eq!(failed, 0);
        let described: Vec<_> = files
            .iter()
            .map(|file| {
                (
                    file.file_name.as_str(),
                    file.media_type.as_str(),
                    file.byte_count,
                )
            })
            .collect();
        assert_eq!(
            described,
            [
                ("Harbour.JPG", "image/jpeg", 5),
                ("Plan.pdf", "application/pdf", 4),
                ("notes.unknown", "", 1),
            ],
            "in the order chosen"
        );
        assert_ne!(files[0].handle, files[1].handle);
        assert!(
            !files[0].handle.contains("Harbour") && !files[0].handle.contains('/'),
            "a handle names no path"
        );
        assert_eq!(chosen.take(&files[0].handle), Some(photo));
        assert_eq!(chosen.take(&files[1].handle), Some(plan));
    }

    #[test]
    fn folders_and_missing_files_are_counted_not_kept() {
        let folder = tempfile::tempdir().expect("folder");
        let chosen = ChosenFiles::default();
        let (files, failed) = chosen.keep(vec![
            folder.path().to_path_buf(),
            folder.path().join("gone.pdf"),
        ]);
        assert!(files.is_empty());
        assert_eq!(failed, 2);
    }

    #[test]
    fn a_handle_is_taken_once_and_one_never_given_names_nothing() {
        let folder = tempfile::tempdir().expect("folder");
        let path = folder.path().join("clip.mov");
        fs::write(&path, b"moov").expect("file");
        let chosen = ChosenFiles::default();
        let (files, _) = chosen.keep(vec![path.clone()]);
        let handle = files[0].handle.clone();

        assert_eq!(chosen.take("chosen-999"), None);
        assert_eq!(
            chosen.take(&path.to_string_lossy()),
            None,
            "a path is no handle"
        );
        assert_eq!(chosen.take(&handle), Some(path.clone()));
        assert_eq!(chosen.take(&handle), None, "once");

        let (again, _) = chosen.keep(vec![path.clone()]);
        assert!(chosen.release(&again[0].handle));
        assert!(!chosen.release(&again[0].handle));
        assert!(path.exists(), "the user's own file stays");
    }

    #[test]
    fn staging_makes_a_handle_its_file_once_and_refuses_one_it_did_not_give() {
        let folder = tempfile::tempdir().expect("folder");
        let path = folder.path().join("Plan.pdf");
        fs::write(&path, b"%PDF").expect("file");
        let chosen = ChosenFiles::default();
        let (files, _) = chosen.keep(vec![path.clone()]);
        let source = || AttachmentSource::Chosen {
            handle: files[0].handle.clone(),
        };

        match resolved(source(), &chosen) {
            Ok(AttachmentSource::File { path: resolved }) => {
                assert_eq!(PathBuf::from(resolved), path);
            }
            _ => panic!("the chosen file"),
        }
        assert_eq!(
            resolved(source(), &chosen).err(),
            Some(AttachmentRefusal::SourceUnavailable),
            "a handle is taken once"
        );
        let forged = AttachmentSource::Chosen {
            handle: path.to_string_lossy().into_owned(),
        };
        assert_eq!(
            resolved(forged, &chosen).err(),
            Some(AttachmentRefusal::SourceUnavailable),
            "a path is no handle"
        );
        assert!(matches!(
            resolved(
                AttachmentSource::Bytes {
                    base64: "AA==".into()
                },
                &chosen
            ),
            Ok(AttachmentSource::Bytes { .. })
        ));
    }

    #[test]
    fn what_was_chosen_is_named_nowhere_in_debug_output() {
        let file = ChosenFile {
            handle: "PRIVATE".into(),
            file_name: "PRIVATE".into(),
            media_type: "PRIVATE".into(),
            byte_count: 1,
        };
        let outcome = ChooseOutcome::Chosen {
            files: vec![file.clone()],
            failed: 0,
        };
        assert!(!format!("{file:?} {outcome:?}").contains("PRIVATE"));
    }
}
