// SPDX-License-Identifier: AGPL-3.0-only
//! The file a profile's or a group's picture was cut from, with the cut: kept on this device, so that the picture can
//! be framed again without choosing the file again. No White Noise source.
//!
//! Until 0.1.16 the page kept them in the web view's IndexedDB (`peoples-chat-originals`), where only the page could
//! remove them. Here they go when an account leaves the device (`Accounts::forget`) and when the app's data is
//! erased, whether or not a page is there. A group's is kept by the group alone and cannot be told apart by account,
//! so all of them go with any account: nothing the user cut away stays behind it.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use specta::Type;

pub const FOLDER: &str = "originals";

/// The largest file the cropper takes (`maximumEncodedBytes`).
pub const MAX_BYTES: usize = 25 * 1024 * 1024;

/// From the middle, in the crop square's pixels.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Type)]
pub struct CropOffset {
    pub x: f64,
    pub y: f64,
}

/// Where a picture lies under the crop circle: scaled to cover a square of `side`, then zoomed, then moved.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Type)]
pub struct Crop {
    pub side: f64,
    pub zoom: f64,
    pub offset: CropOffset,
}

impl Crop {
    fn is_finite(&self) -> bool {
        [self.side, self.zoom, self.offset.x, self.offset.y]
            .iter()
            .all(|number| number.is_finite())
    }
}

/// What is kept of one picture.
#[derive(Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OriginalPicture {
    /// The file as it was chosen, in base64.
    pub data: String,
    pub media_type: String,
    pub crop: Crop,
    /// The address the cut picture was published at. None before it was published.
    pub src: Option<String>,
    /// The cut picture is on its way: its address is still to come (`published`).
    pub pending: bool,
}
crate::ipc::redact!(OriginalPicture);

/// All of it but the file.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    media_type: String,
    crop: Crop,
    src: Option<String>,
    pending: bool,
}

/// One writer at a time in the process.
static WRITER: Mutex<()> = Mutex::new(());

fn writer() -> MutexGuard<'static, ()> {
    WRITER.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The folder of them.
pub struct OriginalPictures {
    folder: PathBuf,
}

/// The files of one picture: what is known of it, and the file itself.
struct Files {
    kept: PathBuf,
    file: PathBuf,
}

impl OriginalPictures {
    /// In `folder`, which is the folder MDK's own folder is in.
    pub fn in_folder(folder: &Path) -> Self {
        Self {
            folder: folder.join(FOLDER),
        }
    }

    /// `key` names whose picture it is: an account's id in hex, or `group:` and a group's. Anything else names none,
    /// so a key is never a path.
    fn files(&self, key: &str) -> Option<Files> {
        let (kind, id) = match key.strip_prefix("group:") {
            Some(id) => ("group", id),
            None => ("account", key),
        };
        let hex = !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_hexdigit());
        hex.then(|| {
            let name = format!("{kind}-{}", id.to_ascii_lowercase());
            Files {
                kept: self.folder.join(format!("{name}.json")),
                file: self.folder.join(format!("{name}.bin")),
            }
        })
    }

    /// Keeps `picture` in place of what was kept for `key`.
    pub fn keep(&self, key: &str, picture: &OriginalPicture) -> io::Result<()> {
        let files = self.files(key).ok_or(io::ErrorKind::InvalidInput)?;
        if !picture.crop.is_finite() || picture.data.len() / 4 * 3 > MAX_BYTES + 3 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let bytes = STANDARD
            .decode(picture.data.as_bytes())
            .map_err(|_| io::ErrorKind::InvalidInput)?;
        if bytes.len() > MAX_BYTES {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let kept = Kept {
            media_type: picture.media_type.clone(),
            crop: picture.crop,
            src: picture.src.clone(),
            pending: picture.pending,
        };
        let _writer = writer();
        fs::create_dir_all(&self.folder)?;
        // What is known of it goes first and comes last: a crash leaves no picture, never another one's cut.
        remove(&files.kept)?;
        write(&files.file, &bytes)?;
        write_kept(&files.kept, &kept)
    }

    /// What is kept for `key`. None when nothing is, or it cannot be read.
    pub fn kept(&self, key: &str) -> Option<OriginalPicture> {
        let files = self.files(key)?;
        let _writer = writer();
        let kept: Kept = serde_json::from_slice(&fs::read(&files.kept).ok()?).ok()?;
        let bytes = fs::read(&files.file).ok()?;
        Some(OriginalPicture {
            data: STANDARD.encode(bytes),
            media_type: kept.media_type,
            crop: kept.crop,
            src: kept.src,
            pending: kept.pending,
        })
    }

    /// The cut picture that was on its way is published at `src`: the kept file is that picture's from now on, so that
    /// a picture changed on another device is not taken for this one. True when it was written.
    pub fn published(&self, key: &str, src: &str) -> io::Result<bool> {
        let Some(files) = self.files(key) else {
            return Ok(false);
        };
        let _writer = writer();
        let Some(mut kept) = fs::read(&files.kept)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Kept>(&bytes).ok())
        else {
            return Ok(false);
        };
        if !kept.pending || kept.src.as_deref() == Some(src) {
            return Ok(false);
        }
        kept.src = Some(src.to_owned());
        kept.pending = false;
        write_kept(&files.kept, &kept)?;
        Ok(true)
    }

    /// Nothing is kept for `key` any more.
    pub fn forget(&self, key: &str) -> io::Result<()> {
        let Some(files) = self.files(key) else {
            return Ok(());
        };
        let _writer = writer();
        remove(&files.kept)?;
        remove(&files.file)
    }

    /// None is kept any more.
    pub fn clear(&self) -> io::Result<()> {
        let _writer = writer();
        match fs::remove_dir_all(&self.folder) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Written beside it and moved over it, so a crash leaves the old file or the new one.
fn write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let partial = path.with_extension("partial");
    fs::write(&partial, bytes)?;
    fs::rename(&partial, path)
}

