// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift (MediaDraftProcessor) and
// AttachmentGIF.swift (the checks of a GIF)
//! What an attachment becomes before it goes into a draft. A picture is decoded, turned upright, made at most as large as
//! the quality allows, and encoded again as JPEG: nothing of its metadata (place, camera, time) survives. An animated GIF is
//! encoded again with only its frames and their timing. Sound gets its waveform; a video gets its size as shown
//! (video_dim.rs); videos and documents go as they are.

use std::{
    fs::File,
    io::{BufReader, Cursor, Read},
    path::{Path, PathBuf},
    time::Duration,
};

use image::{
    AnimationDecoder, DynamicImage, Frame, ImageDecoder, ImageReader, Limits, RgbaImage,
    codecs::{
        gif::{GifDecoder, GifEncoder, Repeat},
        jpeg::JpegEncoder,
    },
    imageops::{self, FilterType},
};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    kinds::{self, MediaAttachmentKind},
    limits::{
        MAX_ATTACHMENT_BYTES, MAX_IMAGE_ATTACHMENT_BYTES, MAX_IMAGE_SOURCE_BYTES, max_source_bytes,
    },
    quality::MediaQuality,
    thumbhash, video_dim, waveform,
};

/// A GIF's frames, sides and pixels together.
const GIF_MAX_PIXEL_EDGE: u32 = 4096;
const GIF_MAX_FRAMES: usize = 1000;
const GIF_MAX_TOTAL_PIXELS: u64 = 32 * 1024 * 1024;
/// A picture larger than this on a side is not decoded.
const MAX_DECODED_EDGE: u32 = 20_000;

/// Why an attachment was not added. White Noise's sentences are in `src/i18n/en/attach.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "reason", rename_all = "camelCase")]
pub enum AttachmentRefusal {
    /// "That image could not be opened."
    UnsupportedImage,
    /// "That file type is not supported."
    UnsupportedAttachment,
    /// "That attachment could not be prepared."
    EncodingFailed,
    /// "That attachment is too large to send."
    AttachmentTooLarge,
    /// One: "That attachment is too large to send." More: "These attachments are too large to send together."
    #[serde(rename_all = "camelCase")]
    ExceedsTransferLimit { attachment_count: u32 },
    /// "That attachment could not be prepared." The file could not be read or written.
    SourceUnavailable,
}

/// What an attachment is made from. The page never names a path: a file comes by the handle the back end gave it.
#[derive(Clone, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AttachmentSource {
    /// A copy the photo picker made, or another app shared, by the handle `pickMedia` or `takeIncomingShare` gave. Up to
    /// 512 MiB. A handle the back end did not give, or released, is refused as `sourceUnavailable`.
    Picked { handle: String },
    /// A file a computer's open panel gave, by the handle `chooseAttachmentFiles` answered with. Taken once; up to 512 MiB.
    /// A handle the back end did not give, or took back, is refused as `sourceUnavailable`.
    Chosen { handle: String },

    /// Bytes from the web view, as base64: a paste, a drop, a recording. Up to 50 MiB.
    Bytes { base64: String },
}
crate::ipc::redact!(AttachmentSource);

/// What the front end knows of an attachment.
#[derive(Clone, Default)]
pub struct Described {
    pub file_name: Option<String>,
    pub media_type: Option<String>,
    pub quality: MediaQuality,
    /// A recording of the recorder: its levels and length come with it.
    pub voice: bool,
    pub duration_seconds: Option<f64>,
    pub waveform_samples: Vec<f64>,
}

/// Where the attachment's bytes are now.
#[derive(Debug, PartialEq, Eq)]
pub enum PreparedBytes {
    /// The source, unchanged.
    Source,
    /// New bytes, to be written to a file of ours.
    New(Vec<u8>),
}

/// An attachment ready for the draft.
#[derive(Debug, PartialEq)]
pub struct Prepared {
    pub kind: MediaAttachmentKind,
    pub bytes: PreparedBytes,
    pub byte_count: u64,
    pub file_name: String,
    pub media_type: String,
    pub dim: Option<String>,
    pub thumbhash: Option<String>,
    pub duration_seconds: Option<f64>,
    pub waveform_samples: Vec<f64>,
}

