// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/radio/mock.rs. White Noise has no radio.
//! Mock radios on a mock mesh: the [`Radio`] interface without hardware, for tests and for
//! interface work. [`MockPorts`] plugs them into mock USB ports, for pairing.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use tokio::sync::broadcast;

use super::{
    ContactKind, EVENT_BUFFER, Mesh, MeshtasticInfo, Port, Radio, RadioChannel, RadioContact,
    RadioError, RadioEvent, RadioInfo, RadioPorts, RadioSettings, Sent, check_text, key_prefix,
};

/// The settings a mock radio reports unless it is given others: MeshCore's EU/UK narrow preset.
pub const MOCK_SETTINGS: RadioSettings = RadioSettings {
    frequency_mhz: 869.618,
    bandwidth_khz: 62.5,
    spreading_factor: 8,
    coding_rate: 8,
    tx_power_dbm: 22,
};
/// The settings of a mock Meshtastic radio: the LongFast preset in the EU_868 region.
const MOCK_MESHTASTIC_SETTINGS: RadioSettings = RadioSettings {
    frequency_mhz: 869.525,
    bandwidth_khz: 250.0,
    spreading_factor: 11,
    coding_rate: 5,
    tx_power_dbm: 22,
};
/// How long a mock radio says a confirmation may take.
const ACK_TIMEOUT: Duration = Duration::from_secs(5);

/// A mesh of mock radios. Every radio on it hears every other one in range, and holds the others
/// as contacts. Clones share one mesh.
#[derive(Clone, Default)]
pub struct MockMesh {
    state: Arc<Mutex<MeshState>>,
}

#[derive(Default)]
struct MeshState {
    radios: BTreeMap<String, Node>,
    /// Radios whose messages are lost, both ways.
    out_of_range: BTreeSet<String>,
    /// The hops of the routes radios know, by the radio that knows it and the contact it leads to. Other routes are
    /// unknown.
    routes: BTreeMap<(String, String), u8>,
    next_ack: u32,
}

/// What a mock radio does when the app sets its settings ([`MockMesh::on_settings`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SettingsAnswer {
    /// Takes them, as a radio does.
    #[default]
    Take,
    /// Refuses, as a radio does with settings it doesn't support.
    Refuse,
    /// Says yes and keeps its own, so that reading back finds the old ones.
    Ignore,
}

struct Node {
    mesh: Mesh,
    name: String,
    settings: RadioSettings,
    events: broadcast::Sender<RadioEvent>,
    connected: bool,
    on_settings: SettingsAnswer,
    /// How many times the app set its settings.
    settings_set: u32,
    /// Its channels, by index: their names. Radios hear each other's channel messages on channels of the same name,
    /// as real ones do on channels of the same key.
    channels: BTreeMap<u8, String>,
    /// The channel messages it sent, as `(index, text)`, in order: also those nobody heard.
    channel_sent: Vec<(u8, String)>,
}

/// The channel every MeshCore radio comes with, in slot 0: MeshCore's "Public", whose key is well known.
pub const PUBLIC_CHANNEL: &str = "Public";

impl MockMesh {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a connected radio called `name`, with [`MOCK_SETTINGS`]. Its key is made from the
    /// name and its place on the mesh, so a test can predict nothing else about it.
    pub fn radio(&self, name: &str) -> MockRadio {
        self.radio_with(name, MOCK_SETTINGS)
    }

    /// Adds a connected radio called `name` that reports `settings`. The mock mesh carries its
    /// messages whatever the settings; telling which radios can hear each other is the back
    /// end's job.
    pub fn radio_with(&self, name: &str, settings: RadioSettings) -> MockRadio {
        self.add(Mesh::MeshCore, name, settings)
    }

    /// Adds a connected radio called `name` that says it runs Meshtastic, for records and
    /// keys: the app sends nothing through it. The mock mesh still hands it whatever is sent to
    /// it.
    pub fn meshtastic_radio(&self, name: &str) -> MockRadio {
        self.add(Mesh::Meshtastic, name, MOCK_MESHTASTIC_SETTINGS)
    }

