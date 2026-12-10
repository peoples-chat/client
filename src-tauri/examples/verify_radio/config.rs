// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/examples/verify_radio/config.rs. Brian allowed taking the
// radio code from main (2026-12-03). White Noise has no radio.
//! The lab as `radios.toml` describes it: the preset every radio must be on, and the radios, on USB or through the
//! Mac's Bluetooth bridge.
//!
//! The harness only reads this file. Fields it doesn't need are ignored.

use std::path::Path;

use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
pub struct Config {
    pub lab: Preset,
    #[serde(rename = "radio", default)]
    pub radios: Vec<RadioEntry>,
}

/// What every radio in the lab must be set to before anything is sent.
#[derive(Clone, Debug, Deserialize)]
pub struct Preset {
    #[serde(default)]
    pub preset: String,
    pub frequency_mhz: f64,
    pub bandwidth_khz: f64,
    pub spreading_factor: u8,
    pub coding_rate: u8,
    pub max_tx_power_dbm: u8,
    /// The TCP port on 127.0.0.1 where the Bluetooth bridge offers its radio ([`DEFAULT_BRIDGE_PORT`] when not given).
    pub bridge_port: Option<u16>,
}

/// Where the Mac's Bluetooth bridge (`ble-bridge --lab radios.toml`) listens unless `[lab]` says otherwise.
pub const DEFAULT_BRIDGE_PORT: u16 = 5535;

impl Preset {
    pub fn bridge_port(&self) -> u16 {
        self.bridge_port.unwrap_or(DEFAULT_BRIDGE_PORT)
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct RadioEntry {
    pub label: String,
    /// `"ble"` for the radio the Bluetooth bridge connects. Other values (`"usb-a"`) only name the radio's part.
    pub role: Option<String>,
    /// A USB radio's serial number. A radio with neither this nor the `ble` role is listed and left alone.
    pub usb_serial: Option<String>,
    /// A Bluetooth radio's advertised name: the bridge connects the radio of this name.
    pub ble_name: Option<String>,
    /// The firmware version the radio must report.
    pub firmware: String,
    /// The radio's public key in hex, checked when given.
    pub public_key: Option<String>,
    /// Where `uhubctl` switches the radio's power: `<hub location>:<port>`. A value in angle brackets says why there is
    /// none.
    pub hub_port: Option<String>,
}

/// A port of a hub that `uhubctl` can switch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HubPort {
    pub location: String,
    pub port: u8,
}

/// How the harness reaches a radio.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Via<'a> {
    /// On a USB port with this serial number.
    Usb(&'a str),
    /// Through the Bluetooth bridge's TCP port.
    Bridge,
    /// Neither: listed and left alone.
    Nowhere,
}

/// What kind of radio `--pair` asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Usb,
    Ble,
}

/// Which two radios the over-the-air tests use.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pair {
    /// The first radios of each kind, in the file's order: `--pair usb,ble`.
    Kinds([Kind; 2]),
    /// By label: `--radios R1,R3`.
    Labels([String; 2]),
}

impl Default for Pair {
    /// The first two USB radios.
    fn default() -> Self {
        Pair::Kinds([Kind::Usb, Kind::Usb])
    }
}

impl Pair {
    /// `--pair usb,ble`: two kinds.
    pub fn kinds(text: &str) -> Result<Self, String> {
        let [first, second] = two(text, "--pair", "usb,ble")?;
        let kind = |name: &str| match name.to_ascii_lowercase().as_str() {
            "usb" => Ok(Kind::Usb),
            "ble" => Ok(Kind::Ble),
            _ => Err(format!("--pair takes usb or ble, not {name:?}")),
        };
        Ok(Pair::Kinds([kind(&first)?, kind(&second)?]))
    }

    /// `--radios R1,R3`: two labels.
    pub fn labels(text: &str) -> Result<Self, String> {
        let [first, second] = two(text, "--radios", "R1,R3")?;
        Ok(Pair::Labels([first, second]))
    }
}

fn two(text: &str, flag: &str, example: &str) -> Result<[String; 2], String> {
    let parts: Vec<&str> = text.split(',').map(str::trim).collect();
    match parts[..] {
        [first, second] if !first.is_empty() && !second.is_empty() => {
            Ok([first.to_owned(), second.to_owned()])
        }
        _ => Err(format!(
            "{flag} takes two radios with a comma between them, such as {example}, not {text:?}"
        )),
    }
}

