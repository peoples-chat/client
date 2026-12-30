// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#486). White Noise has no radio.
//! The rules of settings.rs over the bundled list of #476: the legal flag per country, the contacts' consensus, the
//! community fallback and the power.

use super::*;

/// MeshCore's EU/UK (Narrow): 869.618 MHz, 62.5 kHz, SF 8, CR 4/8. Denmark's and the United Kingdom's community preset.
const EU_NARROW: Preset = Preset {
    freq_khz: 869_618,
    bw_hz: 62_500,
    sf: 8,
    cr: 8,
};
/// The Netherlands' community preset: the same channel at SF 7, CR 4/5.
const NETHERLANDS: Preset = Preset {
    freq_khz: 869_618,
    bw_hz: 62_500,
    sf: 7,
    cr: 5,
};
/// EU/UK (Deprecated): 869.525 MHz, 250 kHz, SF 11, CR 4/5. Inside 869.4–869.65 MHz.
const EU_WIDE: Preset = Preset {
    freq_khz: 869_525,
    bw_hz: 250_000,
    sf: 11,
    cr: 5,
};
/// 869.9 MHz at 62.5 kHz: inside 869.7–870 MHz, where at most 25 mW (13.97 dBm) is allowed.
const UPPER_BAND: Preset = Preset {
    freq_khz: 869_900,
    bw_hz: 62_500,
    sf: 8,
    cr: 8,
};
/// The USA preset: 910.525 MHz, 62.5 kHz, SF 7, CR 4/5. Outside every European band.
const USA: Preset = Preset {
    freq_khz: 910_525,
    bw_hz: 62_500,
    sf: 7,
    cr: 5,
};

fn presets() -> &'static Presets {
    Presets::bundled()
}

fn denmark() -> &'static Country {
    presets().country("DK").unwrap()
}

fn check(current: RadioSettings, country: Option<&str>, contacts: &[Preset]) -> SettingsCheck {
    check_settings(presets(), Mesh::MeshCore, current, country, contacts)
}

#[test]
fn the_bundled_list_reads_and_finds_countries_in_any_case() {
    assert_eq!(presets().country("dk").unwrap().name, "Denmark");
    assert_eq!(presets().country(" GB ").unwrap().name, "United Kingdom");
    assert!(presets().country("IS").is_none());
    assert_eq!(presets().name_of(EU_NARROW), Some("EU/UK (Narrow)"));
    assert_eq!(presets().name_of(NETHERLANDS), Some("Netherlands"));
    assert_eq!(presets().name_of(UPPER_BAND), None);
}

#[test]
fn an_incomplete_list_knows_no_country() {
    let json = include_str!("../../../../src/features/radio/presets.json").replacen(
        r#""status": "researched""#,
        r#""status": "incomplete""#,
        1,
    );
    let incomplete = Presets::from_json(&json).unwrap();
    assert!(incomplete.country("DK").is_none());
    let checked = check_settings(
        &incomplete,
        Mesh::MeshCore,
        UPPER_BAND.with_power(22),
        Some("DK"),
        &[],
    );
    assert_eq!(checked.legal, Legal::Unknown);
    assert_eq!(checked.suggestion, None);
}

