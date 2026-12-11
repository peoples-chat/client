// SPDX-License-Identifier: AGPL-3.0-only
// Carried over from the earlier peoples.chat client (origin/main): core/src/radio/airtime.rs, unchanged but for
// `packet_airtime`. Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! Airtime: how long a packet occupies the channel, and how much of it the app may use.
//!
//! **Time on air** follows Semtech's LoRa formula (SX127x and SX126x datasheets, AN1200.13), for an explicit header and a
//! CRC:
//!
//! ```text
//! symbol    = 2^SF / bandwidth
//! preamble  = (preamble symbols + 4.25) × symbol
//! payload   = 8 + max(ceil((8·bytes − 4·SF + 28 + 16) / (4·(SF − 2·LDRO))) × CR, 0) symbols
//! ```
//!
//! where CR is the coding rate's denominator (5 to 8 for 4/5 to 4/8), and LDRO, low data rate optimisation, is on when a
//! symbol lasts longer than 16 ms.
//!
//! **A MeshCore text message** on air holds a header, a path length, the path, the two hashes and MAC, and the encrypted
//! timestamp, flags and text in 16-byte blocks. The lab run (#1033) checks these figures against measurements.
//!
//! **The cap.** EU rules allow a duty cycle of 10% in 869.4 to 869.65 MHz (CEPT ERC Recommendation 70-03, Annex 1): 360
//! seconds an hour. The app takes a tenth of that for what the user sends, so that the radio's own traffic, its
//! acknowledgements and the shared mesh have room: [`HOURLY_AIRTIME`].

use std::time::Duration;

use super::RadioSettings;
use super::format::OVERHEAD_BYTES;

/// The airtime the app may use for the user's messages in any hour: 1% of the hour.
pub const HOURLY_AIRTIME: Duration = Duration::from_secs(36);
/// The preamble MeshCore's radios send, in symbols. A longer preamble than LoRa's usual 8, to err on the side of more
/// airtime until the lab run measures it.
const PREAMBLE_SYMBOLS: f64 = 16.0;

/// How long a LoRa packet of `bytes` takes on air with `settings`.
pub fn time_on_air(settings: &RadioSettings, bytes: usize) -> Duration {
    let sf = f64::from(settings.spreading_factor);
    let bandwidth_hz = settings.bandwidth_khz * 1000.0;
    if bandwidth_hz <= 0.0 {
        return Duration::MAX;
    }
    let symbol = 2f64.powf(sf) / bandwidth_hz;
    let low_data_rate = if symbol > 0.016 { 1.0 } else { 0.0 };
    let coding_rate = f64::from(settings.coding_rate.clamp(5, 8));
    let bits = 8.0 * bytes as f64 - 4.0 * sf + 28.0 + 16.0;
    let per_block = 4.0 * (sf - 2.0 * low_data_rate);
    let blocks = if per_block > 0.0 {
        (bits / per_block).ceil().max(0.0)
    } else {
        0.0
    };
    let symbols = PREAMBLE_SYMBOLS + 4.25 + 8.0 + blocks * coding_rate;
    Duration::from_secs_f64(symbols * symbol)
}

/// How many bytes a MeshCore text message with `text_bytes` of text takes on air, sent directly or as the start of a
/// flood: header, path length, the two hashes and MAC, and the encrypted timestamp, flags and text in 16-byte blocks.
pub fn meshcore_text_bytes(text_bytes: usize) -> usize {
    let encrypted = (4 + 1 + text_bytes).div_ceil(16) * 16;
    1 + 1 + 1 + 1 + 2 + encrypted
}

/// How many bytes a MeshCore channel message (group text, #509) takes on air at the start of its flood, with
/// `text_bytes` of text from a radio whose name has `name_bytes`: header, path length, the channel's hash and the MAC, and
/// the encrypted timestamp, flags and `Name: text` in 16-byte blocks.
pub fn meshcore_channel_bytes(name_bytes: usize, text_bytes: usize) -> usize {
    let encrypted = (4 + 1 + name_bytes + 2 + text_bytes).div_ceil(16) * 16;
    1 + 1 + 1 + 2 + encrypted
}

