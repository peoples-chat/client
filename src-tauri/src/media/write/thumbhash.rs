// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ThumbHash.swift
//! ThumbHash: a small, blurred placeholder of a picture, sent beside it so the other side shows something before the
//! picture is downloaded. See https://evanw.github.io/thumbhash/ for the format.
//!
//! Portions of this file are derived from ThumbHash by Evan Wallace, used under the MIT License:
//!
//!   Copyright (c) 2023 Evan Wallace
//!
//!   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//!   documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
//!   rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
//!   permit persons to whom the Software is furnished to do so, subject to the following conditions:
//!
//!   The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
//!   Software.
//!
//!   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
//!   WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
//!   COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//!   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

use std::f32::consts::PI as PI32;
use std::f64::consts::PI;

use base64::{Engine, engine::general_purpose::STANDARD};
use image::{RgbaImage, imageops::FilterType};

/// The encoder takes at most this many pixels on a side; more gives nothing.
pub const MAX_ENCODE_EDGE: u32 = 100;
/// A hash that comes with an attachment is refused above this many characters of base64.
pub const MAX_ENCODED_LENGTH: usize = 64;
const MAX_DECODED_BYTE_COUNT: usize = 64;
const DECODED_EDGE: usize = 32;

/// A decoded placeholder: straight-alpha RGBA, row by row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedImage {
    pub width: usize,
    pub height: usize,
    pub rgba: Vec<u8>,
}

/// The hash of a picture in base64, for the attachment's `thumbhash`. The picture is made small first.
pub fn encoded_string(image: &RgbaImage) -> Option<String> {
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        return None;
    }
    let longest = width.max(height);
    let scale = if longest > MAX_ENCODE_EDGE {
        f64::from(MAX_ENCODE_EDGE) / f64::from(longest)
    } else {
        1.0
    };
    let w = ((f64::from(width) * scale).round() as u32).max(1);
    let h = ((f64::from(height) * scale).round() as u32).max(1);
    let small = if (w, h) == (width, height) {
        image.clone()
    } else {
        image::imageops::resize(image, w, h, FilterType::Triangle)
    };
    let hash = rgba_to_thumb_hash(w as usize, h as usize, small.as_raw());
    Some(STANDARD.encode(hash))
}

