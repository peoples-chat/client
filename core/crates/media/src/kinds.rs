// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift (MediaAttachmentKind,
// MediaAttachmentPolicy, MediaDraftProcessor.sanitizedFileName)
//! What kind an attachment is, which kinds can be sent, and the names they are sent with.

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MediaAttachmentKind {
    Image,
    Video,
    Audio,
    Document,
    #[default]
    Unsupported,
}

pub const SUPPORTED_AUDIO_MEDIA_TYPES: &[&str] = &[
    "audio/aac",
    "audio/mp4",
    "audio/mpeg",
    "audio/wav",
    "audio/x-m4a",
    "audio/x-wav",
];

pub const SUPPORTED_VIDEO_MEDIA_TYPES: &[&str] = &["video/mp4", "video/quicktime"];

pub const SUPPORTED_DOCUMENT_MEDIA_TYPES: &[&str] = &[
    "application/json",
    "application/msword",
    "application/pdf",
    "application/rtf",
    "application/vnd.ms-excel",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/x-yaml",
    "application/x-zip-compressed",
    "application/xml",
    "application/yaml",
    "application/zip",
    "text/csv",
    "text/html",
    "text/json",
    "text/markdown",
    "text/plain",
    "text/rtf",
    "text/vcard",
    "text/x-markdown",
    "text/x-yaml",
    "text/xml",
    "text/yaml",
];

pub const SUPPORTED_DOCUMENT_EXTENSIONS: &[&str] = &[
    "csv", "doc", "docx", "htm", "html", "json", "markdown", "md", "pdf", "ppt", "pptx", "rtf",
    "txt", "vcf", "xls", "xlsx", "xml", "yaml", "yml", "zip",
];

impl MediaAttachmentKind {
    pub fn classify(media_type: &str, file_name: Option<&str>) -> Self {
        let canonical = canonical_media_type(media_type);
        if is_decodable_image_media_type(&canonical) {
            return Self::Image;
        }
        if canonical.starts_with("video/") {
            return Self::Video;
        }
        if canonical.starts_with("audio/") {
            return Self::Audio;
        }
        if SUPPORTED_DOCUMENT_MEDIA_TYPES.contains(&canonical.as_str()) {
            return Self::Document;
        }
        match safe_file_extension(file_name) {
            Some(ext) if SUPPORTED_DOCUMENT_EXTENSIONS.contains(&ext.as_str()) => Self::Document,
            _ => Self::Unsupported,
        }
    }

    /// The kind of a picked file, from what the system said it is or else from its name.
    pub fn of_source(media_type: Option<&str>, file_name: Option<&str>) -> Self {
        if let Some(media_type) = media_type.filter(|value| !value.trim().is_empty()) {
            let kind = Self::classify(media_type, file_name);
            if kind != Self::Unsupported {
                return kind;
            }
        }
        match safe_file_extension(file_name).and_then(|ext| media_type_for_extension(&ext)) {
            Some(media_type) => Self::classify(media_type, file_name),
            None => Self::Unsupported,
        }
    }
}

/// Without parameters, trimmed, in lower case; `image/jpg` is `image/jpeg`.
pub fn canonical_media_type(media_type: &str) -> String {
    let base = media_type.split(';').next().unwrap_or(media_type);
    let canonical = base.trim().to_lowercase();
    if canonical == "image/jpg" {
        "image/jpeg".to_owned()
    } else {
        canonical
    }
}

/// A raster picture. SVG is not one: it is XML that can hold scripts, and never reaches a picture decoder.
pub fn is_decodable_image_media_type(media_type: &str) -> bool {
    let canonical = canonical_media_type(media_type);
    canonical.starts_with("image/") && canonical != "image/svg+xml"
}

pub fn is_supported(media_type: &str, file_name: Option<&str>) -> bool {
    let canonical = canonical_media_type(media_type);
    is_decodable_image_media_type(&canonical)
        || SUPPORTED_VIDEO_MEDIA_TYPES.contains(&canonical.as_str())
        || SUPPORTED_AUDIO_MEDIA_TYPES.contains(&canonical.as_str())
        || SUPPORTED_DOCUMENT_MEDIA_TYPES.contains(&canonical.as_str())
        || safe_file_extension(file_name)
            .is_some_and(|ext| SUPPORTED_DOCUMENT_EXTENSIONS.contains(&ext.as_str()))
}

/// The type an attachment is sent with: what the system said, else what its name says, else the kind's usual one.
pub fn outgoing_media_type(
    given: Option<&str>,
    file_name: Option<&str>,
    fallback: Option<MediaAttachmentKind>,
) -> Option<String> {
    if let Some(given) = given.filter(|value| !value.trim().is_empty()) {
        return Some(outgoing(&canonical_media_type(given)));
    }
    if let Some(media_type) =
        safe_file_extension(file_name).and_then(|ext| media_type_for_extension(&ext))
    {
        return Some(outgoing(&canonical_media_type(media_type)));
    }
    match fallback {
        Some(MediaAttachmentKind::Video) => Some("video/mp4".to_owned()),
        Some(MediaAttachmentKind::Audio) => Some("audio/mp4".to_owned()),
        Some(MediaAttachmentKind::Image) => Some("image/jpeg".to_owned()),
        _ => None,
    }
}

