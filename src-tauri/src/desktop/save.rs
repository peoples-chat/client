// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/Media/MediaFileDownloader.swift,
// MediaDownloadWriter.swift and MediaDownloadDestination.swift
//! Names for attachments on their way to the disk, and the one way they get there: under a name no file in the folder
//! has, never over a file that is there, and never under their own name before they are complete.

use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    hash::{BuildHasher, Hasher},
    io::{self, Write},
    path::{Path, PathBuf},
};

use unicode_segmentation::UnicodeSegmentation;

/// When making a name safe leaves nothing (a name of slashes or dots only).
pub const FALLBACK_FILE_NAME: &str = "attachment";
/// Bytes, not characters: file systems count UTF-8, and allow 255.
const MAXIMUM_FILE_NAME_BYTES: usize = 200;
/// The highest " N" tried before a random one.
const MAXIMUM_UNIQUING_SUFFIX: u32 = 999;
/// How often a name may be taken by something outside the app between the choice and the write.
const NAME_COLLISION_ATTEMPTS: usize = 5;

/// The name without what could leave the folder or hide the file, or None when nothing usable is left.
pub fn sanitized_file_name_if_usable(file_name: &str) -> Option<String> {
    // The last piece only: `../../evil.sh` must not leave the folder. Windows separates with `\` too.
    let last = file_name
        .split(['/', '\\'])
        .rfind(|piece| !piece.is_empty())
        .unwrap_or_default();
    // `:` is a separator for Finder and not allowed on Windows, nor are these.
    let replaced: String = last
        .chars()
        .map(|character| match character {
            ':' | '<' | '>' | '"' | '|' | '?' | '*' => '-',
            character if character.is_control() => '-',
            character => character,
        })
        .collect();
    let mut name = replaced.trim();
    // A leading dot hides the file, and `.` and `..` are no names.
    name = name.trim_start_matches('.');
    // A trailing dot is an empty extension, and Windows drops trailing dots and spaces itself.
    name = name.trim_end_matches(|character: char| character == '.' || character.is_whitespace());
    let name = name.trim();
    (!name.is_empty()).then(|| truncated(name))
}

pub fn sanitized_file_name(file_name: &str) -> String {
    sanitized_file_name_if_usable(file_name).unwrap_or_else(|| FALLBACK_FILE_NAME.to_owned())
}

/// The name a save offers: a blank one is the fallback with the media type's extension, so the file still opens.
pub fn suggested_file_name(file_name: &str, media_type: &str) -> String {
    if let Some(usable) = sanitized_file_name_if_usable(file_name) {
        return usable;
    }
    match extension_for(media_type) {
        Some(extension) => format!("{FALLBACK_FILE_NAME}.{extension}"),
        None => FALLBACK_FILE_NAME.to_owned(),
    }
}

/// The usual extension of the common types. White Noise asks the system, which a computer without the type does not
/// know either.
fn extension_for(media_type: &str) -> Option<&'static str> {
    let media_type = media_type.split(';').next()?.trim().to_ascii_lowercase();
    Some(match media_type.as_str() {
        "image/jpeg" => "jpeg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/heic" => "heic",
        "image/avif" => "avif",
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "video/webm" => "webm",
        "audio/mpeg" => "mp3",
        "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/ogg" => "ogg",
        "audio/wav" | "audio/x-wav" => "wav",
        "application/pdf" => "pdf",
        "application/zip" => "zip",
        "text/plain" => "txt",
        _ => return None,
    })
}

/// The safe name, stepped past every name `is_taken` says is there: "photo 2.jpg", up to 999, then a random one.
pub fn unique_file_name(file_name: &str, is_taken: impl Fn(&str) -> bool) -> String {
    let sanitized = sanitized_file_name(file_name);
    if !is_taken(&sanitized) {
        return sanitized;
    }
    let (stem, extension) = split_extension(&sanitized);
    let stem = if stem.is_empty() {
        FALLBACK_FILE_NAME
    } else {
        stem
    };
    for suffix in 2..=MAXIMUM_UNIQUING_SUFFIX {
        let candidate = name(stem, &suffix.to_string(), extension);
        if !is_taken(&candidate) {
            return candidate;
        }
    }
    name(stem, &random_hex(), extension)
}

/// As a file's extension is read: what follows the last dot of a name that is more than its extension.
fn split_extension(file_name: &str) -> (&str, &str) {
    match file_name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && !extension.is_empty() => (stem, extension),
        _ => (file_name, ""),
    }
}

