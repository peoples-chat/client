// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift (MediaVideoMetadata.dimensions
// and MediaVideoDimensionPolicy)
//! A video's `dim`, as White Noise sends it: the first video track's size turned by its transform, `WxH` in whole pixels.
//! White Noise asks AVFoundation for the track's `naturalSize` and `preferredTransform`; here both are read from the
//! MP4 or QuickTime file itself: the track header (`moov/trak/tkhd`) holds the size and the matrix, and the handler
//! (`trak/mdia/hdlr`) says whether the track is video. Nothing is decoded and only the boxes on the way are read.

use std::io::{Read, Seek, SeekFrom};

/// White Noise's `maximumPixelDimension`: a side larger than this is no dimension.
pub const MAX_PIXEL_DIMENSION: f64 = 32_768.0;
/// The movie box is read whole; a real one is far smaller than this.
const MAX_MOVIE_BOX_BYTES: u64 = 64 * 1024 * 1024;
/// Top-level boxes looked at before giving up.
const MAX_TOP_LEVEL_BOXES: usize = 1024;

/// `WxH` of the first video track, or None when the file has none or it cannot be read.
pub fn dimensions(reader: &mut (impl Read + Seek)) -> Option<String> {
    let movie = movie_box(reader)?;
    let (width, height) = children(&movie)
        .filter(|(kind, _)| kind == b"trak")
        .find_map(|(_, track)| video_track_size(track))?;
    Some(format!(
        "{}x{}",
        integer_dimension(width)?,
        integer_dimension(height)?
    ))
}

/// White Noise's `MediaVideoDimensionPolicy.integerDimension`: the side without its sign, rounded, from 1 to 32 768.
pub fn integer_dimension(value: f64) -> Option<u32> {
    if !value.is_finite() {
        return None;
    }
    let rounded = value.abs().round();
    (1.0..=MAX_PIXEL_DIMENSION)
        .contains(&rounded)
        .then_some(rounded as u32)
}

/// The contents of the top-level `moov` box.
fn movie_box(reader: &mut (impl Read + Seek)) -> Option<Vec<u8>> {
    let end = reader.seek(SeekFrom::End(0)).ok()?;
    let mut at = reader.seek(SeekFrom::Start(0)).ok()?;
    for _ in 0..MAX_TOP_LEVEL_BOXES {
        if end.checked_sub(at)? < 8 {
            return None;
        }
        let mut header = [0u8; 16];
        reader.read_exact(&mut header[..8]).ok()?;
        let mut size = u64::from(u32::from_be_bytes(header[..4].try_into().ok()?));
        let mut header_len = 8;
        if size == 1 {
            reader.read_exact(&mut header[8..]).ok()?;
            size = u64::from_be_bytes(header[8..].try_into().ok()?);
            header_len = 16;
        } else if size == 0 {
            size = end - at;
        }
        if size < header_len || size > end - at {
            return None;
        }
        if &header[4..8] == b"moov" {
            let length = size - header_len;
            if length > MAX_MOVIE_BOX_BYTES {
                return None;
            }
            let mut movie = vec![0; usize::try_from(length).ok()?];
            reader.read_exact(&mut movie).ok()?;
            return Some(movie);
        }
        at = reader.seek(SeekFrom::Start(at + size)).ok()?;
    }
    None
}

/// The boxes in a box's contents, by type, as far as they are whole.
fn children(contents: &[u8]) -> impl Iterator<Item = ([u8; 4], &[u8])> {
    let mut rest = contents;
    std::iter::from_fn(move || {
        let size = u64::from(u32::from_be_bytes(rest.get(..4)?.try_into().ok()?));
        let kind: [u8; 4] = rest.get(4..8)?.try_into().ok()?;
        let (size, header) = match size {
            0 => (rest.len() as u64, 8),
            1 => (u64::from_be_bytes(rest.get(8..16)?.try_into().ok()?), 16),
            size => (size, 8),
        };
        let size = usize::try_from(size).ok()?;
        if size < header || size > rest.len() {
            return None;
        }
        let body = &rest[header..size];
        rest = &rest[size..];
        Some((kind, body))
    })
}