    fn add(&self, mesh: Mesh, name: &str, settings: RadioSettings) -> MockRadio {
        let mut state = self.state();
        let mut key = [0u8; 32];
        let number = u64::try_from(state.radios.len()).unwrap_or(u64::MAX) + 1;
        key[..8].copy_from_slice(&number.to_be_bytes());
        for (slot, byte) in key[8..].iter_mut().zip(name.bytes()) {
            *slot = byte;
        }
        let public_key = hex::encode(key);
        let (events, _) = broadcast::channel(EVENT_BUFFER);
        state.radios.insert(
            public_key.clone(),
            Node {
                mesh,
                name: name.to_owned(),
                settings,
                events,
                connected: true,
                on_settings: SettingsAnswer::Take,
                settings_set: 0,
                channels: if mesh == Mesh::MeshCore {
                    BTreeMap::from([(0, PUBLIC_CHANNEL.to_owned())])
                } else {
                    BTreeMap::new()
                },
                channel_sent: Vec::new(),
            },
        );
        MockRadio {
            mesh: self.clone(),
            public_key,
        }
    }

    /// Takes the radio with `public_key` out of range, or brings it back. Messages to and from a
    /// radio out of range are sent but never arrive.
    pub fn set_in_range(&self, public_key: &str, in_range: bool) {
        let mut state = self.state();
        if in_range {
            state.out_of_range.remove(public_key);
        } else {
            state.out_of_range.insert(public_key.to_owned());
        }
    }

    /// Gives the radio `holder` a route of `hops` to the radio `contact`, or takes it away with None, as when the radio
    /// learns a route or loses one: `holder` reports [`RadioEvent::RouteChanged`].
    pub fn set_route(&self, holder: &str, contact: &str, hops: Option<u8>) {
        let mut state = self.state();
        let key = (holder.to_owned(), contact.to_owned());
        match hops {
            Some(hops) => state.routes.insert(key, hops),
            None => state.routes.remove(&key),
        };
        if let Some(node) = state.radios.get(holder)
            && node.connected
        {
            let _ = node.events.send(RadioEvent::RouteChanged {
                public_key: contact.to_owned(),
            });
        }
    }

    /// What the radio with `public_key` does from now on when the app sets its settings.
    pub fn on_settings(&self, public_key: &str, answer: SettingsAnswer) {
        if let Some(node) = self.state().radios.get_mut(public_key) {
            node.on_settings = answer;
        }
    }

    /// The settings of the radio with `public_key` now, and how many times the app set them.
    pub fn settings(&self, public_key: &str) -> Option<(RadioSettings, u32)> {
        self.state()
            .radios
            .get(public_key)
            .map(|node| (node.settings, node.settings_set))
    }

    /// Sets up the channels of the radio with `public_key`, by index, in place of those it had: as someone does with
    /// another app. The app itself never changes a radio's channels.
    pub fn set_channels(&self, public_key: &str, channels: &[(u8, &str)]) {
        if let Some(node) = self.state().radios.get_mut(public_key) {
            node.channels = channels
                .iter()
                .map(|(index, name)| (*index, (*name).to_owned()))
                .collect();
        }
    }

    /// The channel messages the radio with `public_key` sent, as `(index, text)`, in order.
    pub fn channel_sent(&self, public_key: &str) -> Vec<(u8, String)> {
        self.state()
            .radios
            .get(public_key)
            .map(|node| node.channel_sent.clone())
            .unwrap_or_default()
    }

    /// Opens the link to the radio with `public_key`, or drops it, as when its port is opened or
    /// its cable pulled.
    fn set_connected(&self, public_key: &str, connected: bool) {
        let mut state = self.state();
        if let Some(node) = state.radios.get_mut(public_key)
            && node.connected != connected
        {
            node.connected = connected;
            if !connected {
                let _ = node.events.send(RadioEvent::Disconnected);
            }
        }
    }

    fn state(&self) -> MutexGuard<'_, MeshState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// A radio on a [`MockMesh`].
pub struct MockRadio {
    mesh: MockMesh,
    public_key: String,
}

impl MockRadio {
    /// The radio's public key, in hex.
    pub fn public_key(&self) -> &str {
        &self.public_key
    }

    /// Makes the radio announce itself: every other connected radio hears it.
    pub fn advertise(&self) {
        let state = self.mesh.state();
        if state.out_of_range.contains(&self.public_key) {
            return;
        }
        for (key, node) in &state.radios {
            if key != &self.public_key && node.connected {
                let _ = node.events.send(RadioEvent::ContactHeard {
                    public_key: self.public_key.clone(),
                });
            }
        }
    }

    fn hops_in(&self, state: &MeshState, contact: &str) -> Option<u8> {
        state
            .routes
            .get(&(self.public_key.clone(), contact.to_owned()))
            .copied()
    }

    fn connected(&self, state: &MeshState) -> Result<(), RadioError> {
        match state.radios.get(&self.public_key) {
            Some(node) if node.connected => Ok(()),
            _ => Err(RadioError::NotConnected),
        }
    }
}

#[async_trait]
impl Radio for MockRadio {
    fn mesh(&self) -> Mesh {
        self.mesh.state().radios[&self.public_key].mesh
    }

