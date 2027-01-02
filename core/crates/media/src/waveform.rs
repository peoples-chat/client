// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift (MediaWaveformAnalyzer)
//! The waveform of a voice note or an audio file: 36 heights between 0.05 and 1, sent with the attachment.

/// How many heights a waveform has.
pub const SAMPLE_COUNT: usize = 36;
/// At most this many frames are looked at, about 30 minutes at 48 kHz: the rest of a longer recording is left out.
pub const MAX_ANALYZED_FRAMES: u64 = 48_000 * 60 * 30;

/// Heights from a recorder's levels, in `count` buckets: each between 0.05 and 1, and a bucket's average at least 0.08.
/// None at all gives the stand-in shape.
pub fn normalized(values: &[f64], count: usize) -> Vec<f64> {
    let bounded: Vec<f64> = values
        .iter()
        .filter(|value| value.is_finite())
        .map(|value| value.clamp(0.05, 1.0))
        .collect();
    if bounded.is_empty() {
        return fallback(count);
    }
    if bounded.len() == count {
        return bounded;
    }
    let bucket_size = bounded.len() as f64 / count as f64;
    (0..count)
        .map(|index| {
            let start = (index as f64 * bucket_size).floor() as usize;
            let end = bounded
                .len()
                .min(((index + 1) as f64 * bucket_size).ceil() as usize);
            // `start` is below the length, so the slice has at least one value.
            let slice = &bounded[start..end.max(start + 1)];
            (slice.iter().sum::<f64>() / slice.len() as f64).max(0.08)
        })
        .collect()
}

/// The shape shown when nothing could be measured.
pub fn fallback(count: usize) -> Vec<f64> {
    (0..count)
        .map(|index| {
            let phase = (index % 9) as f64 / 8.0;
            0.24 + (phase * std::f64::consts::PI).sin() * 0.48
        })
        .collect()
}

/// The bucket a frame falls in, when `analyzed` frames are looked at.
pub fn bucket_index(frame: u64, analyzed: u64, buckets: usize) -> usize {
    if analyzed == 0 || buckets == 0 {
        return 0;
    }
    let index = (u128::from(frame) * buckets as u128 / u128::from(analyzed)) as usize;
    index.min(buckets - 1)
}

/// The waveform a recording is sent with, from the levels the recorder measured as it went (0 to 1, one each 40 ms): the
/// loudest of each of 36 parts, a part with none 0.08. Fewer levels than parts are only spread over them.
pub fn from_levels(levels: &[f64]) -> Vec<f64> {
    let bounded: Vec<f64> = levels
        .iter()
        .filter(|level| level.is_finite())
        .map(|level| level.clamp(0.05, 1.0))
        .collect();
    if bounded.len() <= SAMPLE_COUNT {
        return normalized(&bounded, SAMPLE_COUNT);
    }
    let mut peaks = [0.08f64; SAMPLE_COUNT];
    for (index, level) in bounded.iter().enumerate() {
        let bucket = bucket_index(index as u64, bounded.len() as u64, SAMPLE_COUNT);
        peaks[bucket] = peaks[bucket].max(*level);
    }
    normalized(&peaks, SAMPLE_COUNT)
}

/// Peaks per bucket of decoded mono samples (−1 to 1), for a whole recording. The samples are of the first channel. An
/// empty recording gives the stand-in shape.
pub fn from_samples(samples: &[f32]) -> Vec<f64> {
    let analyzed = (samples.len() as u64).min(MAX_ANALYZED_FRAMES);
    if analyzed == 0 {
        return fallback(SAMPLE_COUNT);
    }
    let mut peaks = [0f32; SAMPLE_COUNT];
    for (frame, sample) in samples.iter().take(analyzed as usize).enumerate() {
        let bucket = bucket_index(frame as u64, analyzed, SAMPLE_COUNT);
        let value = if sample.is_finite() {
            sample.abs()
        } else {
            0.0
        };
        peaks[bucket] = peaks[bucket].max(value);
    }
    normalized(
        &peaks
            .iter()
            .map(|peak| f64::from(*peak))
            .collect::<Vec<_>>(),
        SAMPLE_COUNT,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_measured_gives_the_stand_in_shape() {
        let shape = normalized(&[], SAMPLE_COUNT);
        assert_eq!(shape, fallback(SAMPLE_COUNT));
        assert_eq!(shape.len(), 36);
        assert!((shape[0] - 0.24).abs() < 1e-9);
        assert!((shape[4] - 0.72).abs() < 1e-9, "the middle of a hump");
    }

    #[test]
    fn heights_are_kept_between_a_floor_and_one() {
        let exact: Vec<f64> = (0..SAMPLE_COUNT).map(|i| i as f64 / 10.0 - 1.0).collect();
        let shape = normalized(&exact, SAMPLE_COUNT);
        assert_eq!(shape[0], 0.05);
        assert_eq!(shape[35], 1.0);
        assert!(shape.iter().all(|h| (0.05..=1.0).contains(h)));
    }

    #[test]
    fn more_levels_are_averaged_into_buckets_with_a_floor() {
        let mut levels = vec![0.0; 72];
        levels[0] = 1.0;
        levels[1] = 1.0;
        let shape = normalized(&levels, SAMPLE_COUNT);
        assert_eq!(shape.len(), SAMPLE_COUNT);
        assert_eq!(shape[0], 1.0);
        assert_eq!(shape[1], 0.08, "quiet buckets stay visible");
        let few = normalized(&[0.5, 0.9], SAMPLE_COUNT);
        assert_eq!(few.len(), SAMPLE_COUNT);
        assert!(few.iter().all(|h| (0.08..=1.0).contains(h)));
    }

    #[test]
    fn values_that_are_no_numbers_are_left_out() {
        let shape = normalized(&[f64::NAN, f64::INFINITY], SAMPLE_COUNT);
        assert_eq!(shape, fallback(SAMPLE_COUNT));
    }

    #[test]
    fn frames_fall_in_buckets_in_order() {
        assert_eq!(bucket_index(0, 360, 36), 0);
        assert_eq!(bucket_index(359, 360, 36), 35);
        assert_eq!(bucket_index(1000, 360, 36), 35);
        assert_eq!(bucket_index(5, 0, 36), 0);
    }

    #[test]
    fn decoded_audio_gives_its_peaks() {
        let mut samples = vec![0.0f32; 3600];
        samples[0] = -0.9;
        let shape = from_samples(&samples);
        assert!((shape[0] - 0.9).abs() < 1e-6);
        // Exactly 36 peaks are only bounded, as White Noise does.
        assert_eq!(shape[1], 0.05);
        assert_eq!(from_samples(&[]), fallback(SAMPLE_COUNT));
    }

    #[test]
    fn a_recording_keeps_the_loudest_level_of_each_part() {
        let levels: Vec<f64> = (0..360)
            .map(|index| if index % 10 == 0 { 0.9 } else { 0.1 })
            .collect();
        assert_eq!(from_levels(&levels), vec![0.9; SAMPLE_COUNT]);
        let few = from_levels(&[0.5, 0.5]);
        assert_eq!(few.len(), SAMPLE_COUNT);
        assert!(few.iter().all(|height| *height == 0.5));
        assert_eq!(from_levels(&[]), fallback(SAMPLE_COUNT));
        assert_eq!(from_levels(&[f64::NAN; 40]), fallback(SAMPLE_COUNT));
    }
}