/// The size on air, and the time on air with `settings`, of a channel message of `text_bytes` from a radio whose name has
/// `name_bytes`.
pub fn channel_airtime(
    settings: &RadioSettings,
    name_bytes: usize,
    text_bytes: usize,
) -> (usize, Duration) {
    let bytes = meshcore_channel_bytes(name_bytes, text_bytes);
    (bytes, time_on_air(settings, bytes))
}

/// The size on air, and the time on air with `settings`, of the MeshCore text message that carries a packet with
/// `text_bytes` of the user's text: the packet's header and tag, in base64.
pub fn packet_airtime(settings: &RadioSettings, text_bytes: usize) -> (usize, Duration) {
    let packet = OVERHEAD_BYTES + text_bytes;
    let bytes = meshcore_text_bytes((4 * packet).div_ceil(3));
    (bytes, time_on_air(settings, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// MeshCore's EU/UK narrow preset.
    const NARROW: RadioSettings = RadioSettings {
        frequency_mhz: 869.618,
        bandwidth_khz: 62.5,
        spreading_factor: 8,
        coding_rate: 8,
        tx_power_dbm: 22,
    };

    fn close(actual: Duration, expected_ms: f64) {
        let ms = actual.as_secs_f64() * 1000.0;
        assert!(
            (ms - expected_ms).abs() < 0.5,
            "{ms} ms, not {expected_ms} ms"
        );
    }

    #[test]
    fn matches_the_formula_worked_by_hand() {
        // SF8 at 62.5 kHz: a symbol lasts 4.096 ms, so no low data rate optimisation.
        // 10 bytes: ceil((80 - 32 + 44) / 32) = 3 blocks of 8 symbols, plus 8, plus a preamble of 20.25: 52.25 symbols.
        close(time_on_air(&NARROW, 10), 52.25 * 4.096);
        // The longest packet the app sends: 160 characters of base64 in a text message.
        assert_eq!(meshcore_text_bytes(160), 182);
        // ceil((1456 - 32 + 44) / 32) = 46 blocks: 8 + 368 + 20.25 symbols.
        close(time_on_air(&NARROW, 182), 396.25 * 4.096);
    }

    #[test]
    fn slow_settings_use_low_data_rate_optimisation() {
        // SF12 at 125 kHz: a symbol lasts 32.768 ms, over 16 ms.
        let slow = RadioSettings {
            spreading_factor: 12,
            bandwidth_khz: 125.0,
            coding_rate: 5,
            ..NARROW
        };
        // ceil((80 - 48 + 44) / (4 × 10)) = 2 blocks of 5 symbols.
        close(time_on_air(&slow, 10), (20.25 + 8.0 + 10.0) * 32.768);
    }

    #[test]
    fn the_cap_holds_a_few_dozen_messages_an_hour() {
        let longest = time_on_air(&NARROW, meshcore_text_bytes(160));
        let short = time_on_air(&NARROW, meshcore_text_bytes(60));
        let fit = |each: Duration| (HOURLY_AIRTIME.as_secs_f64() / each.as_secs_f64()) as u32;
        assert_eq!(fit(longest), 22);
        assert!(fit(short) >= 40, "{}", fit(short));
    }

    #[test]
    fn a_channel_message_carries_the_radio_name_in_front_of_its_text() {
        // "Ana: hi": 4 + 1 + 7 bytes make one block; header, path length, channel hash and MAC add 5.
        assert_eq!(meshcore_channel_bytes(3, 2), 5 + 16);
        // Twelve bytes of text more spill into a second block.
        assert_eq!(meshcore_channel_bytes(3, 14), 5 + 32);
        let (bytes, airtime) = channel_airtime(&NARROW, 3, 2);
        assert_eq!(airtime, time_on_air(&NARROW, bytes));
    }

    #[test]
    fn a_packet_goes_as_base64_with_its_header_and_tag() {
        // 96 bytes of text and 24 of header and tag make 160 characters: the longest text message.
        assert_eq!(packet_airtime(&NARROW, 96).0, meshcore_text_bytes(160));
        // One byte of text: 25 bytes, 34 characters.
        let (bytes, airtime) = packet_airtime(&NARROW, 1);
        assert_eq!(bytes, meshcore_text_bytes(34));
        assert_eq!(airtime, time_on_air(&NARROW, bytes));
    }
}