/// The reference encoder. `rgba` has `w * h` pixels; both sides are at most 100.
pub fn rgba_to_thumb_hash(w: usize, h: usize, rgba: &[u8]) -> Vec<u8> {
    debug_assert!(w <= 100 && h <= 100);
    debug_assert_eq!(rgba.len(), w * h * 4);

    // The average colour.
    let (mut avg_r, mut avg_g, mut avg_b, mut avg_a) = (0f32, 0f32, 0f32, 0f32);
    for pixel in rgba.as_chunks::<4>().0 {
        let alpha = f32::from(pixel[3]) / 255.0;
        avg_r += alpha / 255.0 * f32::from(pixel[0]);
        avg_g += alpha / 255.0 * f32::from(pixel[1]);
        avg_b += alpha / 255.0 * f32::from(pixel[2]);
        avg_a += alpha;
    }
    if avg_a > 0.0 {
        avg_r /= avg_a;
        avg_g /= avg_a;
        avg_b /= avg_a;
    }

    let has_alpha = avg_a < (w * h) as f32;
    let l_limit = if has_alpha { 5 } else { 7 }; // fewer luminance bits with alpha
    let max_wh = w.max(h) as f32;
    let lx = (((l_limit * w) as f32 / max_wh).round() as usize).max(1);
    let ly = (((l_limit * h) as f32 / max_wh).round() as usize).max(1);

    // RGBA to LPQA, over the average colour.
    let mut lpqa = vec![0f32; w * h * 4];
    for (pixel, out) in rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(lpqa.as_chunks_mut::<4>().0.iter_mut())
    {
        let alpha = f32::from(pixel[3]) / 255.0;
        let r = avg_r * (1.0 - alpha) + alpha / 255.0 * f32::from(pixel[0]);
        let g = avg_g * (1.0 - alpha) + alpha / 255.0 * f32::from(pixel[1]);
        let b = avg_b * (1.0 - alpha) + alpha / 255.0 * f32::from(pixel[2]);
        out[0] = (r + g + b) / 3.0;
        out[1] = (r + g) / 2.0 - b;
        out[2] = r - g;
        out[3] = alpha;
    }

    // The DCT: a constant term and normalised varying ones.
    let encode_channel = |channel: usize, nx: usize, ny: usize| -> (f32, Vec<f32>, f32) {
        let mut dc = 0f32;
        let mut ac = Vec::new();
        let mut scale = 0f32;
        let mut fx = vec![0f32; w];
        for cy in 0..ny {
            let mut cx = 0;
            while cx * ny < nx * (ny - cy) {
                let mut f = 0f32;
                for (x, value) in fx.iter_mut().enumerate() {
                    *value = (PI32 / w as f32 * cx as f32 * (x as f32 + 0.5)).cos();
                }
                for y in 0..h {
                    let fy = (PI32 / h as f32 * cy as f32 * (y as f32 + 0.5)).cos();
                    for (x, value) in fx.iter().enumerate() {
                        f += lpqa[(x + y * w) * 4 + channel] * value * fy;
                    }
                }
                f /= (w * h) as f32;
                if cx > 0 || cy > 0 {
                    ac.push(f);
                    scale = scale.max(f.abs());
                } else {
                    dc = f;
                }
                cx += 1;
            }
        }
        if scale > 0.0 {
            for value in &mut ac {
                *value = 0.5 + 0.5 / scale * *value;
            }
        }
        (dc, ac, scale)
    };
    let (l_dc, l_ac, l_scale) = encode_channel(0, lx.max(3), ly.max(3));
    let (p_dc, p_ac, p_scale) = encode_channel(1, 3, 3);
    let (q_dc, q_ac, q_scale) = encode_channel(2, 3, 3);
    let (a_dc, a_ac, a_scale) = if has_alpha {
        encode_channel(3, 5, 5)
    } else {
        (1.0, Vec::new(), 1.0)
    };

    // The constants.
    let is_landscape = w > h;
    let header24 = (63.0 * l_dc).round() as u32
        | ((31.5 + 31.5 * p_dc).round() as u32) << 6
        | ((31.5 + 31.5 * q_dc).round() as u32) << 12
        | ((31.0 * l_scale).round() as u32) << 18
        | u32::from(has_alpha) << 23;
    let header16 = (if is_landscape { ly } else { lx }) as u16
        | ((63.0 * p_scale).round() as u16) << 3
        | ((63.0 * q_scale).round() as u16) << 9
        | u16::from(is_landscape) << 15;
    let mut hash = Vec::with_capacity(25);
    hash.extend_from_slice(&[
        (header24 & 255) as u8,
        ((header24 >> 8) & 255) as u8,
        (header24 >> 16) as u8,
        (header16 & 255) as u8,
        (header16 >> 8) as u8,
    ]);
    if has_alpha {
        hash.push((15.0 * a_dc).round() as u8 | ((15.0 * a_scale).round() as u8) << 4);
    }

    // The varying factors, two to a byte.
    let mut is_odd = false;
    let alpha_ac: &[f32] = if has_alpha { &a_ac } else { &[] };
    for ac in [&l_ac[..], &p_ac[..], &q_ac[..], alpha_ac] {
        for f in ac {
            let nibble = (15.0 * f).round() as u8;
            if is_odd {
                *hash.last_mut().expect("the header is written") |= nibble << 4;
            } else {
                hash.push(nibble);
            }
            is_odd = !is_odd;
        }
    }
    hash
}

/// Decodes a hash that came with an attachment, to its own small size. Bounded on both sides, as the value is the
/// sender's: None when it is no hash.
pub fn decoded_image(encoded: &str) -> Option<DecodedImage> {
    if encoded.is_empty() || encoded.len() > MAX_ENCODED_LENGTH {
        return None;
    }
    let mut normalized = encoded.to_owned();
    match normalized.len() % 4 {
        0 => {}
        2 => normalized.push_str("=="),
        3 => normalized.push('='),
        _ => return None,
    }
    let data = STANDARD.decode(normalized).ok()?;
    if data.len() < 5 || data.len() > MAX_DECODED_BYTE_COUNT {
        return None;
    }
    decode(&data)
}