    async fn info(&self) -> Result<RadioInfo, RadioError> {
        let state = self.mesh.state();
        self.connected(&state)?;
        let node = &state.radios[&self.public_key];
        let meshtastic = (node.mesh == Mesh::Meshtastic).then(|| MeshtasticInfo {
            // The radio's place on the mesh, which its key starts with.
            node_num: u32::from_str_radix(&self.public_key[8..16], 16).unwrap_or_default(),
            preset: Some("LONG_FAST".to_owned()),
            region: Some("EU_868".to_owned()),
        });
        Ok(RadioInfo {
            mesh: node.mesh,
            public_key: self.public_key.clone(),
            name: node.name.clone(),
            settings: node.settings,
            firmware: Some("mock".to_owned()),
            model: Some("Mock radio".to_owned()),
            meshtastic,
        })
    }

    async fn contacts(&self) -> Result<Vec<RadioContact>, RadioError> {
        let state = self.mesh.state();
        self.connected(&state)?;
        Ok(state
            .radios
            .iter()
            .filter(|(key, _)| **key != self.public_key)
            .map(|(key, node)| RadioContact {
                public_key: key.clone(),
                name: node.name.clone(),
                kind: ContactKind::Chat,
                last_heard: None,
                hops: self.hops_in(&state, key),
            })
            .collect())
    }

    fn hops(&self, public_key: &str) -> Option<u8> {
        self.hops_in(&self.mesh.state(), &public_key.to_ascii_lowercase())
    }

    /// A mock radio holds every other radio on its mesh already, so there is nothing to add or
    /// take off. Tests of the contact list use fake radios (`peoples-chat-fake-radio`).
    async fn set_contact(&self, _public_key: &str, _name: &str) -> Result<(), RadioError> {
        self.connected(&self.mesh.state())
    }

    async fn remove_contact(&self, _public_key: &str) -> Result<(), RadioError> {
        self.connected(&self.mesh.state())
    }

    async fn send_text(&self, to: &str, text: &str) -> Result<Sent, RadioError> {
        check_text(text)?;
        let mut state = self.mesh.state();
        self.connected(&state)?;
        let Some(recipient) = state.radios.get(to) else {
            return Err(RadioError::UnknownContact(to.to_owned()));
        };
        let recipient_events = recipient.events.clone();
        let reaches = recipient.connected
            && !state.out_of_range.contains(to)
            && !state.out_of_range.contains(&self.public_key);
        state.next_ack += 1;
        let ack = format!("{:08x}", state.next_ack);

        if reaches {
            let _ = recipient_events.send(RadioEvent::TextReceived {
                from_prefix: key_prefix(&self.public_key),
                from: Some(self.public_key.clone()),
                text: text.to_owned(),
                sent_at: now_ms() / 1000 * 1000,
                snr: Some(9.5),
                // The hops of the sender's route, as a packet flooded along it would have collected.
                hops: self.hops_in(&state, to),
            });
            let _ = state.radios[&self.public_key]
                .events
                .send(RadioEvent::Delivered { ack: ack.clone() });
        }
        Ok(Sent {
            ack,
            timeout: ACK_TIMEOUT,
        })
    }

    async fn channels(&self) -> Result<Vec<RadioChannel>, RadioError> {
        let state = self.mesh.state();
        self.connected(&state)?;
        Ok(state.radios[&self.public_key]
            .channels
            .iter()
            .map(|(index, name)| RadioChannel {
                index: *index,
                name: name.clone(),
            })
            .collect())
    }

    /// Every other connected radio in range with a channel of the same name hears `Name: text` on it, at its own index.
    async fn send_channel_text(&self, channel: u8, text: &str) -> Result<(), RadioError> {
        check_text(text)?;
        let mut state = self.mesh.state();
        self.connected(&state)?;
        let sender = &state.radios[&self.public_key];
        let Some(name) = sender.channels.get(&channel).cloned() else {
            return Err(RadioError::UnknownChannel(channel));
        };
        let on_air = format!("{}: {text}", sender.name);
        let sent_at = now_ms() / 1000 * 1000;
        if !state.out_of_range.contains(&self.public_key) {
            for (key, node) in &state.radios {
                if key == &self.public_key || !node.connected || state.out_of_range.contains(key) {
                    continue;
                }
                for (index, _) in node.channels.iter().filter(|(_, held)| **held == name) {
                    let _ = node.events.send(RadioEvent::ChannelTextReceived {
                        channel: *index,
                        text: on_air.clone(),
                        sent_at,
                        snr: Some(9.5),
                        hops: Some(0),
                    });
                }
            }
        }
        if let Some(node) = state.radios.get_mut(&self.public_key) {
            node.channel_sent.push((channel, text.to_owned()));
        }
        Ok(())
    }