fn name(stem: &str, suffix: &str, extension: &str) -> String {
    // The space before the suffix, and the dot before an extension.
    let overhead = suffix.len() + extension.len() + if extension.is_empty() { 1 } else { 2 };
    let allowance = MAXIMUM_FILE_NAME_BYTES.saturating_sub(overhead).max(1);
    let capped = prefix(stem, allowance);
    // One whole character even when it does not fit: a name of a suffix only reads as a stray file.
    let capped = if capped.is_empty() {
        stem.graphemes(true).next().unwrap_or_default()
    } else {
        capped
    };
    if extension.is_empty() {
        format!("{capped} {suffix}")
    } else {
        format!("{capped} {suffix}.{extension}")
    }
}

/// Cut to the length without losing the extension, which says how the file opens.
fn truncated(file_name: &str) -> String {
    if file_name.len() <= MAXIMUM_FILE_NAME_BYTES {
        return file_name.to_owned();
    }
    let (stem, extension) = split_extension(file_name);
    if extension.is_empty() || extension.len() >= MAXIMUM_FILE_NAME_BYTES / 2 {
        return prefix(file_name, MAXIMUM_FILE_NAME_BYTES).to_owned();
    }
    let allowance = MAXIMUM_FILE_NAME_BYTES - extension.len() - 1;
    format!("{}.{extension}", prefix(stem, allowance))
}

/// The longest start of `text` in `bytes` UTF-8 bytes, of whole characters as the user sees them: a flag is not cut in two.
fn prefix(text: &str, bytes: usize) -> &str {
    let mut end = 0;
    for (start, grapheme) in text.grapheme_indices(true) {
        if start + grapheme.len() > bytes {
            break;
        }
        end = start + grapheme.len();
    }
    &text[..end]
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
    fn a_name_from_the_wire_stays_in_the_folder_and_is_not_hidden() {
        assert_eq!(sanitized_file_name("../../evil.sh"), "evil.sh");
        assert_eq!(sanitized_file_name("dir/"), "dir");
        assert_eq!(sanitized_file_name("..\\..\\win.bat"), "win.bat");
        assert_eq!(sanitized_file_name("a:b.txt"), "a-b.txt");
        assert_eq!(sanitized_file_name("  .hidden  "), "hidden");
        assert_eq!(sanitized_file_name("name. . "), "name");
        assert_eq!(sanitized_file_name("..."), FALLBACK_FILE_NAME);
        assert_eq!(sanitized_file_name("///"), FALLBACK_FILE_NAME);
        assert_eq!(sanitized_file_name("what?.txt"), "what-.txt");
    }

    #[test]
    fn a_blank_name_gets_the_extension_of_its_type() {
        assert_eq!(suggested_file_name("", "image/png"), "attachment.png");
        assert_eq!(
            suggested_file_name(" ", "video/mp4; codecs=avc1"),
            "attachment.mp4"
        );
        assert_eq!(
            suggested_file_name("", "application/x-unknown"),
            "attachment"
        );
        assert_eq!(suggested_file_name("photo.jpg", "image/png"), "photo.jpg");
    }

    #[test]
    fn a_long_name_is_cut_to_two_hundred_bytes_and_keeps_its_extension() {
        let long = format!("{}.pdf", "a".repeat(300));
        let cut = sanitized_file_name(&long);
        assert_eq!(cut.len(), 200);
        assert!(cut.ends_with(".pdf"));
        // Four bytes a character: never half of one.
        let emoji = format!("{}.png", "😀".repeat(100));
        let cut = sanitized_file_name(&emoji);
        assert!(cut.len() <= 200 && cut.ends_with(".png"));
        assert_eq!(cut.trim_end_matches(".png").chars().count(), 49);
        // An extension too long to keep is cut with the rest.
        let odd = format!("a.{}", "x".repeat(150));
        assert_eq!(sanitized_file_name(&odd).len(), 152);
        let huge = format!("a.{}", "x".repeat(300));
        assert_eq!(sanitized_file_name(&huge).len(), 200);
    }

    #[test]
    fn a_taken_name_is_numbered_from_two() {
        let taken = ["photo.jpg", "photo 2.jpg"];
        assert_eq!(
            unique_file_name("photo.jpg", |name| taken.contains(&name)),
            "photo 3.jpg"
        );
        assert_eq!(unique_file_name("notes", |name| name == "notes"), "notes 2");
        assert_eq!(unique_file_name("free.txt", |_| false), "free.txt");
        // After 999 a random suffix.
        let random = unique_file_name("x.txt", |name| !name.ends_with(".txt") || name.len() < 12);
        assert!(random.starts_with("x ") && random.ends_with(".txt") && random.len() == 32 + 6);
        // A numbered name stays within the length.
        let long = format!("{}.txt", "b".repeat(196));
        let numbered = unique_file_name(&long, |name| name == long);
        assert!(numbered.len() <= 200 && numbered.ends_with(" 2.txt"));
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