fn decode(hash: &[u8]) -> Option<DecodedImage> {
    let header24 = usize::from(hash[0]) | usize::from(hash[1]) << 8 | usize::from(hash[2]) << 16;
    let header16 = usize::from(hash[3]) | usize::from(hash[4]) << 8;
    let l_dc = (header24 & 63) as f64 / 63.0;
    let p_dc = ((header24 >> 6) & 63) as f64 / 31.5 - 1.0;
    let q_dc = ((header24 >> 12) & 63) as f64 / 31.5 - 1.0;
    let l_scale = ((header24 >> 18) & 31) as f64 / 31.0;
    let has_alpha = (header24 >> 23) & 1 == 1;
    let p_scale = ((header16 >> 3) & 63) as f64 / 63.0;
    let q_scale = ((header16 >> 9) & 63) as f64 / 63.0;
    let is_landscape = (header16 >> 15) & 1 == 1;
    let l_max = header16 & 7;
    let alpha_or_full = if has_alpha { 5 } else { 7 };
    let lx = (if is_landscape { alpha_or_full } else { l_max }).max(3);
    let ly = (if is_landscape { l_max } else { alpha_or_full }).max(3);

    let (a_dc, a_scale, ac_start) = if has_alpha {
        let byte = *hash.get(5)?;
        (f64::from(byte & 15) / 15.0, f64::from(byte >> 4) / 15.0, 6)
    } else {
        (1.0, 0.0, 5)
    };

    let mut ac_index = 0usize;
    let mut decode_channel = |nx: usize, ny: usize, scale: f64| -> Vec<f64> {
        let mut coefficients = Vec::with_capacity(nx * ny);
        for cy in 0..ny {
            let mut cx = usize::from(cy == 0);
            while cx * ny < nx * (ny - cy) {
                let slot = ac_start + (ac_index >> 1);
                // A hash that is cut short has neutral coefficients.
                let nibble = hash
                    .get(slot)
                    .map_or(7, |byte| (usize::from(*byte) >> ((ac_index & 1) << 2)) & 15);
                coefficients.push((nibble as f64 / 7.5 - 1.0) * scale);
                ac_index += 1;
                cx += 1;
            }
        }
        coefficients
    };
    let l_ac = decode_channel(lx, ly, l_scale);
    let p_ac = decode_channel(3, 3, p_scale * 1.25);
    let q_ac = decode_channel(3, 3, q_scale * 1.25);
    let a_ac = if has_alpha {
        decode_channel(5, 5, a_scale)
    } else {
        Vec::new()
    };

    let ratio = lx as f64 / ly as f64;
    let width = if ratio > 1.0 {
        DECODED_EDGE
    } else {
        ((DECODED_EDGE as f64 * ratio).round() as usize).max(1)
    };
    let height = if ratio > 1.0 {
        ((DECODED_EDGE as f64 / ratio).round() as usize).max(1)
    } else {
        DECODED_EDGE
    };
    let x_stop = lx.max(if has_alpha { 5 } else { 3 });
    let y_stop = ly.max(if has_alpha { 5 } else { 3 });
    let mut rgba = Vec::with_capacity(width * height * 4);
    let mut x_basis = vec![0f64; x_stop];
    let mut y_basis = vec![0f64; y_stop];

    for y in 0..height {
        for x in 0..width {
            let (mut l, mut p, mut q, mut a) = (l_dc, p_dc, q_dc, a_dc);
            for (cx, basis) in x_basis.iter_mut().enumerate() {
                *basis = (PI / width as f64 * (x as f64 + 0.5) * cx as f64).cos();
            }
            for (cy, basis) in y_basis.iter_mut().enumerate() {
                *basis = (PI / height as f64 * (y as f64 + 0.5) * cy as f64).cos();
            }
            let mut j = 0;
            for (cy, basis) in y_basis.iter().take(ly).enumerate() {
                let fy = basis * 2.0;
                let mut cx = usize::from(cy == 0);
                while cx * ly < lx * (ly - cy) {
                    l += l_ac[j] * x_basis[cx] * fy;
                    j += 1;
                    cx += 1;
                }
            }
            j = 0;
            for (cy, basis) in y_basis.iter().take(3).enumerate() {
                let fy = basis * 2.0;
                let mut cx = usize::from(cy == 0);
                while cx < 3 - cy {
                    let basis = x_basis[cx] * fy;
                    p += p_ac[j] * basis;
                    q += q_ac[j] * basis;
                    j += 1;
                    cx += 1;
                }
            }
            if has_alpha {
                j = 0;
                for (cy, basis) in y_basis.iter().take(5).enumerate() {
                    let fy = basis * 2.0;
                    let mut cx = usize::from(cy == 0);
                    while cx < 5 - cy {
                        a += a_ac[j] * x_basis[cx] * fy;
                        j += 1;
                        cx += 1;
                    }
                }
            }
            let b = l - 2.0 / 3.0 * p;
            let r = (3.0 * l - b + q) / 2.0;
            let g = r - q;
            rgba.extend([byte(r), byte(g), byte(b), byte(a)]);
        }
    }
    Some(DecodedImage {
        width,
        height,
        rgba,
    })
}

