// SPDX-License-Identifier: AGPL-3.0-only
// Whether libwebrtc's echo canceller (AEC3, in its audio processing module) works on this platform, measured without a
// microphone: the far end's audio is played into the module as the loudspeaker signal, and the "microphone" hears it
// back 40 ms later at half the level, as a phone held at arm's length would. With the canceller on, the echo left in
// the microphone signal should fall far below what came in (the echo return loss enhancement, ERLE).

use libwebrtc::native::apm::AudioProcessingModule;
use serde::Serialize;

const RATE: i32 = 48_000;
const CHUNK: usize = (RATE / 100) as usize;
const SECONDS: usize = 8;
const DELAY_MS: i32 = 40;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Echo {
    /// ERLE with the canceller on, over the last three seconds, in dB.
    pub cancelled_db: f64,
    /// The same with it off: about 0 dB, the baseline.
    pub uncancelled_db: f64,
}

impl Echo {
    /// At least 20 dB better than without: the echo is down to a tenth of its level or less.
    pub fn passed(&self) -> bool {
        self.cancelled_db - self.uncancelled_db >= 20.0
    }
}

/// A speech-like far-end signal: noise in bursts of a few hundred milliseconds, from a fixed seed.
fn far_end() -> Vec<i16> {
    let mut seed: u32 = 0x1234_5678;
    (0..RATE as usize * SECONDS)
        .map(|n| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let noise = f64::from((seed >> 16) as i16) / f64::from(i16::MAX);
            let envelope =
                0.55 + 0.45 * (2.0 * std::f64::consts::PI * 3.0 * n as f64 / f64::from(RATE)).sin();
            (noise * envelope * 8_000.0) as i16
        })
        .collect()
}

fn erle(echo_cancellation: bool) -> f64 {
    let far = far_end();
    let delay = (RATE * DELAY_MS / 1000) as usize;
    let mut apm = AudioProcessingModule::new(echo_cancellation, false, false, false);
    let (mut energy_in, mut energy_out) = (0f64, 0f64);
    let measured_from = far.len() - RATE as usize * 3;
    for start in (0..far.len()).step_by(CHUNK) {
        let mut render: Vec<i16> = far[start..start + CHUNK].to_vec();
        let mut capture: Vec<i16> = (start..start + CHUNK)
            .map(|n| if n >= delay { far[n - delay] / 2 } else { 0 })
            .collect();
        if start >= measured_from {
            energy_in += capture.iter().map(|&s| f64::from(s).powi(2)).sum::<f64>();
        }
        apm.process_reverse_stream(&mut render, RATE, 1)
            .expect("render stream");
        apm.set_stream_delay_ms(DELAY_MS).expect("delay");
        apm.process_stream(&mut capture, RATE, 1)
            .expect("capture stream");
        if start >= measured_from {
            energy_out += capture.iter().map(|&s| f64::from(s).powi(2)).sum::<f64>();
        }
    }
    10.0 * (energy_in / energy_out.max(1.0)).log10()
}

pub fn measure() -> Echo {
    Echo {
        cancelled_db: erle(true),
        uncancelled_db: erle(false),
    }
}
