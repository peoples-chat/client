// SPDX-License-Identifier: AGPL-3.0-only
// This app's own (#998, docs/calls.md "Video"): Pika carries call media over MoQ, and White Noise has no calls.
//! The pictures of a video call between the web view and the media engine. The web view takes the camera and sends each
//! picture as a JPEG; the engine wants I420 (a brightness plane and two quarter-size colour planes), and what arrives from
//! the other side goes back to the web view as a JPEG. The conversions are BT.601 in limited range, as libyuv's, in plain
//! Rust so that the fake engine and the tests see the same pictures as libwebrtc.

use std::io::Cursor;

use image::{ImageFormat, RgbImage, codecs::jpeg::JpegEncoder};

/// The largest picture the web view may send, either way round: 1280×720 and its portrait twin.
pub const MAX_SIDE: u32 = 1280;
/// The largest JPEG the web view may send.
pub const MAX_JPEG_BYTES: usize = 1024 * 1024;
/// The quality of the JPEGs that go to the web view.
const JPEG_QUALITY: u8 = 70;

/// A picture in I420: `y` has `width × height` bytes, `u` and `v` each `⌈width/2⌉ × ⌈height/2⌉`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct I420 {
    pub width: u32,
    pub height: u32,
    pub y: Vec<u8>,
    pub u: Vec<u8>,
    pub v: Vec<u8>,
}

fn clamp(value: i32) -> u8 {
    value.clamp(0, 255) as u8
}

/// The size a picture of `width`×`height` is sent at: the largest that keeps its shape and fits `MAX_SIDE`×720 (turned
/// for a portrait picture), never larger than it is, and at least one pixel a side.
pub fn fit(width: u32, height: u32) -> (u32, u32) {
    let (long, short) = if width >= height {
        (MAX_SIDE, 720)
    } else {
        (720, MAX_SIDE)
    };
    let (w, h) = (u64::from(width), u64::from(height));
    // The smaller of the two scales, as a fraction: long/w or short/h.
    let (num, den) = if u64::from(long) * h <= u64::from(short) * w {
        (u64::from(long), w)
    } else {
        (u64::from(short), h)
    };
    if num >= den {
        return (width, height);
    }
    let scaled = |side: u64| ((side * num / den) as u32).max(1);
    (scaled(w), scaled(h))
}

impl I420 {
    pub fn chroma_width(&self) -> u32 {
        self.width.div_ceil(2)
    }

    pub fn chroma_height(&self) -> u32 {
        self.height.div_ceil(2)
    }

    /// Planes of another layout, with their strides (bytes per row), as an engine's buffer has them.
    pub fn from_planes(
        width: u32,
        height: u32,
        (y, stride_y): (&[u8], u32),
        (u, stride_u): (&[u8], u32),
        (v, stride_v): (&[u8], u32),
    ) -> Self {
        let (cw, ch) = (width.div_ceil(2), height.div_ceil(2));
        let copy = |plane: &[u8], stride: u32, w: u32, h: u32| {
            let mut out = Vec::with_capacity((w * h) as usize);
            for row in 0..h as usize {
                let start = row * stride as usize;
                out.extend_from_slice(&plane[start..start + w as usize]);
            }
            out
        };
        Self {
            width,
            height,
            y: copy(y, stride_y, width, height),
            u: copy(u, stride_u, cw, ch),
            v: copy(v, stride_v, cw, ch),
        }
    }

    /// From RGB, three bytes a pixel, row after row.
    pub fn from_rgb(width: u32, height: u32, rgb: &[u8]) -> Self {
        let (w, h) = (width as usize, height as usize);
        let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
        let mut y = vec![0u8; w * h];
        let mut u = vec![0u8; cw * ch];
        let mut v = vec![0u8; cw * ch];
        let pixel = |x: usize, row: usize| {
            let at = (row * w + x) * 3;
            (
                i32::from(rgb[at]),
                i32::from(rgb[at + 1]),
                i32::from(rgb[at + 2]),
            )
        };
        for row in 0..h {
            for x in 0..w {
                let (r, g, b) = pixel(x, row);
                y[row * w + x] = clamp(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16);
            }
        }
        for crow in 0..ch {
            for cx in 0..cw {
                // The mean of the (up to) four pixels the colour sample covers.
                let (mut r, mut g, mut b, mut n) = (0, 0, 0, 0);
                for row in (2 * crow)..(2 * crow + 2).min(h) {
                    for x in (2 * cx)..(2 * cx + 2).min(w) {
                        let (pr, pg, pb) = pixel(x, row);
                        (r, g, b, n) = (r + pr, g + pg, b + pb, n + 1);
                    }
                }
                let (r, g, b) = (r / n, g / n, b / n);
                u[crow * cw + cx] = clamp(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128);
                v[crow * cw + cx] = clamp(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128);
            }
        }
        Self {
            width,
            height,
            y,
            u,
            v,
        }
    }