fn byte(value: f64) -> u8 {
    (255.0 * value.clamp(0.0, 1.0)) as u8
}

#[cfg(test)]
mod tests {
    use image::Rgba;

    use super::*;

    fn filled(width: u32, height: u32, colour: [u8; 4]) -> RgbaImage {
        RgbaImage::from_pixel(width, height, Rgba(colour))
    }

    #[test]
    fn an_opaque_picture_has_no_alpha_and_keeps_its_colour() {
        let encoded = encoded_string(&filled(40, 20, [200, 40, 40, 255])).expect("a hash");
        assert!(encoded.len() <= MAX_ENCODED_LENGTH, "{encoded}");
        let decoded = decoded_image(&encoded).expect("it decodes");
        // Landscape: 32 wide.
        assert_eq!(decoded.width, DECODED_EDGE);
        assert!(decoded.height < DECODED_EDGE);
        let pixel = &decoded.rgba[0..4];
        assert!(
            pixel[0] > 150 && pixel[1] < 90 && pixel[2] < 90,
            "{pixel:?}"
        );
        assert_eq!(pixel[3], 255);
    }

    #[test]
    fn a_portrait_is_taller_than_wide_and_transparency_is_kept() {
        let mut picture = filled(10, 30, [0, 0, 255, 255]);
        for pixel in picture.pixels_mut().take(150) {
            *pixel = Rgba([0, 0, 0, 0]);
        }
        let decoded =
            decoded_image(&encoded_string(&picture).expect("a hash")).expect("it decodes");
        assert_eq!(decoded.height, DECODED_EDGE);
        assert!(decoded.width < DECODED_EDGE);
        let raw = STANDARD
            .decode(encoded_string(&picture).expect("a hash"))
            .expect("base64");
        assert_eq!((raw[2] >> 7) & 1, 1, "the alpha flag is set");
    }

    #[test]
    fn a_large_picture_is_made_small_first() {
        let encoded = encoded_string(&filled(1000, 750, [10, 200, 10, 255])).expect("a hash");
        assert!(decoded_image(&encoded).is_some());
    }

    #[test]
    fn an_opaque_square_has_the_reference_layout() {
        let rgba = [
            255, 0, 0, 255, 0, 255, 0, 255, //
            0, 0, 255, 255, 255, 255, 255, 255,
        ];
        let hash = rgba_to_thumb_hash(2, 2, &rgba);
        // Five header bytes, then 27 luminance and 5 + 5 colour nibbles: 37, two to a byte.
        assert_eq!(hash.len(), 5 + 37usize.div_ceil(2));
        assert_eq!(hash[2] >> 7, 0, "no alpha");
        assert_eq!(hash[3] & 7, 7, "seven luminance terms across");
        assert_eq!(hash[4] >> 7, 0, "not landscape");
        let decoded = decode(&hash).expect("it decodes");
        assert_eq!(
            (decoded.width, decoded.height),
            (DECODED_EDGE, DECODED_EDGE)
        );
    }

    #[test]
    fn what_a_sender_wrote_is_refused_when_it_is_no_hash() {
        assert_eq!(decoded_image(""), None);
        assert_eq!(decoded_image(&"A".repeat(MAX_ENCODED_LENGTH + 1)), None);
        assert_eq!(decoded_image("A"), None, "a length of 1 mod 4");
        assert_eq!(decoded_image("AAAA"), None, "fewer than five bytes");
        assert_eq!(decoded_image("!!!!!!!!"), None, "no base64");
    }

    #[test]
    fn a_hash_without_padding_or_cut_short_still_decodes() {
        let encoded = encoded_string(&filled(16, 16, [90, 90, 90, 255])).expect("a hash");
        let unpadded = encoded.trim_end_matches('=');
        assert!(decoded_image(unpadded).is_some());
        let raw = STANDARD.decode(&encoded).expect("base64");
        let short = STANDARD.encode(&raw[..6]);
        assert!(decoded_image(&short).is_some());
    }
}
