// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#486). White Noise has no radio.
//! What the front end is told of the paired radio's settings, checked (`radioSettingsCheck`), and of setting them
//! (`applyRadioSettings`). The commands are in commands/radio.rs; the rules in settings.rs. See docs/radio.md, "Checking
//! the radio's settings". The screens put the words together: the reasons here are data.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::settings::{Legal, PowerChoice, SettingsCheck, Suggestion, Why};
use super::{ApplyOutcome, ApplyProblem, RadioSettings};
use crate::ipc::redact;

/// A radio's LoRa settings and transmit power. Frequency in kHz and bandwidth in Hz, as in a radio record.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioSettingsView {
    pub frequency_khz: u32,
    pub bandwidth_hz: u32,
    pub spreading_factor: u8,
    /// As the 8 of 4/8.
    pub coding_rate: u8,
    /// In dBm, as the radio is set: not counting the antenna.
    pub tx_power_dbm: u8,
}
redact!(RadioSettingsView);

impl From<RadioSettings> for RadioSettingsView {
    fn from(value: RadioSettings) -> Self {
        let preset = super::settings::Preset::of(&value);
        Self {
            frequency_khz: preset.freq_khz,
            bandwidth_hz: preset.bw_hz,
            spreading_factor: preset.sf,
            coding_rate: preset.cr,
            tx_power_dbm: value.tx_power_dbm,
        }
    }
}

impl From<RadioSettingsView> for RadioSettings {
    fn from(value: RadioSettingsView) -> Self {
        Self {
            frequency_mhz: f64::from(value.frequency_khz) / 1000.0,
            bandwidth_khz: f64::from(value.bandwidth_hz) / 1000.0,
            spreading_factor: value.spreading_factor,
            coding_rate: value.coding_rate,
            tx_power_dbm: value.tx_power_dbm,
        }
    }
}

/// The paired radio's settings, checked for a country.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioSettingsCheckView {
    /// What the radio is set to now.
    pub current: RadioSettingsView,
    /// The community's name for its preset, such as "EU/UK (Narrow)", where it has one.
    pub current_name: Option<String>,
    /// The country checked against. Null when none was given, the list doesn't have it, or the list is incomplete:
    /// then nothing is checked and nothing suggested.
    pub country: Option<CountryView>,
    pub legal: LegalView,
    /// What the radio should be set to. Null when nothing can be suggested; `changes` false when it is set so already.
    pub suggestion: Option<SuggestionView>,
}
redact!(RadioSettingsCheckView);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CountryView {
    /// ISO 3166-1 alpha-2.
    pub code: String,
    /// In English, as the list has it.
    pub name: String,
}
redact!(CountryView);

/// The radio's settings against the country's legal limits. `outsideBands` and `abovePower` are always shown.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LegalView {
    /// Inside the band `band`. `maxPowerDbm` (ERP) is null where the list doesn't know it: the power isn't checked.
    Inside {
        band: String,
        max_power_dbm: Option<f64>,
    },
    /// No band of the country holds the whole channel.
    OutsideBands,
    /// Inside the band `band`, above its maximum power.
    AbovePower { band: String, max_power_dbm: f64 },
    /// No country, or no legal bands for it in the list.
    Unknown,
}
redact!(LegalView);

#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SuggestionView {
    pub settings: RadioSettingsView,
    /// The community's name for the preset, where it has one.
    pub preset_name: Option<String>,
    pub why: WhyView,
    pub power: PowerView,
    /// It differs from what the radio is set to now.
    pub changes: bool,
}
redact!(SuggestionView);

/// Why a preset is suggested: "8 of your 9 contacts with a radio use EU/UK (Narrow)", "the Danish community's preset
/// (meshguide.dk)".
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WhyView {
    /// `using` of the `withRadio` direct contacts with a MeshCore radio on a legal preset use it.
    Contacts { using: u32, with_radio: u32 },
    /// The community preset of `country` (its English name), from `sourceSite`, the host of `sourceUrl`.
    Community {
        country: String,
        source_title: String,
        source_url: Option<String>,
        source_site: Option<String>,
    },
}
redact!(WhyView);

/// What the suggestion does with the transmit power: never a contact's or a community's.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PowerView {
    /// The radio's own.
    Kept,
    /// The radio's own was above the band's legal maximum, `maxPowerDbm` ERP: lowered below it by a margin.
    BelowLimit { max_power_dbm: f64 },
    /// The list doesn't know the band's maximum, and the radio's own was above the default it gets then.
    Default,
}
redact!(PowerView);

/// What came of `applyRadioSettings`.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ApplyOutcomeView {
    /// The radio has them: read back, the same. Every direct chat's record follows, and a `radio` change.
    Applied { settings: RadioSettingsView },
    /// Outside the country's legal limits, or they aren't known: nothing was sent to the radio.
    NotAllowed,
    /// No radio is connected, or it doesn't run MeshCore: nothing was sent.
    NoRadio,
    /// The radio refused, didn't answer, or its link went. Nothing of the app's changed.
    Failed { problem: ApplyProblemView },
    /// The radio said yes and kept other settings: `readBack`. Nothing of the app's changed.
    NotTaken { read_back: RadioSettingsView },
}
redact!(ApplyOutcomeView);

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ApplyProblemView {
    Refused,
    NoAnswer,
    LinkLost,
}
redact!(ApplyProblemView);