fn child<'a>(contents: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    children(contents).find_map(|(found, body)| (&found == kind).then_some(body))
}

/// The size a video track is shown at: its header's size turned by its matrix, as `CGSize.applying` does.
fn video_track_size(track: &[u8]) -> Option<(f64, f64)> {
    let handler = child(child(track, b"mdia")?, b"hdlr")?;
    // Version and flags, then pre_defined, then the handler type.
    if handler.get(8..12)? != b"vide" {
        return None;
    }
    let header = child(track, b"tkhd")?;
    // Version 1 has 64-bit times.
    let matrix_at = match header.first()? {
        0 => 40,
        1 => 52,
        _ => return None,
    };
    let fixed = |at: usize| -> Option<f64> {
        let raw = i32::from_be_bytes(header.get(at..at + 4)?.try_into().ok()?);
        Some(f64::from(raw) / 65_536.0)
    };
    // The matrix is a b u / c d v / x y w; a, b, c and d are 16.16.
    let (a, b, c, d) = (
        fixed(matrix_at)?,
        fixed(matrix_at + 4)?,
        fixed(matrix_at + 12)?,
        fixed(matrix_at + 16)?,
    );
    let width = f64::from(u32::from_be_bytes(
        header
            .get(matrix_at + 36..matrix_at + 40)?
            .try_into()
            .ok()?,
    )) / 65_536.0;
    let height = f64::from(u32::from_be_bytes(
        header
            .get(matrix_at + 40..matrix_at + 44)?
            .try_into()
            .ok()?,
    )) / 65_536.0;
    Some((a * width + c * height, b * width + d * height))
}

/// Small MP4 and QuickTime files made by the tests, here and in the app (the feature `test-support`).
#[cfg(any(test, feature = "test-support"))]
pub mod sample {
    /// The identity matrix, and a quarter turn as a phone held upright records.
    pub const UPRIGHT: [i32; 4] = [0x0001_0000, 0, 0, 0x0001_0000];
    pub const QUARTER_TURN: [i32; 4] = [0, 0x0001_0000, -0x0001_0000, 0];

