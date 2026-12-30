// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/Media/MediaFileDownloader.swift,
// MediaDownloadWriter.swift and MediaDownloadDestination.swift
//! The one way an attachment gets to the disk: under a name no file in the folder has, never over a file that is there,
//! and never under its own name before it is complete. The names themselves are `pc-rules`' (`files.rs`).

use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    hash::{BuildHasher, Hasher},
    io::{self, Write},
    path::{Path, PathBuf},
};

pub use pc_rules::files::{
    FALLBACK_FILE_NAME, sanitized_file_name, sanitized_file_name_if_usable, suggested_file_name,
};

/// How often a name may be taken by something outside the app between the choice and the write.
const NAME_COLLISION_ATTEMPTS: usize = 5;

/// The safe name, stepped past every name `is_taken` says is there: "photo 2.jpg", up to 999, then a random one.
pub fn unique_file_name(file_name: &str, is_taken: impl Fn(&str) -> bool) -> String {
    pc_rules::files::unique_file_name(file_name, is_taken, random_hex)
}

/// 128 random bits, from the standard library's randomly seeded hashers.
fn random_hex() -> String {
    let half = || {
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write_u128(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |since| since.as_nanos()),
        );
        hasher.finish()
    };
    format!("{:016x}{:016x}", half(), half())
}

/// A file being written in the folder it goes to, under a hidden name of its own. Dropped, it is deleted.
pub struct Staged {
    folder: PathBuf,
    path: PathBuf,
    file: Option<File>,
}

impl Staged {
    /// Creates the folder if needed, and the staging file, which must not be there.
    pub fn new(folder: &Path) -> io::Result<Self> {
        fs::create_dir_all(folder)?;
        let path = folder.join(format!(".peopleschat-{}.partial", random_hex()));
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        Ok(Self {
            folder: folder.to_owned(),
            path,
            file: Some(file),
        })
    }

    pub fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        match self.file.as_mut() {
            Some(file) => file.write_all(bytes),
            None => Err(io::ErrorKind::BrokenPipe.into()),
        }
    }

    /// Gives the complete file a name no file in the folder has, without ever replacing one. Answers its path.
    pub fn publish(mut self, file_name: &str) -> io::Result<PathBuf> {
        if let Some(file) = self.file.take() {
            file.sync_all()?;
        }
        // Names this call lost to something else: it may be gone again when the next name is chosen.
        let mut lost: HashSet<String> = HashSet::new();
        for _ in 0..NAME_COLLISION_ATTEMPTS {
            let chosen = unique_file_name(file_name, |candidate| {
                lost.contains(candidate) || self.folder.join(candidate).symlink_metadata().is_ok()
            });
            let destination = self.folder.join(&chosen);
            match publish(&self.path, &destination) {
                Ok(()) => return Ok(destination),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    lost.insert(chosen);
                }
                Err(error) => return Err(error),
            }
        }
        Err(io::ErrorKind::AlreadyExists.into())
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        self.file.take();
        // A published file has a name of its own; this removes the staging name only.
        let _ = fs::remove_file(&self.path);
    }
}

/// A link is made only where the name is free, and at once. A file system without links gets a copy into a file that is
/// created only where the name is free: the name is never taken from another file, but shows before the copy is done.
fn publish(staging: &Path, destination: &Path) -> io::Result<()> {
    match fs::hard_link(staging, destination) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(error),
        Err(_) => {
            let mut target = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(destination)?;
            let copied = io::copy(&mut File::open(staging)?, &mut target);
            if let Err(error) = copied.and_then(|_| target.sync_all()) {
                drop(target);
                let _ = fs::remove_file(destination);
                return Err(error);
            }
            Ok(())
        }
    }
}

impl Staged {
    /// Puts the complete file at the place chosen in Save As, which already asked whether to replace what is there. It
    /// is staged in that folder, so the chosen name never holds half a file. A link left at the name is refused, not
    /// followed.
    pub fn replace(mut self, path: &Path) -> io::Result<PathBuf> {
        if let Some(file) = self.file.take() {
            file.sync_all()?;
        }
        if path
            .symlink_metadata()
            .is_ok_and(|meta| meta.file_type().is_symlink())
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        fs::rename(&self.path, path)?;
        Ok(path.to_owned())
    }
}

