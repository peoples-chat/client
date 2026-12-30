// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-ios/Conversation/: GIFPlaybackAdmission.swift, AttachmentGIF.swift
// (source: the limits of an attached GIF) and GiphySearchClient.swift (maximumMediaBytes)
//! Which GIFs may play. A GIF's size in bytes says nothing of the work its frames make, so its blocks are read first:
//! nothing is drawn here.

const MAX_EDGE: u32 = 4096;
const MAX_FRAMES: u32 = 1000;
const MAX_CANVAS_PIXELS: u64 = 4 * 1024 * 1024;
const MAX_PIXELS_ACROSS_FRAMES: u64 = 32 * 1024 * 1024;

/// Of a GIF at GIPHY.
pub const MAX_REMOTE_GIF_BYTES: usize = 5 * 1024 * 1024;
/// Of one that is attached.
pub const MAX_ATTACHED_GIF_BYTES: usize = 10 * 1024 * 1024;

/// What the blocks of a GIF say of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GifShape {
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    /// What the frames draw, which can be less than the canvas each.
    pub frame_pixels: u64,
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn byte(&mut self) -> Option<u8> {
        let byte = *self.bytes.get(self.at)?;
        self.at += 1;
        Some(byte)
    }

    fn word(&mut self) -> Option<u32> {
        let low = self.byte()?;
        let high = self.byte()?;
        Some(u32::from(low) | (u32::from(high) << 8))
    }

    fn skip(&mut self, count: usize) -> Option<()> {
        if count > self.bytes.len() - self.at {
            return None;
        }
        self.at += count;
        Some(())
    }

    /// The colour table that `flags` announce, if any.
    fn colours(&mut self, flags: u8) -> Option<()> {
        if flags & 0x80 == 0 {
            return Some(());
        }
        self.skip(3 * (1 << ((flags & 7) + 1)))
    }

    /// Data blocks up to the empty one that ends them.
    fn blocks(&mut self) -> Option<()> {
        loop {
            match self.byte()? {
                0 => return Some(()),
                length => self.skip(usize::from(length))?,
            }
        }
    }

    fn ended(&self) -> bool {
        self.at == self.bytes.len()
    }
}

fn edge(value: u32) -> Option<u32> {
    (1..=MAX_EDGE).contains(&value).then_some(value)
}

/// Walks the blocks. None for what is no whole GIF. `strict` takes only blocks that draw as expected, and nothing after
/// the end.
pub fn read_gif(bytes: &[u8], strict: bool) -> Option<GifShape> {
    if !(bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return None;
    }
    let mut reader = Reader { bytes, at: 6 };
    let width = edge(reader.word()?)?;
    let height = edge(reader.word()?)?;
    let flags = reader.byte()?;
    reader.skip(2)?;
    reader.colours(flags)?;

    let mut frames = 0;
    let mut frame_pixels = 0;
    loop {
        match reader.byte()? {
            0x3b => {
                let whole = !strict || reader.ended();
                return whole.then_some(GifShape {
                    width,
                    height,
                    frames,
                    frame_pixels,
                });
            }
            0x21 => {
                let label = reader.byte()?;
                match (strict, label) {
                    // How a frame is shown: four bytes, and the end.
                    (true, 0xf9) => {
                        if reader.byte()? != 4 {
                            return None;
                        }
                        reader.skip(4)?;
                        if reader.byte()? != 0 {
                            return None;
                        }
                    }
                    // An application's: eleven bytes of its name, then its blocks.
                    (true, 0xff) => {
                        if reader.byte()? != 11 {
                            return None;
                        }
                        reader.skip(11)?;
                        reader.blocks()?;
                    }
                    // A comment.
                    (true, 0xfe) | (false, _) => reader.blocks()?,
                    (true, _) => return None,
                }
            }
            0x2c => {
                let left = reader.word()?;
                let top = reader.word()?;
                let frame_width = edge(reader.word()?)?;
                let frame_height = edge(reader.word()?)?;
                let frame_flags = reader.byte()?;
                let outside = left + frame_width > width || top + frame_height > height;
                if strict && (outside || frame_flags & 0x18 != 0) {
                    return None;
                }
                reader.colours(frame_flags)?;
                if !(2..=8).contains(&reader.byte()?) {
                    return None;
                }
                frames += 1;
                frame_pixels += u64::from(frame_width) * u64::from(frame_height);
                if frames > MAX_FRAMES || frame_pixels > MAX_PIXELS_ACROSS_FRAMES {
                    return None;
                }
                reader.blocks()?;
            }
            _ => return None,
        }
    }
}