    pub fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut out = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out
    }

    /// A track header of version 0 or 1, with a matrix and a size in whole pixels.
    pub fn track_header(version: u8, matrix: [i32; 4], width: u32, height: u32) -> Vec<u8> {
        let mut body = vec![version, 0, 0, 3];
        // Times, track id, reserved, duration.
        body.extend(std::iter::repeat_n(0, if version == 1 { 32 } else { 20 }));
        // Reserved, layer, alternate group, volume, reserved.
        body.extend([0; 16]);
        let [a, b, c, d] = matrix;
        for value in [a, b, 0, c, d, 0, 0, 0, 0x4000_0000] {
            body.extend(value.to_be_bytes());
        }
        body.extend((width << 16).to_be_bytes());
        body.extend((height << 16).to_be_bytes());
        boxed(b"tkhd", &body)
    }

    pub fn track(handler: &[u8; 4], header: Vec<u8>) -> Vec<u8> {
        let mut hdlr = vec![0; 8];
        hdlr.extend_from_slice(handler);
        hdlr.extend([0; 12]);
        hdlr.extend(b"Handler\0");
        let mut mdia = boxed(b"mdhd", &[0; 24]);
        mdia.extend(boxed(b"hdlr", &hdlr));
        mdia.extend(boxed(b"minf", &[]));
        let mut trak = header;
        trak.extend(boxed(b"mdia", &mdia));
        boxed(b"trak", &trak)
    }

    /// A file with a sound track first and then a video track, and its media data before the movie box in a box with
    /// a 64-bit size, as cameras write it.
    pub fn video(version: u8, matrix: [i32; 4], width: u32, height: u32) -> Vec<u8> {
        let mut out = boxed(b"ftyp", b"isom\0\0\x02\0isomiso2mp41");
        let media = vec![0x55; 4096];
        out.extend(1u32.to_be_bytes());
        out.extend(b"mdat");
        out.extend((media.len() as u64 + 16).to_be_bytes());
        out.extend(&media);
        let mut moov = boxed(b"mvhd", &[0; 100]);
        moov.extend(track(b"soun", track_header(0, UPRIGHT, 0, 0)));
        moov.extend(track(b"vide", track_header(version, matrix, width, height)));
        out.extend(boxed(b"moov", &moov));
        out
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::{sample::*, *};

    fn dim(bytes: &[u8]) -> Option<String> {
        dimensions(&mut Cursor::new(bytes))
    }

    #[test]
    fn the_first_video_track_gives_its_size() {
        assert_eq!(
            dim(&video(0, UPRIGHT, 1920, 1080)).as_deref(),
            Some("1920x1080")
        );
        assert_eq!(
            dim(&video(1, UPRIGHT, 640, 360)).as_deref(),
            Some("640x360")
        );
    }

    #[test]
    fn a_turned_video_gives_its_size_as_shown() {
        assert_eq!(
            dim(&video(0, QUARTER_TURN, 1920, 1080)).as_deref(),
            Some("1080x1920")
        );
        let half_turn = [-0x0001_0000, 0, 0, -0x0001_0000];
        assert_eq!(
            dim(&video(0, half_turn, 1280, 720)).as_deref(),
            Some("1280x720")
        );
    }

    #[test]
    fn the_movie_box_may_come_first() {
        let mut moov = boxed(b"mvhd", &[0; 100]);
        moov.extend(track(b"vide", track_header(0, UPRIGHT, 320, 240)));
        let mut file = boxed(b"ftyp", b"qt  \0\0\0\0qt  ");
        file.extend(boxed(b"moov", &moov));
        // The media data runs to the end of the file.
        file.extend(0u32.to_be_bytes());
        file.extend(b"mdat");
        file.extend([0; 64]);
        assert_eq!(dim(&file).as_deref(), Some("320x240"));
    }

    #[test]
    fn sides_follow_white_noise_bounds() {
        assert_eq!(integer_dimension(0.4), None);
        assert_eq!(integer_dimension(0.5), Some(1));
        assert_eq!(integer_dimension(-719.6), Some(720));
        assert_eq!(integer_dimension(32_768.0), Some(32_768));
        assert_eq!(integer_dimension(32_768.6), None);
        assert_eq!(integer_dimension(f64::NAN), None);
        assert_eq!(integer_dimension(f64::INFINITY), None);
        // A track without a size, or one side out of bounds, gives no dimension at all.
        assert_eq!(dim(&video(0, UPRIGHT, 0, 0)), None);
        assert_eq!(dim(&video(0, UPRIGHT, 40_000, 100)), None);
    }

    #[test]
    fn files_without_a_video_track_give_nothing() {
        assert_eq!(dim(b""), None);
        assert_eq!(dim(b"moov"), None);
        let mut sound_only = boxed(b"ftyp", b"M4A \0\0\0\0");
        sound_only.extend(boxed(
            b"moov",
            &track(b"soun", track_header(0, UPRIGHT, 0, 0)),
        ));
        assert_eq!(dim(&sound_only), None);
        // A box larger than the file, or cut off inside the track header.
        let mut lying = video(0, UPRIGHT, 640, 480);
        let at = lying.len() - 4;
        lying.truncate(at);
        assert_eq!(dim(&lying), None);
        let mut huge = 0xFFFF_FFF0u32.to_be_bytes().to_vec();
        huge.extend(b"moov");
        assert_eq!(dim(&huge), None);
    }
}
