// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#486). White Noise has no radio.
//! The paired radio's settings, checked against the law, the contacts and the country ([`super::super::settings`]), and
//! changed when the person asks (docs/radio.md, "Checking the radio's settings"). Nothing is changed by itself.

use std::sync::Arc;

use super::*;
use crate::radio::settings::{Preset, Presets, SettingsCheck, check_settings, may_apply};
use crate::radio::{RadioSettings, store::Pairing};

/// What came of setting the radio's settings.
#[derive(Clone, Debug, PartialEq)]
pub enum ApplyOutcome {
    /// The radio took them: what it read back, the same. The account's record in each direct chat follows.
    Applied(RadioSettings),
    /// Outside the country's legal limits, or the limits aren't known: nothing was sent to the radio.
    NotAllowed,
    /// No radio is paired, its link is down, or it doesn't run MeshCore: nothing was sent.
    NoRadio,
    /// The radio refused, didn't answer, or its link went: the record is as it was.
    Failed(ApplyProblem),
    /// The radio said yes, but reading it back found other settings: these. The record is as it was.
    NotTaken(RadioSettings),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApplyProblem {
    Refused,
    NoAnswer,
    LinkLost,
}

impl ApplyProblem {
    fn of(error: &RadioError) -> Self {
        match error {
            RadioError::Timeout => Self::NoAnswer,
            RadioError::NotConnected
            | RadioError::Link(_)
            | RadioError::Bluetooth(_)
            | RadioError::UsbRefused => Self::LinkLost,
            _ => Self::Refused,
        }
    }
}

impl RadioPath {
    /// The paired radio's settings, checked for the country `country` (ISO 3166-1 alpha-2, the device's region setting)
    /// against the presets of the direct contacts' MeshCore radios. None without a radio in use.
    pub fn check_settings(&self, country: Option<&str>) -> Option<SettingsCheck> {
        let (info, _) = self.radio()?;
        Some(check_settings(
            Presets::bundled(),
            info.mesh,
            info.settings,
            country,
            &self.contact_presets(),
        ))
    }

    /// The presets of the direct contacts' MeshCore radios, one per contact, as their records give them. Their power
    /// isn't in a record, and is never used.
    fn contact_presets(&self) -> Vec<Preset> {
        let records = self.records();
        records
            .contacts_by_mesh()
            .iter()
            .filter(|mesh| mesh.mesh == Mesh::MeshCore)
            .flat_map(|mesh| &mesh.contacts)
            .filter_map(|contact| {
                records
                    .contact_radios(contact)
                    .into_iter()
                    .find(|radio| radio.mesh() == Some(Mesh::MeshCore))
            })
            .map(|radio| Preset {
                freq_khz: radio.radio.freq,
                bw_hz: radio.radio.bw,
                sf: radio.radio.sf,
                cr: radio.radio.cr,
            })
            .collect()
    }

    /// Sets the paired radio to `settings`, after the person confirmed, and reads it back. Only settings inside the legal
    /// limits of `country` are sent. Once the radio took them, the pairing remembers them and every direct chat gets a
    /// record with them, as on pairing; otherwise nothing of the app's changes.
    pub async fn apply_settings(
        &self,
        country: Option<&str>,
        settings: RadioSettings,
    ) -> ApplyOutcome {
        let _one_at_a_time = self.pairing.one_at_a_time.lock().await;
        let radio = self
            .link()
            .as_ref()
            .filter(|link| link.connected && link.info.mesh == Mesh::MeshCore)
            .map(|link| Arc::clone(&link.radio));
        let Some(radio) = radio else {
            return ApplyOutcome::NoRadio;
        };
        let country = country.and_then(|code| Presets::bundled().country(code));
        if !may_apply(country, &settings) {
            log::warn!("settings outside the legal limits were not sent to the radio");
            return ApplyOutcome::NotAllowed;
        }
        if let Err(error) = radio.set_settings(&settings).await {
            log::warn!("the radio didn't take its new settings: {error}");
            return ApplyOutcome::Failed(ApplyProblem::of(&error));
        }
        let info = match radio.info().await {
            Ok(info) => info,
            Err(error) => {
                log::warn!("the radio's new settings could not be read back: {error}");
                return ApplyOutcome::Failed(ApplyProblem::of(&error));
            }
        };
        if !same(&info.settings, &settings) {
            log::warn!("the radio said yes to new settings, and kept others");
            return ApplyOutcome::NotTaken(info.settings);
        }
        log::info!("the radio has its new settings");
        self.took_settings(&radio, &info);
        if let Err(error) = self.records.attach_radio(Arc::clone(&radio)).await {
            // Written on the next refresh, once the radio answers.
            log::warn!("the records wait for the radio: {error}");
        }
        self.reach_changed();
        ApplyOutcome::Applied(info.settings)
    }

    /// The radio in use, `radio`, now reads `info`: the link and the pairing keep it.
    fn took_settings(&self, radio: &Arc<dyn Radio>, info: &RadioInfo) {
        if let Some(link) = self.link().as_mut()
            && Arc::ptr_eq(&link.radio, radio)
        {
            link.info = info.clone();
        }
        let pairing = self.store().pairing().filter(|pairing| {
            pairing
                .radio
                .addr
                .key()
                .eq_ignore_ascii_case(&info.public_key)
        });
        if let Some(pairing) = pairing {
            let pairing = Pairing {
                radio: RecordedRadio::new(info),
                ..pairing
            };
            if let Err(error) = self.store().set_pairing(Some(pairing)) {
                log::warn!("could not remember the radio's new settings: {error}");
            }
        }
        self.tell(RadioUpdate::Radio);
        self.reach_changed();
    }
}

/// Whether the radio read back `read` for `wanted`: the same preset, in whole kHz and Hz, and power.
fn same(read: &RadioSettings, wanted: &RadioSettings) -> bool {
    Preset::of(read) == Preset::of(wanted) && read.tx_power_dbm == wanted.tx_power_dbm
}