    fn events(&self) -> broadcast::Receiver<RadioEvent> {
        self.mesh.state().radios[&self.public_key]
            .events
            .subscribe()
    }

    async fn set_settings(&self, settings: &RadioSettings) -> Result<(), RadioError> {
        let mut state = self.mesh.state();
        self.connected(&state)?;
        let node = state
            .radios
            .get_mut(&self.public_key)
            .ok_or(RadioError::NotConnected)?;
        node.settings_set += 1;
        match node.on_settings {
            SettingsAnswer::Take => node.settings = *settings,
            SettingsAnswer::Refuse => {
                return Err(RadioError::Refused("illegal argument".to_owned()));
            }
            SettingsAnswer::Ignore => {}
        }
        Ok(())
    }

    async fn disconnect(&self) -> Result<(), RadioError> {
        let mut state = self.mesh.state();
        let node = state
            .radios
            .get_mut(&self.public_key)
            .ok_or(RadioError::NotConnected)?;
        if node.connected {
            node.connected = false;
            let _ = node.events.send(RadioEvent::Disconnected);
        }
        Ok(())
    }
}

/// Mock USB ports with mock radios plugged in: pairing without hardware. Clones share the
/// ports.
#[derive(Clone, Default)]
pub struct MockPorts {
    ports: Arc<Mutex<BTreeMap<String, MockPort>>>,
    opened: Arc<Mutex<Vec<String>>>,
}

struct MockPort {
    description: String,
    serial_number: String,
    /// The radio on the port: its mesh and public key. `None` for a device that isn't a radio.
    radio: Option<(MockMesh, String)>,
}

impl MockPorts {
    pub fn new() -> Self {
        Self::default()
    }

    /// Plugs `radio` in at `path`. The port is listed as a "Mock radio" with a serial number that
    /// goes with the radio, and opening it reaches the radio with its link open.
    pub fn plug(&self, path: &str, radio: &MockRadio) {
        self.ports().insert(
            path.to_owned(),
            MockPort {
                description: "Mock radio".to_owned(),
                serial_number: format!("MOCK-{}", &radio.public_key[..16]),
                radio: Some((radio.mesh.clone(), radio.public_key.clone())),
            },
        );
    }

    /// Plugs in a device at `path` that isn't a radio. Opening it times out, as with a device
    /// that doesn't speak MeshCore's companion protocol.
    pub fn plug_other(&self, path: &str, description: &str) {
        self.ports().insert(
            path.to_owned(),
            MockPort {
                description: description.to_owned(),
                serial_number: format!("OTHER-{path}"),
                radio: None,
            },
        );
    }

    /// Unplugs whatever is at `path`, as when its cable is pulled or the radio restarts. The port
    /// goes, and a radio on it loses its link.
    pub fn unplug(&self, path: &str) {
        let removed = self.ports().remove(path);
        if let Some(MockPort {
            radio: Some((mesh, public_key)),
            ..
        }) = removed
        {
            mesh.set_connected(&public_key, false);
        }
    }

    /// The paths of the ports opened so far, in order.
    pub fn opened(&self) -> Vec<String> {
        self.opened
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn ports(&self) -> MutexGuard<'_, BTreeMap<String, MockPort>> {
        self.ports.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[async_trait]
impl RadioPorts for MockPorts {
    async fn list(&self) -> Result<Vec<Port>, RadioError> {
        Ok(self
            .ports()
            .iter()
            .map(|(path, port)| Port {
                path: path.clone(),
                description: Some(port.description.clone()),
                serial_number: Some(port.serial_number.clone()),
                signal_dbm: None,
            })
            .collect())
    }

    async fn open(&self, path: &str) -> Result<Arc<dyn Radio>, RadioError> {
        self.opened
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(path.to_owned());
        let ports = self.ports();
        let port = ports
            .get(path)
            .ok_or_else(|| RadioError::Link(format!("{path}: no such port")))?;
        let Some((mesh, public_key)) = &port.radio else {
            return Err(RadioError::Timeout);
        };
        mesh.set_connected(public_key, true);
        Ok(Arc::new(MockRadio {
            mesh: mesh.clone(),
            public_key: public_key.clone(),
        }))
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis().try_into().unwrap_or(u64::MAX))
}