/// The source as it is read: a file, or bytes already here.
pub enum Source<'a> {
    File(&'a Path),
    Bytes(&'a [u8]),
}

impl Source<'_> {
    fn len(&self) -> Result<u64, AttachmentRefusal> {
        match self {
            Self::File(path) => std::fs::symlink_metadata(path)
                .ok()
                .filter(|meta| meta.is_file())
                .map(|meta| meta.len())
                .ok_or(AttachmentRefusal::SourceUnavailable),
            Self::Bytes(bytes) => Ok(bytes.len() as u64),
        }
    }

    fn read_all(&self) -> Result<Vec<u8>, AttachmentRefusal> {
        match self {
            Self::File(path) => {
                std::fs::read(path).map_err(|_| AttachmentRefusal::SourceUnavailable)
            }
            Self::Bytes(bytes) => Ok(bytes.to_vec()),
        }
    }

    fn head(&self) -> Vec<u8> {
        match self {
            Self::File(path) => {
                let mut head = Vec::with_capacity(32);
                if let Ok(file) = File::open(path) {
                    let _ = file.take(32).read_to_end(&mut head);
                }
                head
            }
            Self::Bytes(bytes) => bytes.iter().take(32).copied().collect(),
        }
    }

    /// A video's `WxH`, read from its track header.
    fn video_dim(&self) -> Option<String> {
        match self {
            Self::File(path) => video_dim::dimensions(&mut BufReader::new(File::open(path).ok()?)),
            Self::Bytes(bytes) => video_dim::dimensions(&mut Cursor::new(bytes)),
        }
    }
}

/// Makes an attachment of a source. `now_seconds` names one without a name.
pub fn prepare(
    source: Source<'_>,
    described: &Described,
    now_seconds: u64,
) -> Result<Prepared, AttachmentRefusal> {
    let file_name = described.file_name.as_deref();
    let given_type = described
        .media_type
        .as_deref()
        .filter(|value| !value.trim().is_empty());
    let size = source.len()?;
    if described.voice {
        return voice(size, described, now_seconds);
    }
    let kind = MediaAttachmentKind::of_source(given_type, file_name);
    if size > max_source_bytes(kind) {
        return Err(AttachmentRefusal::AttachmentTooLarge);
    }
    if kind == MediaAttachmentKind::Video {
        let media_type = supported(given_type, file_name, kind)?;
        if size > MAX_ATTACHMENT_BYTES {
            return Err(AttachmentRefusal::AttachmentTooLarge);
        }
        return Ok(Prepared {
            dim: source.video_dim(),
            ..generic(size, file_name, media_type, kind, described, now_seconds)
        });
    }

    let decodable = size <= MAX_IMAGE_SOURCE_BYTES;
    // Only what may be a picture is read whole.
    let looks_like_image = decodable && image::guess_format(&source.head()).is_ok();
    if kind == MediaAttachmentKind::Image || (given_type.is_none() && looks_like_image) {
        if !decodable {
            return Err(AttachmentRefusal::AttachmentTooLarge);
        }
        let data = source.read_all()?;
        if let Some(gif) = animated_gif(&data, file_name, described.quality) {
            return Ok(gif);
        }
        match decoded_bounded(&data) {
            Some(picture) => return still(picture, file_name, described.quality, now_seconds),
            None if kind == MediaAttachmentKind::Image => {
                return Err(AttachmentRefusal::UnsupportedImage);
            }
            None => {}
        }
    }
    if !matches!(
        kind,
        MediaAttachmentKind::Video | MediaAttachmentKind::Audio | MediaAttachmentKind::Document
    ) {
        return Err(AttachmentRefusal::UnsupportedAttachment);
    }
    let media_type = supported(given_type, file_name, kind)?;
    if size > MAX_ATTACHMENT_BYTES {
        return Err(AttachmentRefusal::AttachmentTooLarge);
    }
    Ok(generic(
        size,
        file_name,
        media_type,
        kind,
        described,
        now_seconds,
    ))
}