#[test]
fn the_legal_flag_per_country() {
    let at =
        |code: &str, preset: Preset, power: u8| check_legal(presets().country(code), preset, power);
    // Denmark: EU/UK (Narrow) at 22 dBm is inside 869.4–869.65 MHz (500 mW, 26.98 dBm).
    assert_eq!(
        at("DK", EU_NARROW, 22),
        Legal::Inside {
            band: "869.4–869.65 MHz".to_owned(),
            max_power_dbm: Some(26.98)
        }
    );
    // 869.9 MHz at 22 dBm: the band holds it, but allows 25 mW at most.
    assert_eq!(
        at("DK", UPPER_BAND, 22),
        Legal::AbovePower {
            band: "869.7–870 MHz".to_owned(),
            max_power_dbm: 13.97
        }
    );
    assert!(at("DK", UPPER_BAND, 22).outside());
    // At 13 dBm it is legal: the 25 mW row, not the 5 mW one.
    assert_eq!(
        at("DK", UPPER_BAND, 13),
        Legal::Inside {
            band: "869.7–870 MHz".to_owned(),
            max_power_dbm: Some(13.97)
        }
    );
    // A US preset in Europe is outside every band, as is a channel that straddles a band's edge.
    for code in ["DK", "SE", "NO", "FI", "DE", "NL", "GB"] {
        assert_eq!(at(code, USA, 10), Legal::OutsideBands, "{code}");
        assert!(!at(code, EU_NARROW, 22).outside(), "{code}");
    }
    let straddling = Preset {
        freq_khz: 869_640,
        ..EU_NARROW
    };
    assert_eq!(at("DK", straddling, 10), Legal::OutsideBands);
    // In Europe's preset elsewhere.
    for code in ["US", "CA", "AU", "NZ", "BR"] {
        assert_eq!(at(code, EU_NARROW, 10), Legal::OutsideBands, "{code}");
    }
    // The United States: inside 902–928 MHz, whose maximum the list doesn't know.
    assert_eq!(
        at("US", USA, 22),
        Legal::Inside {
            band: "902–928 MHz".to_owned(),
            max_power_dbm: None
        }
    );
    // No legal bands in the list, an unknown country, no country: nothing to check.
    for code in ["JP", "IN", "KR", "IS"] {
        assert_eq!(at(code, EU_NARROW, 22), Legal::Unknown, "{code}");
    }
    assert_eq!(check_legal(None, EU_NARROW, 22), Legal::Unknown);
}

#[test]
fn outside_the_legal_limits_is_always_flagged_with_its_figures() {
    // "outside the legal limits for Denmark: 869.9 MHz at 22 dBm".
    let checked = check(UPPER_BAND.with_power(22), Some("DK"), &[]);
    assert!(checked.legal.outside());
    assert_eq!(checked.country.as_ref().unwrap().name, "Denmark");
    assert_eq!(checked.current.frequency_mhz, 869.9);
    assert_eq!(checked.current.tx_power_dbm, 22);
    // Flagged also when the contacts all use its preset, which is legal there at a lower power: the suggestion keeps
    // the preset and lowers the power.
    let checked = check(UPPER_BAND.with_power(22), Some("DK"), &[UPPER_BAND; 5]);
    assert!(checked.legal.outside());
    let suggestion = checked.suggestion.unwrap();
    assert_eq!(
        suggestion.why,
        Why::Contacts {
            using: 5,
            with_radio: 5
        }
    );
    assert_eq!(suggestion.settings, UPPER_BAND.with_power(10));
    assert!(suggestion.changes);
    // A preset outside every band: flagged, and contacts on it are ignored for the community's preset.
    let checked = check(USA.with_power(22), Some("DK"), &[USA; 5]);
    assert_eq!(checked.legal, Legal::OutsideBands);
    let suggestion = checked.suggestion.unwrap();
    assert!(matches!(suggestion.why, Why::Community { .. }));
    assert_eq!(suggestion.settings, EU_NARROW.with_power(22));
}

#[test]
fn the_consensus_needs_two_contacts_and_half_of_them() {
    let current = EU_WIDE.with_power(14);
    let why = |contacts: &[Preset]| {
        let suggestion = check(current, Some("NL"), contacts).suggestion.unwrap();
        (Preset::of(&suggestion.settings), suggestion.why)
    };
    let community = |preset: Preset| {
        (
            preset,
            Why::Community {
                country: "Netherlands".to_owned(),
                source_title: community_title("NL"),
                source_url: presets()
                    .country("NL")
                    .unwrap()
                    .community
                    .as_ref()
                    .unwrap()
                    .source
                    .url
                    .clone(),
            },
        )
    };
    // No contact, or one: the country's community preset.
    assert_eq!(why(&[]), community(NETHERLANDS));
    assert_eq!(why(&[EU_NARROW]), community(NETHERLANDS));
    // Two on the same preset.
    assert_eq!(
        why(&[EU_NARROW, EU_NARROW]),
        (
            EU_NARROW,
            Why::Contacts {
                using: 2,
                with_radio: 2
            }
        )
    );
    // Many: 8 of 9.
    let mut nine = vec![EU_NARROW; 8];
    nine.push(EU_WIDE);
    assert_eq!(
        why(&nine),
        (
            EU_NARROW,
            Why::Contacts {
                using: 8,
                with_radio: 9
            }
        )
    );
    // Exactly half is enough; less than half isn't.
    assert_eq!(
        why(&[EU_NARROW, EU_NARROW, NETHERLANDS, EU_WIDE]).1,
        Why::Contacts {
            using: 2,
            with_radio: 4
        }
    );
    assert_eq!(
        why(&[EU_NARROW, NETHERLANDS, EU_WIDE]),
        community(NETHERLANDS)
    );
}

