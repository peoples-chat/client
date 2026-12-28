// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#486). White Noise has no radio.
//! What the paired radio should be set to (docs/radio.md, "Checking the radio's settings"): its settings against the
//! country's legal limits, the presets of the contacts' radios and the country's community preset, from the list of #476
//! (`src/features/radio/presets.json`, docs/radio-presets.md).
//!
//! - **Legal first.** A setting outside the country's legal limits is always flagged ([`Legal`]), and a suggestion is
//!   never outside them. Without the country, or with a country the list has no legal bands for, nothing is suggested.
//! - **Then the contacts.** The preset at least half of the direct contacts with a MeshCore radio use, when two or more
//!   have one. A contact on a preset outside the legal limits is left out, as if they had no radio.
//! - **Then the country's community preset.** Otherwise nothing.
//! - **Power** is never taken from a contact or a community: the radio keeps its own, unless it is above the legal
//!   limit of the chosen band ([`suggested_power`]).
//!
//! Nothing here touches a radio: [`super::RadioPath::apply_settings`] does, when the screens ask.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde::Deserialize;

use super::{Mesh, RadioSettings};

/// The list of #476, as the front end has it too.
const PRESETS_JSON: &str = include_str!("../../../../src/features/radio/presets.json");
/// How far below a band's legal maximum a lowered power goes, in dB. The limits are ERP, which counts the antenna's gain
/// over a dipole: 3 dB leaves room for an antenna of up to about 5 dBi.
pub const POWER_MARGIN_DB: f64 = 3.0;
/// The power a radio is given in a band whose legal maximum the list doesn't know, when its own is higher, in dBm.
pub const DEFAULT_POWER_DBM: u8 = 10;

/// LoRa settings without the power: what two radios must share to hear each other. Frequency in kHz and bandwidth in
/// Hz, as in a radio record.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Preset {
    pub freq_khz: u32,
    pub bw_hz: u32,
    pub sf: u8,
    pub cr: u8,
}

impl Preset {
    /// The preset of `settings`, rounded to whole kHz and Hz.
    pub fn of(settings: &RadioSettings) -> Self {
        Self {
            freq_khz: (settings.frequency_mhz * 1000.0).round() as u32,
            bw_hz: (settings.bandwidth_khz * 1000.0).round() as u32,
            sf: settings.spreading_factor,
            cr: settings.coding_rate,
        }
    }

    /// The settings of this preset at `tx_power_dbm`.
    pub fn with_power(self, tx_power_dbm: u8) -> RadioSettings {
        RadioSettings {
            frequency_mhz: f64::from(self.freq_khz) / 1000.0,
            bandwidth_khz: f64::from(self.bw_hz) / 1000.0,
            spreading_factor: self.sf,
            coding_rate: self.cr,
            tx_power_dbm,
        }
    }

    /// The channel's lowest and highest frequency, in Hz: the centre plus and minus half the bandwidth.
    fn channel_hz(self) -> (u64, u64) {
        let centre = u64::from(self.freq_khz) * 1000;
        let half = u64::from(self.bw_hz) / 2;
        (centre.saturating_sub(half), centre + half)
    }
}

/// The list of #476: the legal limits and the community presets by country.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Presets {
    status: String,
    countries: Vec<Country>,
}

/// One country of the list.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Country {
    /// ISO 3166-1 alpha-2.
    pub code: String,
    /// In English.
    pub name: String,
    pub legal: Vec<LegalBand>,
    /// The MeshCore community's preset, where one was found.
    pub community: Option<CommunityPreset>,
}

/// One band a country allows.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegalBand {
    /// As the source writes it, such as `869.4–869.65 MHz`.
    pub band: String,
    pub from_khz: u32,
    pub to_khz: u32,
    /// The most a radio may transmit with, in dBm ERP, rounded down; None where the source doesn't say.
    pub max_power_dbm: Option<f64>,
}

impl LegalBand {
    fn holds(&self, preset: Preset) -> bool {
        let (low, high) = preset.channel_hz();
        u64::from(self.from_khz) * 1000 <= low && high <= u64::from(self.to_khz) * 1000
    }
}

/// A community's preset: no power, ever.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityPreset {
    pub mesh: String,
    pub name: String,
    pub frequency_khz: u32,
    pub bandwidth_hz: u32,
    pub spreading_factor: u8,
    pub coding_rate: u8,
    pub source: Source,
}