fn supported(
    given: Option<&str>,
    file_name: Option<&str>,
    kind: MediaAttachmentKind,
) -> Result<String, AttachmentRefusal> {
    kinds::outgoing_media_type(given, file_name, Some(kind))
        .filter(|media_type| kinds::is_supported(media_type, file_name))
        .ok_or(AttachmentRefusal::UnsupportedAttachment)
}

fn generic(
    size: u64,
    file_name: Option<&str>,
    media_type: String,
    kind: MediaAttachmentKind,
    described: &Described,
    now_seconds: u64,
) -> Prepared {
    let stem = if kind == MediaAttachmentKind::Audio {
        format!("audio-{now_seconds}")
    } else {
        format!("attachment-{now_seconds}")
    };
    let extension = kinds::file_extension(&media_type, file_name);
    let audio = kind == MediaAttachmentKind::Audio;
    Prepared {
        kind,
        bytes: PreparedBytes::Source,
        byte_count: size,
        file_name: kinds::sanitized_file_name(file_name, &stem, &extension),
        media_type,
        dim: None,
        thumbhash: None,
        duration_seconds: if audio {
            finite(described.duration_seconds)
        } else {
            None
        },
        waveform_samples: if audio {
            waveform::normalized(&described.waveform_samples, waveform::SAMPLE_COUNT)
        } else {
            Vec::new()
        },
    }
}

/// A voice note from the recorder.
fn voice(
    size: u64,
    described: &Described,
    now_seconds: u64,
) -> Result<Prepared, AttachmentRefusal> {
    if size > MAX_ATTACHMENT_BYTES {
        return Err(AttachmentRefusal::AttachmentTooLarge);
    }
    let media_type = described
        .media_type
        .as_deref()
        .map(kinds::canonical_media_type)
        .filter(|media_type| media_type.starts_with("audio/"))
        .unwrap_or_else(|| "audio/mp4".to_owned());
    let extension = kinds::file_extension(&media_type, described.file_name.as_deref());
    Ok(Prepared {
        kind: MediaAttachmentKind::Audio,
        bytes: PreparedBytes::Source,
        byte_count: size,
        file_name: kinds::sanitized_file_name(
            described.file_name.as_deref(),
            &format!("voice-{now_seconds}"),
            &extension,
        ),
        media_type,
        dim: None,
        thumbhash: None,
        duration_seconds: finite(described.duration_seconds),
        waveform_samples: waveform::normalized(&described.waveform_samples, waveform::SAMPLE_COUNT),
    })
}

fn finite(value: Option<f64>) -> Option<f64> {
    value.filter(|value| value.is_finite() && *value >= 0.0)
}

/// A still picture, upright and whole, or None when it is none or too large to decode.
fn decoded_bounded(data: &[u8]) -> Option<DynamicImage> {
    let mut reader = ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DECODED_EDGE);
    limits.max_image_height = Some(MAX_DECODED_EDGE);
    limits.max_alloc = Some(1024 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().ok()?;
    let mut picture = DynamicImage::from_decoder(decoder).ok()?;
    picture.apply_orientation(orientation);
    (picture.width() > 0 && picture.height() > 0).then_some(picture)
}

/// The size a picture of `width` by `height` is made, at most `max_edge` on its longest side and never larger.
pub fn bounded_size(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    let longest = width.max(height);
    if longest <= max_edge {
        return (width.max(1), height.max(1));
    }
    let scale = f64::from(max_edge) / f64::from(longest);
    (
        ((f64::from(width) * scale).round() as u32).max(1),
        ((f64::from(height) * scale).round() as u32).max(1),
    )
}

fn still(
    picture: DynamicImage,
    file_name: Option<&str>,
    quality: MediaQuality,
    now_seconds: u64,
) -> Result<Prepared, AttachmentRefusal> {
    let normalized = normalized(picture, quality.image_max_edge_px());
    let encoded = encode_jpeg(&normalized, &quality.image_jpeg_quality_ladder())?;
    if encoded.len() as u64 > MAX_IMAGE_ATTACHMENT_BYTES {
        return Err(AttachmentRefusal::AttachmentTooLarge);
    }
    let (width, height) = normalized.dimensions();
    Ok(Prepared {
        kind: MediaAttachmentKind::Image,
        byte_count: encoded.len() as u64,
        bytes: PreparedBytes::New(encoded),
        file_name: kinds::sanitized_image_file_name(file_name, now_seconds),
        media_type: "image/jpeg".to_owned(),
        dim: Some(format!("{width}x{height}")),
        thumbhash: thumbhash::encoded_string(&normalized),
        duration_seconds: None,
        waveform_samples: Vec::new(),
    })
}