    /// To RGB, three bytes a pixel, row after row.
    pub fn to_rgb(&self) -> Vec<u8> {
        let (w, h) = (self.width as usize, self.height as usize);
        let cw = self.chroma_width() as usize;
        let mut rgb = Vec::with_capacity(w * h * 3);
        for row in 0..h {
            for x in 0..w {
                let c = (row / 2) * cw + x / 2;
                let y = 298 * (i32::from(self.y[row * w + x]) - 16);
                let (d, e) = (i32::from(self.u[c]) - 128, i32::from(self.v[c]) - 128);
                rgb.push(clamp((y + 409 * e + 128) >> 8));
                rgb.push(clamp((y - 100 * d - 208 * e + 128) >> 8));
                rgb.push(clamp((y + 516 * d + 128) >> 8));
            }
        }
        rgb
    }

    /// A picture of the screen (#1068), as libwebrtc's desktop capturer gives it: four bytes a pixel in the order blue,
    /// green, red, alpha, rows `stride` bytes apart. It is made smaller to fit `MAX_SIDE`×720 (or 720×`MAX_SIDE` for a
    /// portrait screen), keeping its shape, each pixel the mean of the screen's pixels it covers, so that text stays
    /// readable; a screen that fits keeps its size. `None` for a frame whose bytes do not match its size.
    pub fn from_bgra(width: u32, height: u32, stride: u32, bgra: &[u8]) -> Option<Self> {
        if width == 0 || height == 0 || stride < width * 4 {
            return None;
        }
        let needed = stride as usize * (height as usize - 1) + width as usize * 4;
        if bgra.len() < needed {
            return None;
        }
        let (to_w, to_h) = fit(width, height);
        let (sw, sh, tw, th) = (
            width as usize,
            height as usize,
            to_w as usize,
            to_h as usize,
        );
        let mut rgb = Vec::with_capacity(tw * th * 3);
        for ty in 0..th {
            let (y0, y1) = (ty * sh / th, ((ty + 1) * sh / th).max(ty * sh / th + 1));
            for tx in 0..tw {
                let (x0, x1) = (tx * sw / tw, ((tx + 1) * sw / tw).max(tx * sw / tw + 1));
                let (mut r, mut g, mut b) = (0u32, 0u32, 0u32);
                for row in y0..y1 {
                    let line = &bgra[row * stride as usize..];
                    for x in x0..x1 {
                        let at = x * 4;
                        b += u32::from(line[at]);
                        g += u32::from(line[at + 1]);
                        r += u32::from(line[at + 2]);
                    }
                }
                let n = ((y1 - y0) * (x1 - x0)) as u32;
                rgb.extend_from_slice(&[(r / n) as u8, (g / n) as u8, (b / n) as u8]);
            }
        }
        Some(Self::from_rgb(to_w, to_h, &rgb))
    }

    /// A picture the web view sent: a JPEG of at most `MAX_JPEG_BYTES` and `MAX_SIDE` pixels a side.
    pub fn from_jpeg(jpeg: &[u8]) -> Result<Self, String> {
        if jpeg.len() > MAX_JPEG_BYTES {
            return Err("the picture is too large".to_owned());
        }
        let mut reader = image::ImageReader::new(Cursor::new(jpeg));
        reader.set_format(ImageFormat::Jpeg);
        let (width, height) = reader
            .into_dimensions()
            .map_err(|e| format!("not a JPEG: {e}"))?;
        if width == 0 || height == 0 || width.max(height) > MAX_SIDE || width.min(height) > 720 {
            return Err(format!("a picture of {width}×{height} is too large"));
        }
        let picture = image::load_from_memory_with_format(jpeg, ImageFormat::Jpeg)
            .map_err(|e| format!("not a JPEG: {e}"))?
            .to_rgb8();
        Ok(Self::from_rgb(width, height, picture.as_raw()))
    }