impl From<SettingsCheck> for RadioSettingsCheckView {
    fn from(value: SettingsCheck) -> Self {
        Self {
            current: value.current.into(),
            current_name: value.current_name,
            country: value.country.map(|country| CountryView {
                code: country.code,
                name: country.name,
            }),
            legal: value.legal.into(),
            suggestion: value.suggestion.map(Into::into),
        }
    }
}

impl From<Legal> for LegalView {
    fn from(value: Legal) -> Self {
        match value {
            Legal::Inside {
                band,
                max_power_dbm,
            } => Self::Inside {
                band,
                max_power_dbm,
            },
            Legal::OutsideBands => Self::OutsideBands,
            Legal::AbovePower {
                band,
                max_power_dbm,
            } => Self::AbovePower {
                band,
                max_power_dbm,
            },
            Legal::Unknown => Self::Unknown,
        }
    }
}

impl From<Suggestion> for SuggestionView {
    fn from(value: Suggestion) -> Self {
        Self {
            settings: value.settings.into(),
            preset_name: value.preset_name,
            why: match value.why {
                Why::Contacts { using, with_radio } => WhyView::Contacts { using, with_radio },
                Why::Community {
                    country,
                    source_title,
                    source_url,
                } => WhyView::Community {
                    country,
                    source_site: source_url.as_deref().map(site),
                    source_title,
                    source_url,
                },
            },
            power: match value.power {
                PowerChoice::Kept => PowerView::Kept,
                PowerChoice::BelowLimit { max_power_dbm } => {
                    PowerView::BelowLimit { max_power_dbm }
                }
                PowerChoice::Default => PowerView::Default,
            },
            changes: value.changes,
        }
    }
}

impl From<ApplyOutcome> for ApplyOutcomeView {
    fn from(value: ApplyOutcome) -> Self {
        match value {
            ApplyOutcome::Applied(settings) => Self::Applied {
                settings: settings.into(),
            },
            ApplyOutcome::NotAllowed => Self::NotAllowed,
            ApplyOutcome::NoRadio => Self::NoRadio,
            ApplyOutcome::Failed(problem) => Self::Failed {
                problem: match problem {
                    ApplyProblem::Refused => ApplyProblemView::Refused,
                    ApplyProblem::NoAnswer => ApplyProblemView::NoAnswer,
                    ApplyProblem::LinkLost => ApplyProblemView::LinkLost,
                },
            },
            ApplyOutcome::NotTaken(read_back) => Self::NotTaken {
                read_back: read_back.into(),
            },
        }
    }
}

/// The host of `url`, without `www.`: `https://meshguide.dk/` is `meshguide.dk`.
fn site(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    host.strip_prefix("www.").unwrap_or(host).to_owned()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_source_s_site_is_its_host() {
        assert_eq!(site("https://meshguide.dk"), "meshguide.dk");
        assert_eq!(site("https://www.sarfend.co.uk/?p=1621"), "sarfend.co.uk");
        assert_eq!(site("meshguide.dk/path"), "meshguide.dk");
    }

    #[test]
    fn the_wire_names_are_camel_case_and_tagged() {
        let settings = RadioSettingsView {
            frequency_khz: 869_618,
            bandwidth_hz: 62_500,
            spreading_factor: 8,
            coding_rate: 8,
            tx_power_dbm: 22,
        };
        assert_eq!(
            serde_json::to_value(ApplyOutcomeView::NotTaken {
                read_back: settings
            })
            .unwrap(),
            json!({"kind": "notTaken", "readBack": {"frequencyKhz": 869_618, "bandwidthHz": 62_500,
                "spreadingFactor": 8, "codingRate": 8, "txPowerDbm": 22}})
        );
        assert_eq!(
            serde_json::to_value(ApplyOutcomeView::Failed {
                problem: ApplyProblemView::NoAnswer
            })
            .unwrap(),
            json!({"kind": "failed", "problem": "noAnswer"})
        );
        assert_eq!(
            serde_json::to_value(WhyView::Contacts {
                using: 8,
                with_radio: 9
            })
            .unwrap(),
            json!({"kind": "contacts", "using": 8, "withRadio": 9})
        );
        let back: RadioSettingsView = serde_json::from_value(
            json!({"frequencyKhz": 869_618, "bandwidthHz": 62_500, "spreadingFactor": 8, "codingRate": 8,
                "txPowerDbm": 22}),
        )
        .unwrap();
        assert!(back == settings);
        let round = RadioSettingsView::from(RadioSettings::from(settings));
        assert!(round == settings);
    }
}