fn write_kept(path: &Path, kept: &Kept) -> io::Result<()> {
    write(path, &serde_json::to_vec(kept).map_err(io::Error::other)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12";

    fn picture(bytes: &[u8]) -> OriginalPicture {
        OriginalPicture {
            data: STANDARD.encode(bytes),
            media_type: "image/jpeg".to_owned(),
            crop: Crop {
                side: 320.0,
                zoom: 1.5,
                offset: CropOffset { x: -12.0, y: 4.5 },
            },
            src: None,
            pending: true,
        }
    }

    fn store() -> (tempfile::TempDir, OriginalPictures) {
        let folder = tempfile::tempdir().expect("a folder");
        let store = OriginalPictures::in_folder(folder.path());
        (folder, store)
    }

    #[test]
    fn a_picture_is_kept_with_its_cut_and_replaced_by_the_next() {
        let (_folder, store) = store();
        assert!(store.kept(ACCOUNT).is_none());
        store.keep(ACCOUNT, &picture(b"first")).expect("kept");
        assert!(store.kept(ACCOUNT) == Some(picture(b"first")));
        // In either case of the id, and a group's is another one.
        assert!(store.kept(&ACCOUNT.to_uppercase()) == Some(picture(b"first")));
        let group = format!("group:{ACCOUNT}");
        assert!(store.kept(&group).is_none());
        store.keep(&group, &picture(b"the group's")).expect("kept");
        store.keep(ACCOUNT, &picture(b"second")).expect("kept");
        assert!(store.kept(ACCOUNT) == Some(picture(b"second")));
        assert!(store.kept(&group) == Some(picture(b"the group's")));
    }

    #[test]
    fn a_key_is_never_a_path_and_a_picture_is_one_the_cropper_takes() {
        let (folder, store) = store();
        for key in [
            "",
            "../ab12",
            "group:",
            "group:../x",
            "ab12/cd",
            "not hex",
            "group:ab:12",
        ] {
            assert!(store.keep(key, &picture(b"x")).is_err(), "{key}");
            assert!(store.kept(key).is_none(), "{key}");
            assert_eq!(
                store.published(key, "https://example.com/a.jpg").ok(),
                Some(false)
            );
            assert!(store.forget(key).is_ok(), "{key}");
        }
        assert!(!folder.path().join(FOLDER).exists());

        let mut unreadable = picture(b"x");
        unreadable.data = "not base64!".to_owned();
        assert!(store.keep(ACCOUNT, &unreadable).is_err());
        let mut nowhere = picture(b"x");
        nowhere.crop.zoom = f64::NAN;
        assert!(store.keep(ACCOUNT, &nowhere).is_err());
        let mut large = picture(b"x");
        large.data = "A".repeat((MAX_BYTES + 1024) / 3 * 4);
        assert!(store.keep(ACCOUNT, &large).is_err());
        assert!(store.kept(ACCOUNT).is_none());
    }

    #[test]
    fn the_address_of_the_published_picture_is_written_once() {
        let (_folder, store) = store();
        let published = |src: &str| store.published(ACCOUNT, src).expect("written");
        assert!(!published("https://example.com/a.jpg"));
        store.keep(ACCOUNT, &picture(b"mine")).expect("kept");
        assert!(published("https://example.com/a.jpg"));
        let kept = store.kept(ACCOUNT).expect("kept");
        assert_eq!(kept.src.as_deref(), Some("https://example.com/a.jpg"));
        assert!(!kept.pending);
        // A picture that came from another device since is not this file's.
        assert!(!published("https://example.com/b.jpg"));
        let kept = store.kept(ACCOUNT).expect("kept");
        assert_eq!(kept.src.as_deref(), Some("https://example.com/a.jpg"));
    }

    #[test]
    fn one_is_forgotten_and_all_are_cleared() {
        let (folder, store) = store();
        let group = format!("group:{ACCOUNT}");
        store.keep(ACCOUNT, &picture(b"mine")).expect("kept");
        store.keep(&group, &picture(b"ours")).expect("kept");
        store.forget(ACCOUNT).expect("forgotten");
        assert!(store.kept(ACCOUNT).is_none());
        assert!(store.kept(&group).is_some());
        store.clear().expect("cleared");
        assert!(store.kept(&group).is_none());
        assert!(!folder.path().join(FOLDER).exists());
        // Again, with nothing there.
        store.clear().expect("cleared");
        store.forget(ACCOUNT).expect("forgotten");
    }

    #[test]
    fn a_picture_whose_file_is_gone_is_none() {
        let (folder, store) = store();
        store.keep(ACCOUNT, &picture(b"mine")).expect("kept");
        let file = folder
            .path()
            .join(FOLDER)
            .join(format!("account-{ACCOUNT}.bin"));
        fs::remove_file(file).expect("removed");
        assert!(store.kept(ACCOUNT).is_none());
    }

    #[test]
    fn the_file_is_not_in_what_is_logged() {
        let logged = format!("{:?}", picture(b"a secret picture"));
        assert!(
            !logged.contains(&STANDARD.encode(b"a secret picture")),
            "{logged}"
        );
    }
}