impl CommunityPreset {
    pub fn preset(&self) -> Preset {
        Preset {
            freq_khz: self.frequency_khz,
            bw_hz: self.bandwidth_hz,
            sf: self.spreading_factor,
            cr: self.coding_rate,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Source {
    pub title: String,
    pub url: Option<String>,
}

impl Presets {
    /// The list that comes with the app.
    pub fn bundled() -> &'static Self {
        static BUNDLED: OnceLock<Presets> = OnceLock::new();
        BUNDLED.get_or_init(|| Self::from_json(PRESETS_JSON).expect("the bundled presets read"))
    }

    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }

    /// The country with the code `code`, any case. None for one the list doesn't have, and for every country while the
    /// list is incomplete: the app suggests nothing from an incomplete list (docs/radio-presets.md).
    pub fn country(&self, code: &str) -> Option<&Country> {
        if self.status != "researched" {
            return None;
        }
        self.countries
            .iter()
            .find(|country| country.code.eq_ignore_ascii_case(code.trim()))
    }

    /// The name a community gives `preset`, such as `EU/UK (Narrow)`: the first country's in the list that has it.
    pub fn name_of(&self, preset: Preset) -> Option<&str> {
        self.countries
            .iter()
            .filter_map(|country| country.community.as_ref())
            .find(|community| {
                community.mesh == Mesh::MeshCore.name() && community.preset() == preset
            })
            .map(|community| community.name.as_str())
    }
}

/// Settings against a country's legal limits.
#[derive(Clone, Debug, PartialEq)]
pub enum Legal {
    /// A band holds the whole channel, at a power it allows. `max_power_dbm` is None where the list doesn't know the
    /// band's maximum: the power can't be checked.
    Inside {
        band: String,
        max_power_dbm: Option<f64>,
    },
    /// No band of the country holds the whole channel.
    OutsideBands,
    /// A band holds the channel, but the power is above its maximum.
    AbovePower { band: String, max_power_dbm: f64 },
    /// The country isn't known, or the list has no legal bands for it: nothing can be checked.
    Unknown,
}

impl Legal {
    pub fn outside(&self) -> bool {
        matches!(self, Self::OutsideBands | Self::AbovePower { .. })
    }
}

/// Checks `preset` at `tx_power_dbm` against `country`'s legal bands. Where several bands hold the channel, the one that
/// allows the power counts, the highest maximum first.
pub fn check_legal(country: Option<&Country>, preset: Preset, tx_power_dbm: u8) -> Legal {
    let Some(country) = country.filter(|country| !country.legal.is_empty()) else {
        return Legal::Unknown;
    };
    let mut holding: Vec<&LegalBand> = country
        .legal
        .iter()
        .filter(|band| band.holds(preset))
        .collect();
    if holding.is_empty() {
        return Legal::OutsideBands;
    }
    // The highest known maximum first, unknown ones last.
    holding.sort_by(|a, b| {
        let key = |band: &LegalBand| band.max_power_dbm.unwrap_or(f64::NEG_INFINITY);
        key(b).total_cmp(&key(a))
    });
    let power = f64::from(tx_power_dbm);
    if let Some(band) = holding
        .iter()
        .find(|band| band.max_power_dbm.is_some_and(|max| power <= max))
    {
        return Legal::Inside {
            band: band.band.clone(),
            max_power_dbm: band.max_power_dbm,
        };
    }
    if let Some(band) = holding.iter().find(|band| band.max_power_dbm.is_none()) {
        return Legal::Inside {
            band: band.band.clone(),
            max_power_dbm: None,
        };
    }
    let highest = holding[0];
    Legal::AbovePower {
        band: highest.band.clone(),
        max_power_dbm: highest.max_power_dbm.unwrap_or_default(),
    }
}

/// Whether some band of `country` holds `preset`'s channel, at whatever power: a preset a radio may use there.
fn preset_legal(country: &Country, preset: Preset) -> bool {
    country.legal.iter().any(|band| band.holds(preset))
}

/// The highest legal maximum of the bands of `country` that hold `preset`, and whether any does: None for one they
/// don't, `Some(None)` where the maximum isn't known.
fn band_maximum(country: &Country, preset: Preset) -> Option<Option<f64>> {
    let holding: Vec<&LegalBand> = country
        .legal
        .iter()
        .filter(|band| band.holds(preset))
        .collect();
    if holding.is_empty() {
        return None;
    }
    Some(
        holding
            .iter()
            .filter_map(|band| band.max_power_dbm)
            .max_by(f64::total_cmp),
    )
}

/// What a suggestion does with the power.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PowerChoice {
    /// The radio's own: within the chosen band's limit.
    Kept,
    /// Above the chosen band's legal maximum: that, less [`POWER_MARGIN_DB`], rounded down.
    BelowLimit { max_power_dbm: f64 },
    /// The list doesn't know the chosen band's maximum, and the radio's own was above [`DEFAULT_POWER_DBM`].
    Default,
}

/// The power for the band of `preset` in `country`, from the radio's own `own`: never a contact's or a community's.
/// Left out on purpose: how much power is legal depends on the band and country this radio is used in, not on theirs.
pub fn suggested_power(country: &Country, preset: Preset, own: u8) -> (u8, PowerChoice) {
    match band_maximum(country, preset).flatten() {
        Some(max) if f64::from(own) <= max => (own, PowerChoice::Kept),
        Some(max) => {
            let lowered = (max - POWER_MARGIN_DB)
                .floor()
                .clamp(0.0, f64::from(u8::MAX)) as u8;
            (
                lowered.min(own),
                PowerChoice::BelowLimit { max_power_dbm: max },
            )
        }
        None if own <= DEFAULT_POWER_DBM => (own, PowerChoice::Kept),
        None => (DEFAULT_POWER_DBM, PowerChoice::Default),
    }
}