/// Every frame may fill the canvas.
fn bounded(gif: &GifShape) -> bool {
    gif.frames >= 1
        && u64::from(gif.width) * u64::from(gif.height)
            <= MAX_PIXELS_ACROSS_FRAMES / u64::from(gif.frames)
}

/// Whether an attached GIF plays. One frame is a picture.
pub fn attached_gif_plays(bytes: &[u8]) -> bool {
    bytes.len() <= MAX_ATTACHED_GIF_BYTES
        && read_gif(bytes, false).is_some_and(|gif| bounded(&gif) && gif.frames > 1)
}

/// A GIF at GIPHY. None when it may not be shown at all.
pub fn admit_remote_gif(bytes: &[u8]) -> Option<GifShape> {
    if bytes.len() < 14 || bytes.len() > MAX_REMOTE_GIF_BYTES {
        return None;
    }
    read_gif(bytes, true).filter(|gif| {
        gif.frames > 1
            && u64::from(gif.width) * u64::from(gif.height) <= MAX_CANVAS_PIXELS
            && bounded(gif)
    })
}

/// A bar that goes from the left to the right, again and again: a GIF for tests, which every decoder reads.
#[cfg(any(test, feature = "test-support"))]
pub fn sample(width: u16, height: u16, frames: u16) -> Vec<u8> {
    let mut gif = b"GIF89a".to_vec();
    gif.extend(width.to_le_bytes());
    gif.extend(height.to_le_bytes());
    gif.extend([0xf6, 0, 0]);
    // Of 128 colours only two are used, so that each pixel is a byte as long as the table is started again in time.
    for index in 0..128 {
        gif.extend(if index == 1 {
            [0xd4, 0xa5, 0x3a]
        } else {
            [0x3a, 0x66, 0x47]
        });
    }
    gif.extend([0x21, 0xff, 11]);
    gif.extend(b"NETSCAPE2.0");
    gif.extend([3, 1, 0, 0, 0]);
    let (wide, high, count) = (usize::from(width), usize::from(height), usize::from(frames));
    for frame in 0..count {
        gif.extend([0x21, 0xf9, 4, 0, 25, 0, 0, 0]);
        gif.extend([0x2c, 0, 0, 0, 0]);
        gif.extend(width.to_le_bytes());
        gif.extend(height.to_le_bytes());
        gif.extend([0, 7]);
        let mut codes = Vec::new();
        for at in 0..wide * high {
            if at % 100 == 0 {
                codes.push(128);
            }
            codes.push(u8::from((at % wide) * count / wide == frame));
        }
        codes.push(129);
        for block in codes.chunks(255) {
            gif.push(block.len() as u8);
            gif.extend(block);
        }
        gif.push(0);
    }
    gif.push(0x3b);
    gif
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usual() -> Vec<u8> {
        sample(64, 36, 4)
    }

    /// One frame of a size, with nothing to draw: enough for the walk, which reads no pixels.
    fn frame(width: u16, height: u16) -> Vec<u8> {
        let mut frame = vec![0x2c, 0, 0, 0, 0];
        frame.extend(width.to_le_bytes());
        frame.extend(height.to_le_bytes());
        frame.extend([0, 2, 0]);
        frame
    }

    fn of(width: u16, height: u16, frames: &[Vec<u8>]) -> Vec<u8> {
        let mut gif = b"GIF89a".to_vec();
        gif.extend(width.to_le_bytes());
        gif.extend(height.to_le_bytes());
        gif.extend([0, 0, 0]);
        gif.extend(frames.concat());
        gif.push(0x3b);
        gif
    }

    #[test]
    fn the_blocks_say_how_large_a_gif_is_and_how_many_frames_it_has() {
        let shape = GifShape {
            width: 64,
            height: 36,
            frames: 4,
            frame_pixels: 4 * 64 * 36,
        };
        assert_eq!(read_gif(&usual(), true), Some(shape));
        assert_eq!(read_gif(b"GIF89a", false), None);
        assert_eq!(read_gif(&[1, 2, 3], false), None);
        assert_eq!(
            read_gif(b"PNG89a\x01\x00\x01\x00\x00\x00\x00;", false),
            None
        );
    }

    #[test]
    fn an_attached_gif_plays_when_it_moves_and_is_whole() {
        assert!(attached_gif_plays(&usual()));
        assert!(!attached_gif_plays(&sample(16, 16, 1)), "a picture");
        assert!(!attached_gif_plays(&usual()[..900]), "cut off");
        let mut long = usual();
        long.resize(MAX_ATTACHED_GIF_BYTES + 1, 0);
        assert!(!attached_gif_plays(&long), "too many bytes");
    }

    #[test]
    fn a_gif_at_giphy_is_taken_only_as_it_is_expected() {
        let gif = usual();
        assert_eq!(admit_remote_gif(&gif).map(|shape| shape.frames), Some(4));
        let mut more = gif.clone();
        more.push(0);
        assert_eq!(admit_remote_gif(&more), None, "something after the end");
        assert!(attached_gif_plays(&more), "an attached one may have it");
        assert_eq!(admit_remote_gif(&sample(16, 16, 1)), None, "a picture");
        assert_eq!(admit_remote_gif(&gif[..13]), None);
        let mut long = gif;
        long.resize(MAX_REMOTE_GIF_BYTES + 1, 0);
        assert_eq!(admit_remote_gif(&long), None, "too many bytes");
    }

    #[test]
    fn a_strict_reading_takes_no_frame_outside_the_canvas_and_no_unknown_block() {
        let outside = of(8, 8, &[frame(8, 8), frame(9, 8)]);
        assert!(read_gif(&outside, false).is_some());
        assert_eq!(read_gif(&outside, true), None);
        // A plain text extension.
        let unknown = of(8, 8, &[vec![0x21, 0x01, 0], frame(8, 8)]);
        assert!(read_gif(&unknown, false).is_some());
        assert_eq!(read_gif(&unknown, true), None);
        let mut interlaced = frame(8, 8);
        interlaced[9] = 0x40;
        assert!(read_gif(&of(8, 8, &[interlaced]), true).is_some());
        let mut reserved = frame(8, 8);
        reserved[9] = 0x08;
        assert_eq!(read_gif(&of(8, 8, &[reserved]), true), None);
    }

    #[test]
    fn the_work_of_the_frames_is_bounded() {
        assert_eq!(read_gif(&of(4097, 8, &[frame(8, 8)]), false), None);
        assert_eq!(read_gif(&of(8, 8, &[frame(8, 0)]), false), None);
        let many: Vec<_> = (0..=MAX_FRAMES).map(|_| frame(1, 1)).collect();
        assert_eq!(read_gif(&of(8, 8, &many), false), None, "too many frames");
        assert!(read_gif(&of(8, 8, &many[1..]), false).is_some());
        // 4096 × 4096 twice is as much as all frames together may draw; a third is too much.
        let large = |count: usize| of(4096, 4096, &vec![frame(4096, 4096); count]);
        assert!(read_gif(&large(2), false).is_some());
        assert_eq!(read_gif(&large(3), false), None);
        // What two frames may draw, each could not fill the canvas with: it does not play.
        assert!(!attached_gif_plays(&of(
            4096,
            4096,
            &[frame(1, 1), frame(1, 1), frame(1, 1)]
        )));
        assert!(attached_gif_plays(&of(
            4096,
            4096,
            &[frame(1, 1), frame(1, 1)]
        )));
        // A canvas of more than four million pixels is none of GIPHY's.
        assert_eq!(
            admit_remote_gif(&of(4096, 2048, &[frame(1, 1), frame(1, 1)])),
            None
        );
        assert!(admit_remote_gif(&of(2048, 2048, &[frame(1, 1), frame(1, 1)])).is_some());
    }

    #[test]
    fn a_code_size_no_decoder_takes_is_no_gif() {
        for (size, read) in [(1, false), (2, true), (8, true), (9, false)] {
            let mut one = frame(8, 8);
            one[10] = size;
            assert_eq!(read_gif(&of(8, 8, &[one]), false).is_some(), read, "{size}");
        }
    }
}