/// The title of the community source of `code`.
fn community_title(code: &str) -> String {
    presets()
        .country(code)
        .unwrap()
        .community
        .as_ref()
        .unwrap()
        .source
        .title
        .clone()
}

#[test]
fn a_tie_goes_to_the_radio_s_own_preset_then_the_community_s_then_neither() {
    let in_denmark = |current: Preset, contacts: &[Preset]| {
        let suggestion = check(current.with_power(14), Some("DK"), contacts)
            .suggestion
            .unwrap();
        (
            Preset::of(&suggestion.settings),
            suggestion.why,
            suggestion.changes,
        )
    };
    let alt = Preset { sf: 9, ..EU_NARROW };
    // Two against two, the radio on one of them: it stays, and nothing changes.
    assert_eq!(
        in_denmark(EU_WIDE, &[EU_WIDE, EU_WIDE, alt, alt]),
        (
            EU_WIDE,
            Why::Contacts {
                using: 2,
                with_radio: 4
            },
            false
        )
    );
    // The radio on neither, the community's among them: the community's, by the contacts.
    assert_eq!(
        in_denmark(UPPER_BAND, &[EU_NARROW, alt]),
        (
            EU_NARROW,
            Why::Contacts {
                using: 1,
                with_radio: 2
            },
            true
        )
    );
    // Neither: no consensus, and the community's preset for its own reason.
    let (preset, why, _) = in_denmark(UPPER_BAND, &[EU_WIDE, alt]);
    assert_eq!(preset, EU_NARROW);
    assert!(matches!(why, Why::Community { ref country, .. } if country == "Denmark"));
}

#[test]
fn a_contact_on_an_illegal_preset_is_left_out() {
    // Three contacts in Denmark, one on a US preset: two of two legal ones agree.
    let checked = check(
        EU_WIDE.with_power(14),
        Some("DK"),
        &[USA, EU_NARROW, EU_NARROW],
    );
    assert_eq!(
        checked.suggestion.unwrap().why,
        Why::Contacts {
            using: 2,
            with_radio: 2
        }
    );
    // Two US presets and one legal: no consensus, though the illegal ones are the most.
    let checked = check(EU_WIDE.with_power(14), Some("DK"), &[USA, USA, EU_WIDE]);
    assert!(matches!(
        checked.suggestion.unwrap().why,
        Why::Community { .. }
    ));
    // A contact's preset in a band whose power limit the radio is above stays legal: their power isn't known.
    let checked = check(
        EU_WIDE.with_power(14),
        Some("DK"),
        &[UPPER_BAND, UPPER_BAND],
    );
    let suggestion = checked.suggestion.unwrap();
    assert_eq!(Preset::of(&suggestion.settings), UPPER_BAND);
    // The radio's 14 dBm is above that band's 13.97: lowered.
    assert_eq!(suggestion.settings.tx_power_dbm, 10);
}

#[test]
fn the_community_preset_is_the_fallback_and_otherwise_nothing() {
    // Denmark: meshguide.dk.
    let checked = check(EU_WIDE.with_power(14), Some("DK"), &[]);
    let suggestion = checked.suggestion.unwrap();
    assert_eq!(Preset::of(&suggestion.settings), EU_NARROW);
    assert_eq!(suggestion.preset_name.as_deref(), Some("EU/UK (Narrow)"));
    match suggestion.why {
        Why::Community {
            country,
            source_url,
            ..
        } => {
            assert_eq!(country, "Denmark");
            assert_eq!(source_url.as_deref(), Some("https://meshguide.dk"));
        }
        other => panic!("{other:?}"),
    }
    // Sweden has no community preset: nothing, though its legal limits are known and the radio is inside them.
    let checked = check(EU_WIDE.with_power(14), Some("SE"), &[]);
    assert!(!checked.legal.outside());
    assert_eq!(checked.suggestion, None);
    // Japan has no legal bands, so nothing is suggested, not even the contacts' preset. No country: the same.
    assert_eq!(
        check(EU_WIDE.with_power(14), Some("JP"), &[EU_NARROW; 3]).suggestion,
        None
    );
    assert_eq!(
        check(EU_WIDE.with_power(14), None, &[EU_NARROW; 3]).suggestion,
        None
    );
    // A Meshtastic radio gets no MeshCore preset.
    let meshtastic = check_settings(
        presets(),
        Mesh::Meshtastic,
        EU_WIDE.with_power(14),
        Some("DK"),
        &[],
    );
    assert_eq!(meshtastic.suggestion, None);
    // A radio set as suggested already: nothing changes.
    let checked = check(EU_NARROW.with_power(22), Some("DK"), &[]);
    assert!(!checked.suggestion.unwrap().changes);
}