/// Whether the app may set a radio to `settings` in `country`: inside a legal band, at no more than its maximum, or at
/// no more than [`DEFAULT_POWER_DBM`] where the maximum isn't known. False where the limits aren't known.
pub fn may_apply(country: Option<&Country>, settings: &RadioSettings) -> bool {
    match check_legal(country, Preset::of(settings), settings.tx_power_dbm) {
        Legal::Inside {
            max_power_dbm: Some(_),
            ..
        } => true,
        Legal::Inside {
            max_power_dbm: None,
            ..
        } => settings.tx_power_dbm <= DEFAULT_POWER_DBM,
        _ => false,
    }
}

/// Why a preset is suggested.
#[derive(Clone, Debug, PartialEq)]
pub enum Why {
    /// `using` of the `with_radio` direct contacts with a MeshCore radio on a legal preset use it.
    Contacts { using: u32, with_radio: u32 },
    /// The country's community preset, from `source`.
    Community {
        country: String,
        source_title: String,
        source_url: Option<String>,
    },
}

/// What the radio should be set to.
#[derive(Clone, Debug, PartialEq)]
pub struct Suggestion {
    pub settings: RadioSettings,
    /// The community's name for the preset, where it has one.
    pub preset_name: Option<String>,
    pub why: Why,
    pub power: PowerChoice,
    /// Whether it differs from the radio's settings now, power included.
    pub changes: bool,
}

/// The paired radio's settings, checked.
#[derive(Clone, Debug, PartialEq)]
pub struct SettingsCheck {
    pub current: RadioSettings,
    /// The community's name for the radio's preset, where it has one.
    pub current_name: Option<String>,
    /// The country checked against, when the list has it.
    pub country: Option<Country>,
    pub legal: Legal,
    pub suggestion: Option<Suggestion>,
}

/// Checks the radio's `current` settings on `mesh` for the country `country` (ISO 3166-1 alpha-2, as the device's region
/// setting gives it), against `contacts`, the presets of the direct contacts' MeshCore radios, one per contact.
pub fn check_settings(
    presets: &Presets,
    mesh: Mesh,
    current: RadioSettings,
    country: Option<&str>,
    contacts: &[Preset],
) -> SettingsCheck {
    let country = country.and_then(|code| presets.country(code));
    let own = Preset::of(&current);
    let legal = check_legal(country, own, current.tx_power_dbm);
    let suggestion = country
        .filter(|country| mesh == Mesh::MeshCore && !country.legal.is_empty())
        .and_then(|country| suggest(presets, country, current, contacts));
    SettingsCheck {
        current,
        current_name: presets.name_of(own).map(str::to_owned),
        country: country.cloned(),
        legal,
        suggestion,
    }
}

fn suggest(
    presets: &Presets,
    country: &Country,
    current: RadioSettings,
    contacts: &[Preset],
) -> Option<Suggestion> {
    let own = Preset::of(&current);
    let community = country
        .community
        .as_ref()
        .filter(|community| community.mesh == Mesh::MeshCore.name())
        .filter(|community| preset_legal(country, community.preset()));
    let (preset, why) = match consensus(
        country,
        own,
        community.map(CommunityPreset::preset),
        contacts,
    ) {
        Some((preset, using, with_radio)) => (preset, Why::Contacts { using, with_radio }),
        None => {
            let community = community?;
            (
                community.preset(),
                Why::Community {
                    country: country.name.clone(),
                    source_title: community.source.title.clone(),
                    source_url: community.source.url.clone(),
                },
            )
        }
    };
    let (power, choice) = suggested_power(country, preset, current.tx_power_dbm);
    let settings = preset.with_power(power);
    Some(Suggestion {
        settings,
        preset_name: presets.name_of(preset).map(str::to_owned),
        why,
        power: choice,
        changes: preset != own || power != current.tx_power_dbm,
    })
}

/// The preset at least half of the contacts on a legal preset use, when two or more are: with how many use it, of how
/// many. A tie of two halves goes to the radio's own preset, else to the community's, else to neither.
fn consensus(
    country: &Country,
    own: Preset,
    community: Option<Preset>,
    contacts: &[Preset],
) -> Option<(Preset, u32, u32)> {
    let legal: Vec<Preset> = contacts
        .iter()
        .copied()
        .filter(|preset| preset_legal(country, *preset))
        .collect();
    let with_radio = u32::try_from(legal.len()).unwrap_or(u32::MAX);
    if with_radio < 2 {
        return None;
    }
    let mut counts: BTreeMap<Preset, u32> = BTreeMap::new();
    for preset in legal {
        *counts.entry(preset).or_default() += 1;
    }
    let halves: Vec<(Preset, u32)> = counts
        .into_iter()
        .filter(|(_, using)| using * 2 >= with_radio)
        .collect();
    let chosen = match halves.as_slice() {
        [one] => Some(*one),
        tied => [Some(own), community]
            .into_iter()
            .flatten()
            .find_map(|preferred| {
                tied.iter()
                    .find(|(preset, _)| *preset == preferred)
                    .copied()
            }),
    }?;
    Some((chosen.0, chosen.1, with_radio))
}

#[cfg(test)]
#[path = "settings_tests.rs"]
mod tests;
