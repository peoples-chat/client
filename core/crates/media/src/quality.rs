// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/MediaQuality.swift
//! How much pictures and voice notes are compressed before they are sent. A ceiling, not a target: what is smaller already
//! is sent as it is, never made larger. Both levels drop a photo's metadata. Videos are sent as they are.

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MediaQuality {
    #[default]
    Standard,
    High,
}

impl MediaQuality {
    /// The longest side of a picture as it is sent.
    pub fn image_max_edge_px(self) -> u32 {
        match self {
            Self::Standard => 2048,
            Self::High => 4096,
        }
    }

    pub fn image_jpeg_quality(self) -> f64 {
        match self {
            Self::Standard => 0.85,
            Self::High => 0.92,
        }
    }

    /// For the recorder of voice notes.
    pub fn audio_bitrate_bps(self) -> u32 {
        match self {
            Self::Standard => 64_000,
            Self::High => 96_000,
        }
    }

    /// The JPEG qualities tried, highest first, until the picture fits; the last is the floor.
    pub fn image_jpeg_quality_ladder(self) -> Vec<f64> {
        const FLOOR: f64 = 0.52;
        let top = self.image_jpeg_quality();
        let mut steps: Vec<f64> = [top, top - 0.12, top - 0.24]
            .into_iter()
            .filter(|quality| *quality > FLOOR)
            .collect();
        steps.push(FLOOR);
        steps
    }

    /// A saved choice, also one of the older names (`original` is high, `low` standard). Anything else is the default.
    pub fn from_saved(raw: Option<&str>) -> Self {
        match raw {
            Some("high" | "original") => Self::High,
            _ => Self::Standard,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rounded(values: Vec<f64>) -> Vec<i64> {
        values
            .into_iter()
            .map(|value| (value * 100.0).round() as i64)
            .collect()
    }

    #[test]
    fn levels_bound_pictures_and_sound() {
        assert_eq!(MediaQuality::default(), MediaQuality::Standard);
        assert_eq!(MediaQuality::Standard.image_max_edge_px(), 2048);
        assert_eq!(MediaQuality::High.image_max_edge_px(), 4096);
        assert_eq!(MediaQuality::Standard.audio_bitrate_bps(), 64_000);
        assert_eq!(MediaQuality::High.audio_bitrate_bps(), 96_000);
    }

    #[test]
    fn the_ladder_steps_down_to_its_floor() {
        assert_eq!(
            rounded(MediaQuality::Standard.image_jpeg_quality_ladder()),
            vec![85, 73, 61, 52]
        );
        assert_eq!(
            rounded(MediaQuality::High.image_jpeg_quality_ladder()),
            vec![92, 80, 68, 52]
        );
    }

    #[test]
    fn older_names_are_read() {
        assert_eq!(
            MediaQuality::from_saved(Some("original")),
            MediaQuality::High
        );
        assert_eq!(
            MediaQuality::from_saved(Some("low")),
            MediaQuality::Standard
        );
        assert_eq!(MediaQuality::from_saved(Some("high")), MediaQuality::High);
        assert_eq!(
            MediaQuality::from_saved(Some("bogus")),
            MediaQuality::Standard
        );
        assert_eq!(MediaQuality::from_saved(None), MediaQuality::Standard);
    }
}