    /// The picture as a JPEG for the web view.
    pub fn to_jpeg(&self) -> Result<Vec<u8>, String> {
        let picture = RgbImage::from_raw(self.width, self.height, self.to_rgb())
            .ok_or_else(|| "a picture of the wrong size".to_owned())?;
        let mut out = Vec::new();
        JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
            .encode_image(&picture)
            .map_err(|e| e.to_string())?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(width: u32, height: u32, rgb: [u8; 3]) -> I420 {
        I420::from_rgb(width, height, &rgb.repeat((width * height) as usize))
    }

    #[test]
    fn colours_survive_the_round_trip_through_i420() {
        for colour in [
            [255, 0, 0],
            [0, 255, 0],
            [0, 0, 255],
            [255, 255, 255],
            [20, 20, 20],
            [120, 200, 40],
        ] {
            let back = solid(4, 4, colour).to_rgb();
            for (got, want) in back[..3].iter().zip(colour) {
                assert!(
                    got.abs_diff(want) <= 3,
                    "{colour:?} came back as {:?}",
                    &back[..3]
                );
            }
        }
    }

    #[test]
    fn odd_sizes_have_rounded_up_colour_planes() {
        let picture = solid(5, 3, [10, 20, 30]);
        assert_eq!(
            (picture.y.len(), picture.u.len(), picture.v.len()),
            (15, 6, 6)
        );
        assert_eq!(picture.to_rgb().len(), 45);
    }

    #[test]
    fn planes_with_strides_are_copied_row_by_row() {
        let y = [1, 2, 9, 3, 4, 9];
        let picture = I420::from_planes(2, 2, (&y, 3), (&[5, 9], 2), (&[6, 9], 2));
        assert_eq!(picture.y, vec![1, 2, 3, 4]);
        assert_eq!((picture.u.clone(), picture.v.clone()), (vec![5], vec![6]));
    }

    #[test]
    fn a_jpeg_goes_in_and_comes_out_as_the_same_picture() {
        let picture = solid(64, 48, [200, 60, 30]);
        let jpeg = picture.to_jpeg().expect("encode");
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
        let back = I420::from_jpeg(&jpeg).expect("decode");
        assert_eq!((back.width, back.height), (64, 48));
        let rgb = back.to_rgb();
        for (got, want) in rgb[..3].iter().zip([200u8, 60, 30]) {
            assert!(got.abs_diff(want) <= 8, "came back as {:?}", &rgb[..3]);
        }
    }

    /// A screen of one colour, with `pad` bytes after each row, as the desktop capturer gives it.
    fn screen(width: u32, height: u32, pad: u32, [r, g, b]: [u8; 3]) -> (u32, Vec<u8>) {
        let stride = width * 4 + pad;
        let mut row = [b, g, r, 255].repeat(width as usize);
        row.extend(std::iter::repeat_n(0, pad as usize));
        (stride, row.repeat(height as usize))
    }

    #[test]
    fn a_screen_is_made_to_fit_720p_keeping_its_shape() {
        assert_eq!(fit(2880, 1800), (1152, 720), "a 16:10 Retina screen");
        assert_eq!(fit(1920, 1080), (1280, 720));
        assert_eq!(fit(3440, 1440), (1280, 535), "an ultra-wide screen");
        assert_eq!(fit(1080, 1920), (720, 1280), "a portrait screen");
        assert_eq!(fit(800, 600), (800, 600), "a small window keeps its size");
        assert_eq!(fit(10_000, 1), (1280, 1));
    }

    #[test]
    fn a_screen_s_colours_and_size_survive_the_conversion() {
        let (stride, bgra) = screen(2880, 1800, 64, [200, 60, 30]);
        let picture = I420::from_bgra(2880, 1800, stride, &bgra).expect("a picture");
        assert_eq!((picture.width, picture.height), (1152, 720));
        let rgb = picture.to_rgb();
        for (got, want) in rgb[..3].iter().zip([200u8, 60, 30]) {
            assert!(got.abs_diff(want) <= 3, "came back as {:?}", &rgb[..3]);
        }
    }

    #[test]
    fn a_smaller_screen_averages_the_pixels_it_covers() {
        // 2560 wide halves to 1280: every pixel of the picture covers one white and one black pixel of the screen.
        let mut bgra = Vec::new();
        for _ in 0..2 {
            for x in 0..2560 {
                let v = if x % 2 == 0 { 255 } else { 0 };
                bgra.extend_from_slice(&[v, v, v, 255]);
            }
        }
        let picture = I420::from_bgra(2560, 2, 2560 * 4, &bgra).expect("a picture");
        assert_eq!((picture.width, picture.height), (1280, 1));
        let grey = picture.to_rgb()[0];
        assert!(
            grey.abs_diff(127) <= 3,
            "the mean of black and white, not {grey}"
        );
    }

    #[test]
    fn a_frame_whose_bytes_do_not_match_its_size_is_left_out() {
        let (stride, bgra) = screen(4, 4, 0, [1, 2, 3]);
        assert!(I420::from_bgra(4, 4, stride, &bgra).is_some());
        assert!(I420::from_bgra(4, 4, stride, &bgra[..bgra.len() - 1]).is_none());
        assert!(
            I420::from_bgra(4, 4, 8, &bgra).is_none(),
            "a stride shorter than a row"
        );
        assert!(I420::from_bgra(0, 4, stride, &bgra).is_none());
    }

    #[test]
    fn what_is_not_a_small_enough_jpeg_is_refused() {
        assert!(I420::from_jpeg(b"not a picture").is_err());
        assert!(I420::from_jpeg(&vec![0; MAX_JPEG_BYTES + 1]).is_err());
        let big = solid(1290, 10, [0, 0, 0]).to_jpeg().expect("encode");
        assert!(I420::from_jpeg(&big).is_err());
        let portrait = solid(720, 1280, [0, 0, 0]).to_jpeg().expect("encode");
        assert!(I420::from_jpeg(&portrait).is_ok());
    }
}