fn outgoing(canonical: &str) -> String {
    match canonical {
        "application/x-yaml" | "text/yaml" | "text/x-yaml" => "application/yaml",
        "text/x-markdown" => "text/markdown",
        "application/x-zip-compressed" => "application/zip",
        "text/xml" => "application/xml",
        other => other,
    }
    .to_owned()
}

/// The type a file name's extension says. White Noise asks the system for the ones it does not know; these are the
/// pictures the system knows.
pub fn media_type_for_extension(extension: &str) -> Option<&'static str> {
    let lower = extension.to_lowercase();
    if !is_safe_file_extension(&lower) {
        return None;
    }
    Some(match lower.as_str() {
        "m4a" => "audio/mp4",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "aac" => "audio/aac",
        "mov" => "video/quicktime",
        "mp4" | "m4v" => "video/mp4",
        "txt" => "text/plain",
        "vcf" => "text/vcard",
        "csv" => "text/csv",
        "json" => "application/json",
        "rtf" => "application/rtf",
        "pdf" => "application/pdf",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "md" | "markdown" => "text/markdown",
        "yaml" | "yml" => "application/yaml",
        "xml" => "application/xml",
        "zip" => "application/zip",
        "html" | "htm" => "text/html",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

/// The extension an attachment of this type is saved with: the name's own when it is safe.
pub fn file_extension(media_type: &str, file_name: Option<&str>) -> String {
    if let Some(ext) = safe_file_extension(file_name) {
        return ext;
    }
    match canonical_media_type(media_type).as_str() {
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/heic" => "heic",
        "image/webp" => "webp",
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "audio/aac" | "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/mpeg" => "mp3",
        "audio/wav" | "audio/x-wav" => "wav",
        // Not in White Noise: what a web view's recorder makes.
        "audio/webm" => "webm",
        "audio/ogg" => "ogg",
        "application/pdf" => "pdf",
        "application/json" | "text/json" => "json",
        "application/rtf" | "text/rtf" => "rtf",
        "text/csv" => "csv",
        "text/plain" => "txt",
        "text/vcard" => "vcf",
        "application/msword" => "doc",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => "docx",
        "application/vnd.ms-excel" => "xls",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => "xlsx",
        "application/vnd.ms-powerpoint" => "ppt",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => "pptx",
        "text/markdown" | "text/x-markdown" => "md",
        "application/yaml" | "application/x-yaml" | "text/yaml" | "text/x-yaml" => "yaml",
        "application/xml" | "text/xml" => "xml",
        "application/zip" | "application/x-zip-compressed" => "zip",
        "text/html" => "html",
        _ => "bin",
    }
    .to_owned()
}

/// The extension of a name, in lower case, when it is 1 to 12 ASCII letters and digits.
pub fn safe_file_extension(file_name: Option<&str>) -> Option<String> {
    let name = file_name?.trim();
    let (stem, ext) = name.rsplit_once('.')?;
    // As NSString.pathExtension: a leading dot is a hidden name, not an extension, and a slash ends it.
    if stem.is_empty() || ext.contains('/') {
        return None;
    }
    let ext = ext.to_lowercase();
    is_safe_file_extension(&ext).then_some(ext)
}

fn is_safe_file_extension(ext: &str) -> bool {
    (1..=12).contains(&ext.len())
        && ext
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase())
}

/// The name an attachment is sent with: the last part of the path, with only letters, digits, `.`, `_` and `-`, at most
/// 120 characters, with an extension. Without a usable name, `{fallback_stem}.{fallback_extension}`.
pub fn sanitized_file_name(
    file_name: Option<&str>,
    fallback_stem: &str,
    fallback_extension: &str,
) -> String {
    let base = file_name
        .map(str::trim)
        .and_then(|name| name.split('/').rfind(|part| !part.is_empty()));
    let stem = base.map(|base| {
        let mut out = String::with_capacity(base.len());
        let mut in_run = false;
        for ch in base.chars() {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                out.push(ch);
                in_run = false;
            } else if !in_run {
                out.push('-');
                in_run = true;
            }
        }
        out.trim_matches(['.', '-', '_']).to_owned()
    });
    let Some(stem) = stem.filter(|stem| !stem.is_empty()) else {
        return format!("{fallback_stem}.{fallback_extension}");
    };
    let capped: String = stem.chars().take(120).collect();
    if capped.contains('.') {
        capped
    } else {
        format!("{capped}.{fallback_extension}")
    }
}

