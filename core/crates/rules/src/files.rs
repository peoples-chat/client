// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/Media/MediaFileDownloader.swift and
// MediaDownloadWriter.swift (the names)
//! Names for files on their way to the disk: safe to put in a folder, short enough for a file system, and stepped past
//! the names that are taken. Writing the file is `pc-domain`'s (`session/desktop/save.rs`).

use unicode_segmentation::UnicodeSegmentation;

/// When making a name safe leaves nothing (a name of slashes or dots only).
pub const FALLBACK_FILE_NAME: &str = "attachment";
/// Bytes, not characters: file systems count UTF-8, and allow 255.
const MAXIMUM_FILE_NAME_BYTES: usize = 200;
/// The highest " N" tried before a random one.
const MAXIMUM_UNIQUING_SUFFIX: u32 = 999;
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

/// The safe name, stepped past every name `is_taken` says is there: "photo 2.jpg", up to 999, then one with what
/// `last_resort` gives, which is to be random.
pub fn unique_file_name(
    file_name: &str,
    is_taken: impl Fn(&str) -> bool,
    last_resort: impl FnOnce() -> String,
) -> String {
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
    name(stem, &last_resort(), extension)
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
        let never = || -> String { panic!("a number was free") };
        let taken = ["photo.jpg", "photo 2.jpg"];
        assert_eq!(
            unique_file_name("photo.jpg", |name| taken.contains(&name), never),
            "photo 3.jpg"
        );
        assert_eq!(
            unique_file_name("notes", |name| name == "notes", never),
            "notes 2"
        );
        assert_eq!(unique_file_name("free.txt", |_| false, never), "free.txt");
        // After 999 a random suffix.
        let hex = || "0123456789abcdef0123456789abcdef".to_owned();
        let taken = |name: &str| !name.ends_with(".txt") || name.len() < 12;
        let random = unique_file_name("x.txt", taken, hex);
        assert_eq!(random, "x 0123456789abcdef0123456789abcdef.txt");
        // A numbered name stays within the length.
        let long = format!("{}.txt", "b".repeat(196));
        let numbered = unique_file_name(&long, |name| name == long, never);
        assert!(numbered.len() <= 200 && numbered.ends_with(" 2.txt"));
    }
}