#[test]
fn power_is_the_radio_s_own_unless_above_the_chosen_band_s_limit() {
    let dk = denmark();
    // 22 dBm in 869.4–869.65 MHz (26.98): kept.
    assert_eq!(suggested_power(dk, EU_NARROW, 22), (22, PowerChoice::Kept));
    // 22 dBm in 869.7–870 MHz (13.97): 13.97 less 3 dB, rounded down.
    assert_eq!(
        suggested_power(dk, UPPER_BAND, 22),
        (
            10,
            PowerChoice::BelowLimit {
                max_power_dbm: 13.97
            }
        )
    );
    assert_eq!(suggested_power(dk, UPPER_BAND, 13), (13, PowerChoice::Kept));
    // A band whose maximum the list doesn't know: at most 10 dBm.
    let us = presets().country("US").unwrap();
    assert_eq!(suggested_power(us, USA, 22), (10, PowerChoice::Default));
    assert_eq!(suggested_power(us, USA, 7), (7, PowerChoice::Kept));
}

#[test]
fn power_is_never_raised_from_contacts_or_the_community() {
    // A radio at 2 dBm stays at 2 dBm, whatever its contacts or the community use.
    for contacts in [&[][..], &[EU_NARROW, EU_NARROW, EU_NARROW][..]] {
        let suggestion = check(EU_WIDE.with_power(2), Some("DK"), contacts)
            .suggestion
            .unwrap();
        assert_eq!(suggestion.settings.tx_power_dbm, 2);
        assert_eq!(suggestion.power, PowerChoice::Kept);
    }
    // The contacts' records carry no power at all: a record's radio has frequency, bandwidth, SF and CR only.
    let preset = Preset::of(&EU_NARROW.with_power(30));
    assert_eq!(preset, EU_NARROW);
}

#[test]
fn a_suggestion_is_never_outside_the_legal_limits() {
    let contact_sets: [&[Preset]; 5] = [
        &[],
        &[USA, USA, USA],
        &[UPPER_BAND, UPPER_BAND],
        &[EU_WIDE, EU_WIDE, EU_NARROW],
        &[NETHERLANDS, EU_NARROW],
    ];
    for code in [
        "DK", "SE", "NO", "FI", "DE", "NL", "GB", "US", "CA", "AU", "NZ", "BR", "JP",
    ] {
        for current in [EU_NARROW, UPPER_BAND, USA, EU_WIDE] {
            for power in [2, 14, 22, 30] {
                for contacts in contact_sets {
                    let checked = check(current.with_power(power), Some(code), contacts);
                    if let Some(suggestion) = checked.suggestion {
                        let country = presets().country(code);
                        assert!(
                            may_apply(country, &suggestion.settings),
                            "{code} {current:?} {power} {contacts:?}: {suggestion:?}"
                        );
                        assert!(suggestion.settings.tx_power_dbm <= power);
                    }
                }
            }
        }
    }
}

#[test]
fn only_legal_settings_may_be_applied() {
    let dk = Some(denmark());
    assert!(may_apply(dk, &EU_NARROW.with_power(22)));
    assert!(!may_apply(dk, &UPPER_BAND.with_power(22)));
    assert!(may_apply(dk, &UPPER_BAND.with_power(13)));
    assert!(!may_apply(dk, &USA.with_power(5)));
    let us = presets().country("US");
    assert!(may_apply(us, &USA.with_power(DEFAULT_POWER_DBM)));
    assert!(!may_apply(us, &USA.with_power(DEFAULT_POWER_DBM + 1)));
    assert!(!may_apply(
        presets().country("JP"),
        &EU_NARROW.with_power(1)
    ));
    assert!(!may_apply(None, &EU_NARROW.with_power(1)));
}