/// A re-encoded picture's name ends in `.jpg` or `.jpeg`.
pub fn sanitized_image_file_name(file_name: Option<&str>, now_seconds: u64) -> String {
    let name = sanitized_file_name(file_name, &format!("photo-{now_seconds}"), "jpg");
    let lower = name.to_lowercase();
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        name
    } else {
        format!("{name}.jpg")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use MediaAttachmentKind as Kind;

    #[test]
    fn kinds_follow_the_type_and_then_the_name() {
        assert_eq!(Kind::classify("IMAGE/JPG; q=1", None), Kind::Image);
        assert_eq!(
            Kind::classify("image/svg+xml", None),
            Kind::Unsupported,
            "SVG is no picture"
        );
        assert_eq!(Kind::classify("video/webm", None), Kind::Video);
        assert_eq!(Kind::classify("audio/ogg", None), Kind::Audio);
        assert_eq!(Kind::classify("text/csv", None), Kind::Document);
        assert_eq!(
            Kind::classify("application/octet-stream", Some("a.PDF")),
            Kind::Document
        );
        assert_eq!(
            Kind::classify("application/octet-stream", Some("a.exe")),
            Kind::Unsupported
        );
        assert_eq!(Kind::of_source(None, Some("song.mp3")), Kind::Audio);
        assert_eq!(Kind::of_source(Some(""), Some("photo.HEIC")), Kind::Image);
        assert_eq!(
            Kind::of_source(Some("application/octet-stream"), Some("clip.mov")),
            Kind::Video
        );
        assert_eq!(Kind::of_source(None, None), Kind::Unsupported);
    }

    #[test]
    fn only_some_videos_and_sounds_can_be_sent() {
        assert!(is_supported("video/mp4", None));
        assert!(!is_supported("video/webm", None));
        assert!(is_supported("audio/x-m4a", None));
        assert!(!is_supported("audio/ogg", None));
        assert!(is_supported("image/heic", None));
        assert!(!is_supported("image/svg+xml", None));
        assert!(is_supported("application/octet-stream", Some("notes.md")));
        assert!(!is_supported("application/x-msdownload", Some("setup.exe")));
    }

    #[test]
    fn a_type_is_sent_in_its_usual_spelling() {
        assert_eq!(
            outgoing_media_type(Some("text/x-yaml"), None, None).as_deref(),
            Some("application/yaml")
        );
        assert_eq!(
            outgoing_media_type(None, Some("a.yml"), None).as_deref(),
            Some("application/yaml")
        );
        assert_eq!(
            outgoing_media_type(None, Some("a.xml"), None).as_deref(),
            Some("application/xml")
        );
        assert_eq!(
            outgoing_media_type(None, None, Some(Kind::Audio)).as_deref(),
            Some("audio/mp4")
        );
        assert_eq!(outgoing_media_type(None, None, Some(Kind::Document)), None);
    }

    #[test]
    fn an_extension_is_short_letters_and_digits() {
        assert_eq!(
            safe_file_extension(Some(" Report.PDF ")).as_deref(),
            Some("pdf")
        );
        assert_eq!(safe_file_extension(Some(".bashrc")), None);
        assert_eq!(safe_file_extension(Some("a.tar-gz")), None);
        assert_eq!(safe_file_extension(Some("a.abcdefghijklm")), None);
        assert_eq!(safe_file_extension(Some("noext")), None);
        assert_eq!(file_extension("audio/x-m4a", None), "m4a");
        assert_eq!(file_extension("application/x-unknown", None), "bin");
        assert_eq!(file_extension("image/png", Some("x.webp")), "webp");
    }

    #[test]
    fn names_are_made_safe() {
        assert_eq!(
            sanitized_file_name(Some("/tmp/My Holiday (1).pdf"), "attachment-1", "pdf"),
            "My-Holiday-1-.pdf"
        );
        assert_eq!(
            sanitized_file_name(Some("  ...  "), "attachment-1", "bin"),
            "attachment-1.bin"
        );
        assert_eq!(sanitized_file_name(None, "audio-5", "m4a"), "audio-5.m4a");
        assert_eq!(
            sanitized_file_name(Some("readme"), "x", "txt"),
            "readme.txt"
        );
        let long = format!("{}.txt", "a".repeat(200));
        // Cut at 120, which loses the extension, so the fallback one is added.
        assert_eq!(
            sanitized_file_name(Some(&long), "x", "txt"),
            format!("{}.txt", "a".repeat(120))
        );
        assert_eq!(sanitized_file_name(Some("日本.txt"), "x", "txt"), "txt.txt");
        assert_eq!(
            sanitized_image_file_name(Some("IMG_1.HEIC"), 7),
            "IMG_1.HEIC.jpg"
        );
        assert_eq!(sanitized_image_file_name(Some("a.JPEG"), 7), "a.JPEG");
        assert_eq!(sanitized_image_file_name(None, 7), "photo-7.jpg");
    }
}