/// Drawn again at most `max_edge` large, over white: the new picture has nothing of the old one but its pixels.
fn normalized(picture: DynamicImage, max_edge: u32) -> RgbaImage {
    let (width, height) = bounded_size(picture.width(), picture.height(), max_edge);
    let rgba = picture.into_rgba8();
    let resized = if (width, height) == rgba.dimensions() {
        rgba
    } else {
        imageops::resize(&rgba, width, height, FilterType::CatmullRom)
    };
    let mut canvas = RgbaImage::from_pixel(width, height, image::Rgba([255, 255, 255, 255]));
    imageops::overlay(&mut canvas, &resized, 0, 0);
    canvas
}

/// The first quality whose JPEG fits; else the smallest one.
fn encode_jpeg(picture: &RgbaImage, ladder: &[f64]) -> Result<Vec<u8>, AttachmentRefusal> {
    let rgb = DynamicImage::ImageRgba8(picture.clone()).into_rgb8();
    let mut last = None;
    for quality in ladder {
        let mut encoded = Vec::new();
        let encoder = JpegEncoder::new_with_quality(&mut encoded, (quality * 100.0).round() as u8);
        if rgb.write_with_encoder(encoder).is_err() {
            continue;
        }
        if encoded.len() as u64 <= MAX_IMAGE_ATTACHMENT_BYTES {
            return Ok(encoded);
        }
        last = Some(encoded);
    }
    last.ok_or(AttachmentRefusal::EncodingFailed)
}

/// Whether the bytes start as a GIF does.
pub fn has_gif_signature(data: &[u8]) -> bool {
    data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a")
}

/// An animated GIF encoded again, or None to treat it as a still picture: it is no GIF, too large, or fails a check.
fn animated_gif(data: &[u8], file_name: Option<&str>, quality: MediaQuality) -> Option<Prepared> {
    if !has_gif_signature(data) || data.len() as u64 > MAX_IMAGE_ATTACHMENT_BYTES || data.len() < 10
    {
        return None;
    }
    // The header has the canvas.
    let width = u32::from(data[6]) | u32::from(data[7]) << 8;
    let height = u32::from(data[8]) | u32::from(data[9]) << 8;
    if !(1..=GIF_MAX_PIXEL_EDGE).contains(&width) || !(1..=GIF_MAX_PIXEL_EDGE).contains(&height) {
        return None;
    }
    let decoder = GifDecoder::new(BufReader::new(Cursor::new(data))).ok()?;
    let mut frames = Vec::new();
    let mut remaining = GIF_MAX_TOTAL_PIXELS;
    for frame in decoder.into_frames() {
        let frame = frame.ok()?;
        let pixels = u64::from(frame.buffer().width()) * u64::from(frame.buffer().height());
        if frames.len() == GIF_MAX_FRAMES || pixels > remaining {
            return None;
        }
        remaining -= pixels;
        frames.push(frame);
    }
    if frames.is_empty() {
        return None;
    }
    let max_edge = quality.image_max_edge_px().min(GIF_MAX_PIXEL_EDGE);
    let (out_width, out_height) = bounded_size(width, height, max_edge);
    let mut encoded = Vec::new();
    let mut first = None;
    {
        let mut encoder = GifEncoder::new(&mut encoded);
        encoder.set_repeat(Repeat::Infinite).ok()?;
        for frame in frames {
            let delay = frame.delay();
            let buffer = frame.into_buffer();
            let resized = if buffer.dimensions() == (out_width, out_height) {
                buffer
            } else {
                imageops::resize(&buffer, out_width, out_height, FilterType::Triangle)
            };
            if first.is_none() {
                first = Some(resized.clone());
            }
            // Only the pixels and the timing go into the new file.
            encoder
                .encode_frame(Frame::from_parts(resized, 0, 0, delay))
                .ok()?;
        }
    }
    if encoded.len() as u64 > MAX_IMAGE_ATTACHMENT_BYTES {
        return None;
    }
    let mut name = kinds::sanitized_file_name(file_name, "animation", "gif");
    if !name.to_lowercase().ends_with(".gif") {
        let stem = name
            .rsplit_once('.')
            .map_or(name.as_str(), |(stem, _)| stem);
        name = format!("{stem}.gif");
    }
    Some(Prepared {
        kind: MediaAttachmentKind::Image,
        byte_count: encoded.len() as u64,
        bytes: PreparedBytes::New(encoded),
        file_name: name,
        media_type: "image/gif".to_owned(),
        dim: Some(format!("{out_width}x{out_height}")),
        thumbhash: first.as_ref().and_then(thumbhash::encoded_string),
        duration_seconds: None,
        waveform_samples: Vec::new(),
    })
}

