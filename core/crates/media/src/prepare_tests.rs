// SPDX-License-Identifier: AGPL-3.0-only
//! What an attachment becomes, as White Noise iOS makes it.

use std::io::Cursor;

use image::{
    Delay, DynamicImage, Frame, ImageFormat, Rgba, RgbaImage,
    codecs::gif::{GifEncoder, Repeat},
};

use super::*;

const NOW: u64 = 1_700_000_000;

fn picture(width: u32, height: u32, colour: [u8; 4]) -> RgbaImage {
    RgbaImage::from_pixel(width, height, Rgba(colour))
}

fn encoded(picture: &RgbaImage, format: ImageFormat) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    let image = if format == ImageFormat::Jpeg {
        DynamicImage::ImageRgb8(DynamicImage::ImageRgba8(picture.clone()).into_rgb8())
    } else {
        DynamicImage::ImageRgba8(picture.clone())
    };
    image.write_to(&mut out, format).expect("encode");
    out.into_inner()
}

/// A JPEG with an EXIF block that holds an orientation and a text the user would not want sent.
fn jpeg_with_exif(width: u32, height: u32, orientation: u16) -> Vec<u8> {
    let plain = encoded(
        &picture(width, height, [30, 120, 200, 255]),
        ImageFormat::Jpeg,
    );
    let mut tiff = b"MM\0*\0\0\0\x08".to_vec();
    tiff.extend_from_slice(&2u16.to_be_bytes());
    // Orientation, SHORT, 1.
    tiff.extend_from_slice(&[0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01]);
    tiff.extend_from_slice(&orientation.to_be_bytes());
    tiff.extend_from_slice(&[0, 0]);
    // Artist, ASCII, at the end.
    let secret = b"SECRET-GPS-52.37N\0";
    let offset = 8 + 2 + 12 * 2 + 4;
    tiff.extend_from_slice(&[0x01, 0x3b, 0x00, 0x02]);
    tiff.extend_from_slice(&(secret.len() as u32).to_be_bytes());
    tiff.extend_from_slice(&(offset as u32).to_be_bytes());
    tiff.extend_from_slice(&0u32.to_be_bytes());
    tiff.extend_from_slice(secret);
    let mut app1 = b"Exif\0\0".to_vec();
    app1.extend_from_slice(&tiff);
    let mut out = plain[..2].to_vec();
    out.extend_from_slice(&[0xFF, 0xE1]);
    out.extend_from_slice(&((app1.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(&app1);
    out.extend_from_slice(&plain[2..]);
    out
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

fn described(file_name: Option<&str>, media_type: Option<&str>) -> Described {
    Described {
        file_name: file_name.map(str::to_owned),
        media_type: media_type.map(str::to_owned),
        ..Described::default()
    }
}

fn new_bytes(prepared: &Prepared) -> &[u8] {
    match &prepared.bytes {
        PreparedBytes::New(bytes) => bytes,
        PreparedBytes::Source => panic!("the source was kept"),
    }
}

#[test]
fn a_photo_loses_its_metadata_and_is_turned_upright() {
    let source = jpeg_with_exif(40, 20, 6);
    assert!(contains(&source, b"SECRET-GPS"));
    let prepared = prepare(
        Source::Bytes(&source),
        &described(Some("IMG 0001.jpeg"), Some("image/jpeg")),
        NOW,
    )
    .expect("prepared");
    let bytes = new_bytes(&prepared);
    assert!(!contains(bytes, b"SECRET-GPS"));
    assert!(!contains(bytes, b"Exif"));
    assert_eq!(
        image::guess_format(bytes).expect("a format"),
        ImageFormat::Jpeg
    );
    assert_eq!(prepared.media_type, "image/jpeg");
    // Rotated a quarter: 20 wide, 40 high.
    assert_eq!(prepared.dim.as_deref(), Some("20x40"));
    assert_eq!(prepared.file_name, "IMG-0001.jpeg");
    assert_eq!(prepared.byte_count, bytes.len() as u64);
    assert!(
        prepared
            .thumbhash
            .as_deref()
            .is_some_and(|hash| thumbhash::decoded_image(hash).is_some())
    );
    assert_eq!(prepared.kind, MediaAttachmentKind::Image);
}

#[test]
fn a_large_photo_is_made_smaller_by_the_quality_and_a_small_one_is_not_enlarged() {
    let large = encoded(&picture(2200, 1100, [200, 200, 0, 255]), ImageFormat::Png);
    let standard =
        prepare(Source::Bytes(&large), &described(Some("a.png"), None), NOW).expect("standard");
    assert_eq!(standard.dim.as_deref(), Some("2048x1024"));
    assert_eq!(standard.file_name, "a.png.jpg");
    let high = Described {
        quality: MediaQuality::High,
        ..described(Some("a.png"), None)
    };
    let kept = prepare(Source::Bytes(&large), &high, NOW).expect("high");
    assert_eq!(kept.dim.as_deref(), Some("2200x1100"));
    let wide = encoded(&picture(4400, 20, [200, 200, 0, 255]), ImageFormat::Png);
    let high = prepare(Source::Bytes(&wide), &high, NOW).expect("high");
    assert_eq!(high.dim.as_deref(), Some("4096x19"));
    let small = encoded(&picture(30, 10, [0, 0, 0, 255]), ImageFormat::Png);
    let small = prepare(
        Source::Bytes(&small),
        &described(None, Some("image/png")),
        NOW,
    )
    .expect("small");
    assert_eq!(small.dim.as_deref(), Some("30x10"));
    assert_eq!(small.file_name, format!("photo-{NOW}.jpg"));
}

#[test]
fn transparency_is_drawn_over_white() {
    let clear = encoded(&picture(8, 8, [0, 0, 0, 0]), ImageFormat::Png);
    let prepared = prepare(
        Source::Bytes(&clear),
        &described(Some("c.png"), Some("image/png")),
        NOW,
    )
    .expect("prepared");
    let decoded = image::load_from_memory(new_bytes(&prepared))
        .expect("decodes")
        .into_rgb8();
    let pixel = decoded.get_pixel(4, 4);
    assert!(pixel.0.iter().all(|channel| *channel > 245), "{pixel:?}");
}

#[test]
fn bounded_sizes_keep_the_shape() {
    assert_eq!(bounded_size(4000, 3000, 2048), (2048, 1536));
    assert_eq!(bounded_size(3000, 4000, 2048), (1536, 2048));
    assert_eq!(bounded_size(100, 50, 2048), (100, 50));
    assert_eq!(bounded_size(10_000, 1, 2048), (2048, 1));
}

#[test]
fn an_animated_gif_stays_animated_with_its_frames_only() {
    let mut gif = Vec::new();
    {
        let mut encoder = GifEncoder::new(&mut gif);
        encoder.set_repeat(Repeat::Infinite).expect("repeat");
        for colour in [[255, 0, 0, 255], [0, 0, 255, 255]] {
            let frame = Frame::from_parts(
                picture(12, 6, colour),
                0,
                0,
                Delay::from_numer_denom_ms(100, 1),
            );
            encoder.encode_frame(frame).expect("frame");
        }
    }
    let prepared = prepare(
        Source::Bytes(&gif),
        &described(Some("party.webp"), None),
        NOW,
    )
    .expect("prepared");
    assert_eq!(prepared.media_type, "image/gif");
    assert_eq!(prepared.file_name, "party.gif");
    assert_eq!(prepared.dim.as_deref(), Some("12x6"));
    assert!(prepared.thumbhash.is_some());
    let decoder =
        image::codecs::gif::GifDecoder::new(Cursor::new(new_bytes(&prepared))).expect("a gif");
    assert_eq!(decoder.into_frames().count(), 2);
}

#[test]
fn a_file_that_is_no_gif_inside_is_a_still_picture() {
    let mut fake = b"GIF89a".to_vec();
    fake.extend_from_slice(&[0; 20]);
    assert!(has_gif_signature(&fake));
    let refused = prepare(
        Source::Bytes(&fake),
        &described(Some("x.gif"), Some("image/gif")),
        NOW,
    );
    assert_eq!(refused, Err(AttachmentRefusal::UnsupportedImage));
}

#[test]
fn pictures_that_cannot_be_used_are_refused() {
    let broken = prepare(
        Source::Bytes(b"not a picture"),
        &described(Some("x.png"), Some("image/png")),
        NOW,
    );
    assert_eq!(broken, Err(AttachmentRefusal::UnsupportedImage));
    let svg = prepare(
        Source::Bytes(b"<svg/>"),
        &described(Some("x.svg"), Some("image/svg+xml")),
        NOW,
    );
    assert_eq!(svg, Err(AttachmentRefusal::UnsupportedAttachment));
    let dir = tempfile::tempdir().expect("dir");
    let path = dir.path().join("huge.jpg");
    std::fs::File::create(&path)
        .and_then(|file| file.set_len(MAX_IMAGE_SOURCE_BYTES + 1))
        .expect("a sparse file");
    let huge = prepare(
        Source::File(&path),
        &described(Some("huge.jpg"), Some("image/jpeg")),
        NOW,
    );
    assert_eq!(huge, Err(AttachmentRefusal::AttachmentTooLarge));
}

#[test]
fn a_video_over_the_sending_limit_is_refused() {
    let dir = tempfile::tempdir().expect("dir");
    let path = dir.path().join("long.mov");
    let file = std::fs::File::create(&path).expect("create");
    file.set_len(super::super::limits::MAX_VIDEO_SEND_BYTES + 1)
        .expect("a sparse file");
    let too_large = prepare(
        Source::File(&path),
        &described(Some("long.mov"), Some("video/quicktime")),
        NOW,
    );
    assert_eq!(too_large, Err(AttachmentRefusal::AttachmentTooLarge));
    file.set_len(super::super::limits::MAX_VIDEO_SEND_BYTES)
        .expect("a sparse file");
    let at_the_limit = prepare(
        Source::File(&path),
        &described(Some("long.mov"), Some("video/quicktime")),
        NOW,
    )
    .expect("a video at the limit");
    assert_eq!(at_the_limit.kind, MediaAttachmentKind::Video);
}

#[test]
fn bytes_without_a_type_that_are_a_picture_are_re_encoded() {
    let png = encoded(&picture(10, 10, [1, 2, 3, 255]), ImageFormat::Png);
    let prepared = prepare(Source::Bytes(&png), &described(None, None), NOW).expect("prepared");
    assert_eq!(prepared.media_type, "image/jpeg");
}

#[test]
fn videos_and_documents_go_as_they_are_when_their_type_is_supported() {
    let dir = tempfile::tempdir().expect("dir");
    let path = dir.path().join("clip.mov");
    std::fs::write(&path, b"moov").expect("write");
    let video =
        prepare(Source::File(&path), &described(Some("clip.mov"), None), NOW).expect("video");
    assert_eq!(video.bytes, PreparedBytes::Source);
    assert_eq!(video.media_type, "video/quicktime");
    assert_eq!(video.kind, MediaAttachmentKind::Video);
    assert_eq!(video.byte_count, 4);
    // No track header: no size, as White Noise sends a video AVFoundation cannot read.
    assert_eq!(video.dim, None);
    let webm = prepare(
        Source::File(&path),
        &described(Some("clip.webm"), Some("video/webm")),
        NOW,
    );
    assert_eq!(webm, Err(AttachmentRefusal::UnsupportedAttachment));

    let pdf = prepare(
        Source::Bytes(b"%PDF-1.7"),
        &described(Some("My Doc.pdf"), None),
        NOW,
    )
    .expect("pdf");
    assert_eq!(
        (pdf.media_type.as_str(), pdf.file_name.as_str()),
        ("application/pdf", "My-Doc.pdf")
    );
    assert_eq!(pdf.kind, MediaAttachmentKind::Document);
    let yaml = prepare(
        Source::Bytes(b"a: 1"),
        &described(None, Some("text/x-yaml")),
        NOW,
    )
    .expect("yaml");
    assert_eq!(yaml.media_type, "application/yaml");
    assert_eq!(yaml.file_name, format!("attachment-{NOW}.yaml"));
    let exe = prepare(
        Source::Bytes(b"MZ"),
        &described(Some("setup.exe"), None),
        NOW,
    );
    assert_eq!(exe, Err(AttachmentRefusal::UnsupportedAttachment));
}

#[test]
fn a_video_carries_its_size_as_shown() {
    use super::super::video_dim::sample::{QUARTER_TURN, UPRIGHT, video};
    let dir = tempfile::tempdir().expect("dir");
    // Recorded upright on a phone: stored 1920 by 1080, turned a quarter.
    let path = dir.path().join("IMG_0001.MOV");
    let upright = video(0, QUARTER_TURN, 1920, 1080);
    std::fs::write(&path, &upright).expect("write");
    let picked = prepare(
        Source::File(&path),
        &described(Some("IMG_0001.MOV"), None),
        NOW,
    )
    .expect("video");
    assert_eq!(picked.kind, MediaAttachmentKind::Video);
    assert_eq!(picked.bytes, PreparedBytes::Source);
    assert_eq!(picked.byte_count, upright.len() as u64);
    assert_eq!(picked.dim.as_deref(), Some("1080x1920"));
    assert_eq!(picked.thumbhash, None);

    let dropped = video(1, UPRIGHT, 640, 360);
    let pasted = prepare(
        Source::Bytes(&dropped),
        &described(None, Some("video/mp4")),
        NOW,
    )
    .expect("video");
    assert_eq!(pasted.dim.as_deref(), Some("640x360"));
    assert_eq!(pasted.file_name, format!("attachment-{NOW}.mp4"));

    // A sound file in the same container has no video track, and no size.
    let sound = prepare(
        Source::Bytes(&dropped),
        &described(Some("song.m4a"), Some("audio/x-m4a")),
        NOW,
    )
    .expect("sound");
    assert_eq!(sound.dim, None);
}

#[test]
fn sound_has_a_waveform_and_a_length() {
    let levels = Described {
        duration_seconds: Some(3.5),
        waveform_samples: vec![0.5; 72],
        ..described(None, Some("audio/mpeg"))
    };
    let song = prepare(Source::Bytes(b"ID3"), &levels, NOW).expect("audio");
    assert_eq!(song.file_name, format!("audio-{NOW}.mp3"));
    assert_eq!(song.duration_seconds, Some(3.5));
    assert_eq!(song.waveform_samples, vec![0.5; 36]);
    let unmeasured =
        prepare(Source::Bytes(b"ID3"), &described(Some("a.mp3"), None), NOW).expect("audio");
    assert_eq!(unmeasured.waveform_samples, waveform::fallback(36));
    assert_eq!(unmeasured.duration_seconds, None);
    let ogg = prepare(
        Source::Bytes(b"OggS"),
        &described(Some("a.ogg"), Some("audio/ogg")),
        NOW,
    );
    assert_eq!(ogg, Err(AttachmentRefusal::UnsupportedAttachment));
}

#[test]
fn a_voice_note_is_named_and_measured() {
    let recording = Described {
        voice: true,
        duration_seconds: Some(f64::NAN),
        waveform_samples: vec![0.2, 2.0],
        ..described(None, None)
    };
    let note = prepare(Source::Bytes(b"...."), &recording, NOW).expect("voice");
    assert_eq!(note.file_name, format!("voice-{NOW}.m4a"));
    assert_eq!(note.media_type, "audio/mp4");
    assert_eq!(
        note.duration_seconds, None,
        "a length that is no number is left out"
    );
    assert_eq!(note.waveform_samples.len(), 36);
    assert!(
        note.waveform_samples
            .iter()
            .all(|height| (0.08..=1.0).contains(height))
    );
    let webm = Described {
        media_type: Some("audio/webm;codecs=opus".to_owned()),
        ..recording
    };
    let note = prepare(Source::Bytes(b"...."), &webm, NOW).expect("voice");
    assert_eq!(
        (note.media_type.as_str(), note.file_name.as_str()),
        ("audio/webm", "voice-1700000000.webm")
    );
}

#[cfg(unix)]
#[test]
fn a_link_or_a_missing_file_is_no_source() {
    let dir = tempfile::tempdir().expect("dir");
    let target = dir.path().join("real.pdf");
    std::fs::write(&target, b"%PDF").expect("write");
    let link = dir.path().join("link.pdf");
    std::os::unix::fs::symlink(&target, &link).expect("link");
    let linked = prepare(Source::File(&link), &described(Some("link.pdf"), None), NOW);
    assert_eq!(linked, Err(AttachmentRefusal::SourceUnavailable));
    let missing = prepare(
        Source::File(&dir.path().join("gone.pdf")),
        &described(Some("gone.pdf"), None),
        NOW,
    );
    assert_eq!(missing, Err(AttachmentRefusal::SourceUnavailable));
}

#[cfg(unix)]
#[test]
fn copies_are_private_and_go_away() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().expect("dir");
    let staging = StagingDirectory(dir.path().join("MediaUploads"));
    let staged = staging.write(b"bytes").expect("written");
    let path = staged.path().to_owned();
    let mode = std::fs::metadata(&path)
        .expect("there")
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    assert_eq!(std::fs::read(&path).expect("read"), b"bytes");
    let other = staging.write(b"more").expect("written");
    assert_ne!(other.path(), path.as_path());
    drop(staged);
    assert!(!path.exists());
    // What is older than a day is a leftover.
    let later = std::time::SystemTime::now() + STALE_AGE + Duration::from_secs(60);
    staging.remove_stale(later);
    assert!(!other.path().exists());
}