/// Where downloads go: the folder the user chose, else Downloads. None means "ask": a chosen folder that is not there now
/// (a drive taken out) is not forgotten, as it may come back; only another choice replaces it.
pub fn resolve_destination(chosen: Option<&Path>, downloads: Option<&Path>) -> Option<PathBuf> {
    match chosen {
        Some(folder) => folder.is_dir().then(|| folder.to_owned()),
        None => downloads.map(Path::to_owned),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_taken_a_thousand_times_gets_a_random_one() {
        let taken = |name: &str| !name.ends_with(".txt") || name.len() < 12;
        let random = unique_file_name("x.txt", taken);
        assert!(random.starts_with("x ") && random.ends_with(".txt") && random.len() == 32 + 6);
        assert_ne!(random, unique_file_name("x.txt", taken));
    }

    #[test]
    fn a_folder_receives_a_complete_file_and_nothing_there_is_replaced() {
        let folder = tempfile::tempdir().expect("folder");
        fs::write(folder.path().join("photo.jpg"), b"mine").expect("write");
        let mut staged = Staged::new(folder.path()).expect("stage");
        staged.write(b"new ").expect("write");
        staged.write(b"bytes").expect("write");
        let saved = staged.publish("photo.jpg").expect("publish");
        assert_eq!(saved, folder.path().join("photo 2.jpg"));
        assert_eq!(fs::read(&saved).expect("read"), b"new bytes");
        assert_eq!(
            fs::read(folder.path().join("photo.jpg")).expect("read"),
            b"mine"
        );
        // The staging file is gone, and nothing else is there.
        let mut names: Vec<String> = fs::read_dir(folder.path())
            .expect("list")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .into_string()
                    .expect("name")
            })
            .collect();
        names.sort();
        assert_eq!(names, ["photo 2.jpg", "photo.jpg"]);
    }

    #[test]
    fn a_staged_file_that_is_not_published_leaves_nothing() {
        let folder = tempfile::tempdir().expect("folder");
        let mut staged = Staged::new(&folder.path().join("new")).expect("stage");
        staged.write(b"half").expect("write");
        drop(staged);
        assert_eq!(
            fs::read_dir(folder.path().join("new"))
                .expect("list")
                .count(),
            0
        );
    }

    #[test]
    fn save_as_replaces_the_chosen_file_but_not_through_a_link() {
        let folder = tempfile::tempdir().expect("folder");
        let chosen = folder.path().join("a.txt");
        fs::write(&chosen, b"old").expect("write");
        let mut staged = Staged::new(folder.path()).expect("stage");
        staged.write(b"new").expect("write");
        staged.replace(&chosen).expect("replace");
        assert_eq!(fs::read(&chosen).expect("read"), b"new");
        assert_eq!(fs::read_dir(folder.path()).expect("list").count(), 1);
        #[cfg(unix)]
        {
            let link = folder.path().join("link.txt");
            std::os::unix::fs::symlink(&chosen, &link).expect("link");
            let mut staged = Staged::new(folder.path()).expect("stage");
            staged.write(b"elsewhere").expect("write");
            assert!(staged.replace(&link).is_err());
            assert_eq!(fs::read(&chosen).expect("read"), b"new");
        }
    }

    #[test]
    fn downloads_go_to_the_chosen_folder_else_downloads_and_a_missing_one_asks() {
        let folder = tempfile::tempdir().expect("folder");
        let downloads = folder.path().join("Downloads");
        assert_eq!(
            resolve_destination(None, Some(&downloads)),
            Some(downloads.clone())
        );
        assert_eq!(
            resolve_destination(Some(folder.path()), Some(&downloads)),
            Some(folder.path().to_owned())
        );
        let gone = folder.path().join("ejected");
        assert_eq!(resolve_destination(Some(&gone), Some(&downloads)), None);
        assert_eq!(resolve_destination(None, None), None);
    }
}