/// Where prepared copies are written, apart from everything else; MDK copies them into its own store.
pub struct StagingDirectory(pub PathBuf);

/// Copies older than this are left from a process that was stopped: live ones are much younger.
pub const STALE_AGE: Duration = Duration::from_secs(24 * 60 * 60);

impl StagingDirectory {
    /// Writes bytes to a new file only this user can read. Old leftovers are removed first.
    pub fn write(&self, bytes: &[u8]) -> Result<StagedFile, AttachmentRefusal> {
        use std::io::Write;
        std::fs::create_dir_all(&self.0).map_err(|_| AttachmentRefusal::SourceUnavailable)?;
        self.remove_stale(std::time::SystemTime::now());
        let name = format!("{:032x}", rand_name());
        let path = self.0.join(name);
        let mut options = std::fs::OpenOptions::new();
        // A name that exists, a link too, fails.
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let staged = StagedFile(path.clone());
        let mut file = options
            .open(&path)
            .map_err(|_| AttachmentRefusal::SourceUnavailable)?;
        file.write_all(bytes)
            .map_err(|_| AttachmentRefusal::SourceUnavailable)?;
        file.sync_all()
            .map_err(|_| AttachmentRefusal::SourceUnavailable)?;
        Ok(staged)
    }

    /// A new name in the directory for a file another writes, such as the phone's encoder (#1085). Nothing is there yet;
    /// what is written there is removed when the answer is dropped.
    pub fn reserve(&self, extension: &str) -> Result<StagedFile, AttachmentRefusal> {
        std::fs::create_dir_all(&self.0).map_err(|_| AttachmentRefusal::SourceUnavailable)?;
        self.remove_stale(std::time::SystemTime::now());
        let path = self.0.join(format!("{:032x}.{extension}", rand_name()));
        if path.exists() {
            return Err(AttachmentRefusal::SourceUnavailable);
        }
        Ok(StagedFile(path))
    }

    pub fn remove_stale(&self, now: std::time::SystemTime) {
        let Ok(children) = std::fs::read_dir(&self.0) else {
            return;
        };
        for child in children.flatten() {
            let modified = child.metadata().and_then(|meta| meta.modified());
            if let Ok(modified) = modified
                && now
                    .duration_since(modified)
                    .is_ok_and(|age| age > STALE_AGE)
            {
                let _ = std::fs::remove_file(child.path());
            }
        }
    }
}

/// A file of ours, removed when it is dropped: after MDK copied it.
pub struct StagedFile(PathBuf);

impl StagedFile {
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn rand_name() -> u128 {
    use std::hash::{BuildHasher, Hasher};
    let state = std::collections::hash_map::RandomState::new();
    let mut high = state.build_hasher();
    high.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |time| time.as_nanos()),
    );
    let mut low = std::collections::hash_map::RandomState::new().build_hasher();
    low.write_u64(high.finish());
    u128::from(high.finish()) << 64 | u128::from(low.finish())
}

#[cfg(test)]
#[path = "prepare_tests.rs"]
mod tests;