impl Config {
    /// The two radios `pair` names, in its order: each on USB or the bridge, and not the same one twice.
    pub fn pair(&self, pair: &Pair) -> Result<[&RadioEntry; 2], String> {
        let reachable = self
            .radios
            .iter()
            .filter(|radio| radio.via() != Via::Nowhere);
        let [first, second] = match pair {
            Pair::Kinds(kinds) => {
                let of = |kind: Kind| {
                    reachable
                        .clone()
                        .filter(move |radio| radio.kind() == Some(kind))
                };
                let mut chosen = Vec::new();
                for kind in kinds {
                    let taken = kinds[..chosen.len()].iter().filter(|k| *k == kind).count();
                    let radio = of(*kind).nth(taken).ok_or_else(|| {
                        let wanted = kinds.iter().filter(|k| *k == kind).count();
                        let name = match kind {
                            Kind::Usb => "USB radios (usb_serial)",
                            Kind::Ble => "Bluetooth radios (role = \"ble\")",
                        };
                        format!(
                            "the pair needs {wanted} {name}, and radios.toml has {}",
                            of(*kind).count()
                        )
                    })?;
                    chosen.push(radio);
                }
                [chosen[0], chosen[1]]
            }
            Pair::Labels(labels) => {
                let find = |label: &String| {
                    let radio = self
                        .radios
                        .iter()
                        .find(|radio| radio.label.eq_ignore_ascii_case(label))
                        .ok_or_else(|| format!("radios.toml has no radio labelled {label}"))?;
                    if radio.via() == Via::Nowhere {
                        return Err(format!(
                            "{}: neither on USB (usb_serial) nor on the Bluetooth bridge (role = \"ble\")",
                            radio.label
                        ));
                    }
                    Ok(radio)
                };
                [find(&labels[0])?, find(&labels[1])?]
            }
        };
        if std::ptr::eq(first, second) {
            return Err(format!("the pair names {} twice", first.label));
        }
        Ok([first, second])
    }
}

impl RadioEntry {
    /// How the harness reaches it: the `ble` role goes through the bridge, a USB serial number over USB.
    pub fn via(&self) -> Via<'_> {
        if self.role.as_deref() == Some("ble") {
            Via::Bridge
        } else if let Some(serial) = &self.usb_serial {
            Via::Usb(serial)
        } else {
            Via::Nowhere
        }
    }

    fn kind(&self) -> Option<Kind> {
        match self.via() {
            Via::Usb(_) => Some(Kind::Usb),
            Via::Bridge => Some(Kind::Ble),
            Via::Nowhere => None,
        }
    }

    /// What the app's link to the radio is called in the run's lines.
    pub fn link_name(&self) -> &'static str {
        match self.via() {
            Via::Bridge => "connection to the Bluetooth bridge",
            Via::Usb(_) | Via::Nowhere => "serial port",
        }
    }

    /// Where the radio's power is switched, if anywhere.
    pub fn hub(&self) -> Result<Option<HubPort>, String> {
        let Some(text) = self.hub_port.as_deref().map(str::trim) else {
            return Ok(None);
        };
        if text.is_empty() || placeholder(text) {
            return Ok(None);
        }
        text.rsplit_once(':')
            .and_then(|(location, port)| {
                // uhubctl names hubs like `1-1.4`. A leading `-` would read as an option.
                let named = location.starts_with(|c: char| c.is_ascii_digit())
                    && location
                        .chars()
                        .all(|c| c.is_ascii_digit() || c == '-' || c == '.');
                let port = port.parse().ok().filter(|&port| port > 0)?;
                named.then(|| HubPort {
                    location: location.to_owned(),
                    port,
                })
            })
            .map(Some)
            .ok_or_else(|| {
                format!(
                    "{}: hub_port {text:?} isn't <hub location>:<port>, such as \"1-1.4:2\"",
                    self.label
                )
            })
    }
}

fn placeholder(text: &str) -> bool {
    text.starts_with('<')
}

/// Reads and checks the lab file.
pub fn load(path: &Path) -> Result<Config, String> {
    let text = std::fs::read_to_string(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => format!(
            "No radio lab file at {}. Set RADIOS_TOML to the lab's radios.toml.",
            path.display()
        ),
        _ => format!("Could not read {}: {error}", path.display()),
    })?;
    parse(&text).map_err(|error| format!("{}: {error}", path.display()))
}

pub fn parse(text: &str) -> Result<Config, String> {
    let config: Config = toml::from_str(text).map_err(|error| error.to_string())?;
    if !config.radios.iter().any(|radio| radio.usb_serial.is_some()) {
        return Err("no [[radio]] has a usb_serial, so there is no USB radio to test".to_owned());
    }
    let mut labels = Vec::new();
    let mut serials = Vec::new();
    let mut bridged = None;
    for radio in &config.radios {
        if labels.contains(&&radio.label) {
            return Err(format!("two radios are labelled {}", radio.label));
        }
        labels.push(&radio.label);
        let serial = match radio.via() {
            Via::Usb(serial) => serial,
            Via::Bridge => {
                // The bridge connects one radio, the one its ble_name names.
                if let Some(other) = bridged.replace(&radio.label) {
                    return Err(format!(
                        "{other} and {} both have role = \"ble\", and the Bluetooth bridge connects one radio",
                        radio.label
                    ));
                }
                if radio.firmware.trim().is_empty() || placeholder(&radio.firmware) {
                    return Err(format!("{}: firmware isn't filled in", radio.label));
                }
                continue;
            }
            Via::Nowhere => continue,
        };
        for (field, value) in [
            ("usb_serial", serial),
            ("firmware", radio.firmware.as_str()),
        ] {
            if value.trim().is_empty() || placeholder(value) {
                return Err(format!("{}: {field} isn't filled in", radio.label));
            }
        }
        let serial = serial.to_ascii_uppercase();
        if serials.contains(&serial) {
            return Err(format!("{}: another radio has its usb_serial", radio.label));
        }
        serials.push(serial);
        radio.hub()?;
    }
    Ok(config)
}
