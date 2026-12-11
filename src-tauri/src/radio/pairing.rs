// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/app/pairing.rs, and from core/src/app/radio.rs
// (radio_status, hear, contact_last_heard). Brian allowed taking the radio code from main (2026-12-03). White Noise has no
// radio.
//! Pairing a radio over a cable, or over Bluetooth on Android phones (ble.rs, where a radio a scan finds is a port). The
//! user picks the port their radio is plugged into, and the radio's key becomes their
//! address on the mesh: the records share it with every direct contact (#1028).
//!
//! The path remembers the radio in the account's radio store, and opens it again by itself: when the account's path
//! opens, and after the radio restarts or is plugged in again, on the same port or on another one with the same USB serial
//! number. It only reads the radio's identity and settings, and never changes any of them: what it writes is the radio's
//! contacts (records.rs).

use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;

use super::*;
use crate::radio::store::Pairing;
use crate::radio::{Port, PortLink, RadioPorts, ble};

/// How long the path waits before it looks for the paired radio again after its link dropped. The wait doubles after
/// each look, up to [`LONGEST_RECONNECT_WAIT`].
const FIRST_RECONNECT_WAIT: Duration = Duration::from_secs(1);
/// The longest wait between looks. A look only lists the ports until the radio's own is there, so it costs little.
const LONGEST_RECONNECT_WAIT: Duration = Duration::from_secs(10);
/// How long a link must have held for the looks after its drop to start from [`FIRST_RECONNECT_WAIT`] again. A link that
/// drops sooner goes on from the last wait, so that a link that keeps dropping as it comes back is opened again less and
/// less often, not every second (#488: the Pixel's link was rebuilt five times in seven seconds).
const STEADY_LINK: Duration = Duration::from_secs(60);

/// The wait the looks after a drop grow from: none for a link that held [`STEADY_LINK`] or longer (or that the path
/// didn't open itself), else `last`, the wait of the looks that opened it.
fn grow_from(held: Option<Duration>, last: Duration) -> Duration {
    match held {
        Some(held) if held < STEADY_LINK => last,
        _ => Duration::ZERO,
    }
}
/// How long a contact's radio counts as heard recently: the Radio settings' "Heard recently".
pub const HEARD_RECENTLY_MS: u64 = 24 * 60 * 60 * 1000;
/// How long a contact's radios must have gone unheard for the next time one is heard to count as coming within radio
/// range (#1046): while they are heard more often, they stay in range and nobody is told again. Provisional: a contact's
/// radio announces itself as often as its owner set it to, and the app sends nothing to find out (#52).
pub const OUT_OF_RANGE_AFTER_MS: u64 = 12 * 60 * 60 * 1000;

/// Whether a contact heard at `now_ms`, last heard at `before` (any of their radios), comes within radio range: never heard
/// before, or not for [`OUT_OF_RANGE_AFTER_MS`].
pub fn came_within_range(before: Option<u64>, now_ms: u64) -> bool {
    before.is_none_or(|at| now_ms.saturating_sub(at) >= OUT_OF_RANGE_AFTER_MS)
}

/// Why a radio could not be listed, paired or forgotten. The front end has a sentence for each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RadioPairingProblem {
    /// This device has no ports to pair a radio on: an iPhone (Bluetooth there is a task of its own), or a phone without
    /// Bluetooth Low Energy.
    CantPair,
    /// The port is not listed any more.
    PortGone,
    /// The device on the port didn't answer as a MeshCore companion radio over USB.
    NoAnswer,
    /// The port couldn't be opened: another app may hold it.
    PortBusy,
    /// Anything else, such as the store not being written.
    Failed,
    /// Bluetooth is off on this phone.
    BluetoothOff,
    /// The user didn't allow the app to find and connect to nearby devices.
    NoPermission,
    /// The phone didn't pair with the radio: the PIN dialog was cancelled, or the PIN was wrong.
    NotBonded,
    /// The user didn't let the app use the radio on the phone's USB port: the system's USB dialog (#1072).
    UsbRefused,
}

impl std::fmt::Display for RadioPairingProblem {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::CantPair => "this device can't pair a radio",
            Self::PortGone => "the port is gone",
            Self::NoAnswer => "the device on the port didn't answer",
            Self::PortBusy => "the port could not be opened",
            Self::Failed => "the radio could not be paired",
            Self::BluetoothOff => "Bluetooth is off",
            Self::NoPermission => "the app may not use Bluetooth",
            Self::NotBonded => "the phone didn't pair with the radio",
            Self::UsbRefused => "the app may not use the USB device",
        })
    }
}

/// Whether the link to the paired radio is open.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Connection {
    Connected,
    /// The path is opening it again: when the account's path opened, or after the radio restarted or was unplugged.
    Connecting,
    Disconnected,
}

/// The radio the path uses, or the paired one while it looks for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatusRadio {
    pub radio: RecordedRadio,
    pub connection: Connection,
    /// Where it is plugged in, for one paired over USB.
    pub port: Option<String>,
    /// Its hardware model and firmware version, as it told them when the link opened; None while the path looks for it
    /// or when it didn't tell.
    pub model: Option<String>,
    pub firmware: Option<String>,
    /// Its battery, as the link checks read it last; None until one has, and while the link is down.
    pub battery: Option<Battery>,
}

/// The radio as the Radio settings show it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RadioStatus {
    pub radio: Option<StatusRadio>,
    /// This device can pair a radio: over USB on computers, over Bluetooth on Android phones.
    pub can_pair: bool,
}

/// A contact whose radio the paired radio heard.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeardContact {
    /// Their account key, in hex.
    pub contact: String,
    /// When, in milliseconds since the Unix epoch.
    pub at_ms: u64,
    /// The hops of the route the paired radio knows to the radio heard ([`crate::radio::RadioContact::hops`]): 0 for
    /// one in direct range. None without a route, or while the paired radio isn't connected.
    pub hops: Option<u8>,
}

/// What pairing needs on the path.
#[derive(Default)]
pub(super) struct PairingParts {
    /// Where radios are plugged in, on a device that pairs them over a cable.
    ports: Mutex<Option<Arc<dyn RadioPorts>>>,
    /// Looks for the paired radio while its link is down.
    reconnect: Mutex<Option<JoinHandle<()>>>,
    /// How long to wait between looks, when a test sets it.
    reconnect_wait: Mutex<Option<Duration>>,
    /// When the looks last opened the paired radio, and the wait before that look ([`grow_from`]).
    reopened: Mutex<Option<(std::time::Instant, Duration)>>,
    /// Pairing, forgetting, opening the paired radio again and changing its settings (apply.rs) happen one at a time.
    pub(super) one_at_a_time: tokio::sync::Mutex<()>,
}

impl Drop for PairingParts {
    fn drop(&mut self) {
        if let Some(task) = self
            .reconnect
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
        {
            task.abort();
        }
    }
}

impl RadioPath {
    /// Pairs radios on `ports` from now on, and opens the paired radio there. The app gives the computer's USB serial
    /// ports; tests give mock ones.
    pub fn use_ports(&self, ports: Arc<dyn RadioPorts>) {
        *self.ports_slot() = Some(ports);
        if self.store().pairing().is_some() && !self.paired_radio_connected() {
            self.start_reconnect(Duration::ZERO);
        }
        self.tell(RadioUpdate::Radio);
    }

    /// The ports a radio may be plugged into now: those of `link`, or of every link this device pairs by. On a Mac each link
    /// is listed on its own (#1045), so that a Bluetooth scan neither holds up the USB ports nor fails them.
    pub async fn radio_ports(
        &self,
        link: Option<PortLink>,
    ) -> Result<Vec<Port>, RadioPairingProblem> {
        let ports = self.ports()?;
        let listed = match link {
            Some(link) => ports.list_by(link).await,
            None => ports.list().await,
        };
        listed.map_err(|error| {
            log::warn!("could not list the ports: {error}");
            listing_problem(&error)
        })
    }

    /// How this device reaches radios: none where it can't pair one, USB on Windows and Linux, Bluetooth on a phone, both
    /// on a Mac.
    pub fn port_links(&self) -> Vec<PortLink> {
        self.ports_slot()
            .as_ref()
            .map(|ports| ports.links())
            .unwrap_or_default()
    }

    /// Pairs the radio on the port at `path`: opens it, reads its key, name and settings, remembers it, and uses it in
    /// place of any radio before.
    pub async fn pair_radio(&self, path: &str) -> Result<(), RadioPairingProblem> {
        let ports = self.ports()?;
        self.stop_reconnect();
        let _one_at_a_time = self.pairing.one_at_a_time.lock().await;
        let same_port = self
            .store()
            .pairing()
            .is_some_and(|pairing| pairing.port == path);
        if same_port && self.paired_radio_connected() {
            return Ok(());
        }
        let found = ports.find(path).await.map_err(|error| {
            log::warn!("could not list the ports: {error}");
            listing_problem(&error)
        })?;
        let Some(port) = found else {
            self.reconnect_if_paired();
            return Err(RadioPairingProblem::PortGone);
        };
        // The paired radio's link may still hold the port.
        if same_port {
            self.let_go_of_radio().await;
        }
        let (radio, info) = match open_radio(ports.as_ref(), path).await {
            Ok(opened) => opened,
            Err(error) => {
                self.reconnect_if_paired();
                self.tell(RadioUpdate::Radio);
                return Err(pairing_problem(&error));
            }
        };
        // The radio used before, on another port, goes.
        self.let_go_of_radio().await;
        if let Err(error) = self.remember(&port, &info) {
            let _ = radio.disconnect().await;
            return Err(error);
        }
        if let Err(error) = self.attach_radio(Arc::clone(&radio)).await {
            // It went away between reading it and using it.
            log::warn!("could not use the radio just paired: {error}");
            let _ = radio.disconnect().await;
            self.reconnect_if_paired();
            self.tell(RadioUpdate::Radio);
            return Err(pairing_problem(&error));
        }
        // The person paired it: a drop after this starts the looks from the shortest wait.
        *self.reopened() = None;
        log::info!("a radio was paired");
        Ok(())
    }

    /// Stops using the paired radio, closes its link, and forgets it. Nothing on the radio changes.
    pub async fn forget_radio(&self) -> Result<(), RadioPairingProblem> {
        self.stop_reconnect();
        let _one_at_a_time = self.pairing.one_at_a_time.lock().await;
        self.let_go_of_radio().await;
        let ports = self.ports_slot().clone();
        if let Some(ports) = ports {
            ports.forgotten().await;
        }
        self.store().set_pairing(None).map_err(|error| {
            log::warn!("could not forget the radio: {error}");
            RadioPairingProblem::Failed
        })?;
        log::info!("the paired radio was forgotten");
        self.tell(RadioUpdate::Radio);
        Ok(())
    }

    /// Stops looking for the paired radio and lets go of the radio in use, keeping the pairing: a path that a new one
    /// replaces.
    pub fn close(&self) {
        self.stop_reconnect();
        self.detach_radio();
    }

    /// The radio in use, or else the paired one while the path looks for it.
    pub fn status(&self) -> RadioStatus {
        let pairing = self.store().pairing();
        let unless_connected = if self.reconnecting() {
            Connection::Connecting
        } else {
            Connection::Disconnected
        };
        let radio = match self.link().as_ref() {
            Some(link) => {
                let radio = RecordedRadio::new(&link.info);
                Some(StatusRadio {
                    model: link.info.model.clone(),
                    firmware: link.info.firmware.clone(),
                    battery: link.battery.filter(|_| link.connected),
                    connection: if link.connected {
                        Connection::Connected
                    } else {
                        unless_connected
                    },
                    port: pairing
                        .filter(|pairing| pairing.radio.addr.key() == radio.addr.key())
                        .map(|pairing| pairing.port),
                    radio,
                })
            }
            None => pairing.map(|pairing| StatusRadio {
                radio: pairing.radio,
                connection: unless_connected,
                port: Some(pairing.port),
                model: None,
                firmware: None,
                battery: None,
            }),
        };
        RadioStatus {
            radio,
            can_pair: self.ports_slot().is_some(),
        }
    }

    /// The contacts whose radio the paired radio heard in the last [`HEARD_RECENTLY_MS`] before `now_ms`, newest first,
    /// each with the hops of the route to the radio of theirs heard last.
    pub fn heard_recently(&self, now_ms: u64) -> Vec<HeardContact> {
        let radio = self
            .link()
            .as_ref()
            .filter(|link| link.connected)
            .map(|link| Arc::clone(&link.radio));
        let store = self.store();
        let mut heard: Vec<HeardContact> = store
            .contacts_with_records()
            .into_iter()
            .filter_map(|contact| {
                let radios = store.contact_radios(&contact);
                let (at_ms, key) = radios
                    .iter()
                    .filter_map(|radio| Some((store.last_heard(radio.key())?, radio.key())))
                    .max()?;
                let hops = radio.as_ref().and_then(|radio| radio.hops(key));
                (at_ms.saturating_add(HEARD_RECENTLY_MS) > now_ms).then_some(HeardContact {
                    contact,
                    at_ms,
                    hops,
                })
            })
            .collect();
        heard.sort_by(|a, b| b.at_ms.cmp(&a.at_ms).then(a.contact.cmp(&b.contact)));
        heard
    }

    /// Waits `wait` between looks for the paired radio, in place of the growing wait: for tests.
    pub fn set_reconnect_wait(&self, wait: Duration) {
        *self
            .pairing
            .reconnect_wait
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(wait);
    }

    /// The radio `radio` (a public key in hex) was heard just now: kept if it is a contact's. Nothing is sent to find out
    /// more.
    pub(super) fn hear(&self, radio: &str) {
        let radio = radio.to_ascii_lowercase();
        let store = self.store();
        let Some(contact) = store.contact_with_radio(&radio) else {
            return;
        };
        let now = now_ms();
        // When any of the contact's radios was heard before this.
        let before = store
            .contact_radios(&contact)
            .iter()
            .filter_map(|known| store.last_heard(known.key()))
            .chain(store.last_heard(&radio))
            .max();
        if let Err(error) = store.set_last_heard(&radio, now) {
            log::warn!("could not keep when a radio was heard: {error}");
        }
        self.tell(RadioUpdate::Radio);
        if came_within_range(before, now)
            && store.in_range_notices()
            && !self.relays().internet(Instant::now())
        {
            self.contact_in_range(InRange {
                chat_id: self.chat_of_radio(&radio),
                contact,
            });
        }
    }

    /// The link of the radio with the public key `radio` dropped: if it is the paired one, the path looks for it.
    pub(super) fn link_dropped(&self, radio: &str) {
        let paired = self
            .store()
            .pairing()
            .is_some_and(|pairing| pairing.radio.addr.key().eq_ignore_ascii_case(radio));
        if paired {
            let reopened = *self.reopened();
            let last = grow_from(
                reopened.map(|(at, _)| at.elapsed()),
                reopened.map_or(Duration::ZERO, |(_, wait)| wait),
            );
            let first = self.next_reconnect_wait(last);
            log::info!("the paired radio's link dropped: reconnecting in {first:?}");
            self.start_reconnect(first);
        }
    }

    fn reopened(&self) -> MutexGuard<'_, Option<(std::time::Instant, Duration)>> {
        self.pairing
            .reopened
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn stop_reconnect(&self) {
        if let Some(task) = self.reconnect_task().take() {
            task.abort();
        }
    }

    fn reconnecting(&self) -> bool {
        self.reconnect_task()
            .as_ref()
            .is_some_and(|task| !task.is_finished())
    }

    /// Starts looking for the paired radio, after `first`, unless the path looks already.
    fn start_reconnect(&self, first: Duration) {
        if self.ports_slot().is_none() {
            return;
        }
        let mut task = self.reconnect_task();
        if task.as_ref().is_some_and(|task| !task.is_finished()) {
            return;
        }
        *task = Some(tokio::spawn(reconnect(self.me.clone(), first)));
        drop(task);
        self.tell(RadioUpdate::Radio);
    }

    /// Looks for the paired radio again, if there is one that isn't in use: after a pairing that didn't work.
    fn reconnect_if_paired(&self) {
        if self.store().pairing().is_some() && !self.paired_radio_connected() {
            self.start_reconnect(self.next_reconnect_wait(Duration::ZERO));
        }
    }

    /// Opens the paired radio where it is plugged in now, and uses it. Done once it is in use, or when no radio is paired
    /// any more.
    async fn open_paired(&self) -> Result<(), String> {
        let _one_at_a_time = self.pairing.one_at_a_time.lock().await;
        let Some(pairing) = self.store().pairing() else {
            return Ok(());
        };
        if self.paired_radio_connected() {
            return Ok(());
        }
        let ports = self.ports().map_err(|problem| problem.to_string())?;
        let listed = ports
            .reachable(&pairing.port)
            .await
            .map_err(|error| error.to_string())?;
        let port = find_paired(&listed, &pairing)
            .cloned()
            .ok_or_else(|| "it isn't plugged in".to_owned())?;
        // The link that dropped may still hold the port.
        self.let_go_of_radio().await;
        let (radio, info) = open_radio(ports.as_ref(), &port.path)
            .await
            .map_err(|error| error.to_string())?;
        if !info
            .public_key
            .eq_ignore_ascii_case(pairing.radio.addr.key())
        {
            let _ = radio.disconnect().await;
            return Err("another radio is on its port".to_owned());
        }
        self.remember(&port, &info)
            .map_err(|problem| problem.to_string())?;
        self.attach_radio(radio)
            .await
            .map_err(|error| error.to_string())?;
        log::info!("reconnected: the paired radio is back");
        Ok(())
    }

    /// Remembers the radio `info` describes, on `port`, as the paired radio.
    fn remember(&self, port: &Port, info: &RadioInfo) -> Result<(), RadioPairingProblem> {
        self.store()
            .set_pairing(Some(Pairing {
                port: port.path.clone(),
                serial_number: port.serial_number.clone(),
                radio: RecordedRadio::new(info),
            }))
            .map_err(|error| {
                log::warn!("could not remember the radio: {error}");
                RadioPairingProblem::Failed
            })
    }

    /// Stops using the radio in use, and closes its link so that its port is free.
    async fn let_go_of_radio(&self) {
        let Some(radio) = self.link().as_ref().map(|link| Arc::clone(&link.radio)) else {
            return;
        };
        self.detach_radio();
        if let Err(error) = radio.disconnect().await {
            log::info!("could not close the radio's link: {error}");
        }
    }

    /// Whether the radio in use is the paired one, with its link open.
    pub(super) fn paired_radio_connected(&self) -> bool {
        let Some(paired) = self.store().pairing() else {
            return false;
        };
        self.link().as_ref().is_some_and(|link| {
            link.connected
                && link
                    .info
                    .public_key
                    .eq_ignore_ascii_case(paired.radio.addr.key())
        })
    }

    /// How long to wait after a look that waited `previous`: a test's wait, or the growing one.
    fn next_reconnect_wait(&self, previous: Duration) -> Duration {
        let set = *self
            .pairing
            .reconnect_wait
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        set.unwrap_or_else(|| next_wait(previous))
    }

    fn ports(&self) -> Result<Arc<dyn RadioPorts>, RadioPairingProblem> {
        self.ports_slot()
            .clone()
            .ok_or(RadioPairingProblem::CantPair)
    }

    fn ports_slot(&self) -> MutexGuard<'_, Option<Arc<dyn RadioPorts>>> {
        self.pairing
            .ports
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn reconnect_task(&self) -> MutexGuard<'_, Option<JoinHandle<()>>> {
        self.pairing
            .reconnect
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

/// Looks for the paired radio until it is in use again: first after `first`, then waiting longer between looks.
async fn reconnect(path: Weak<RadioPath>, first: Duration) {
    let mut wait = first;
    loop {
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        let Some(path) = path.upgrade() else { return };
        match path.open_paired().await {
            Ok(()) => {
                // A link that dropped while this look was ending found it still running, and left the next look to it
                // (#1049). It ends only with the link up, and leaves its place so that a drop after this starts one.
                let mut looking = path.reconnect_task();
                if path.paired_radio_connected() || path.store().pairing().is_none() {
                    *path.reopened() = Some((std::time::Instant::now(), wait));
                    looking.take();
                    drop(looking);
                    path.tell(RadioUpdate::Radio);
                    return;
                }
                wait = path.next_reconnect_wait(wait);
                log::info!(
                    "the paired radio's link dropped again as it came back: reconnecting in {wait:?}"
                );
            }
            Err(why) => {
                wait = path.next_reconnect_wait(wait);
                log::info!("the paired radio isn't back yet ({why}): reconnecting in {wait:?}");
            }
        }
    }
}

/// The wait after one of `previous`: twice as long, from [`FIRST_RECONNECT_WAIT`] up to [`LONGEST_RECONNECT_WAIT`].
fn next_wait(previous: Duration) -> Duration {
    (previous * 2).clamp(FIRST_RECONNECT_WAIT, LONGEST_RECONNECT_WAIT)
}

/// The listed port the paired radio is on: its own, or another with its USB serial number.
fn find_paired<'a>(listed: &'a [Port], pairing: &Pairing) -> Option<&'a Port> {
    listed
        .iter()
        .find(|port| port.path == pairing.port)
        .or_else(|| {
            let serial = pairing.serial_number.as_ref()?;
            listed
                .iter()
                .find(|port| port.serial_number.as_ref() == Some(serial))
        })
}

/// Opens the radio on `path` and reads what it says about itself. A radio that doesn't answer is let go of, so that its
/// port is free again.
async fn open_radio(
    ports: &dyn RadioPorts,
    path: &str,
) -> Result<(Arc<dyn Radio>, RadioInfo), RadioError> {
    let radio = ports.open(path).await?;
    match radio.info().await {
        Ok(info) => Ok((radio, info)),
        Err(error) => {
            let _ = radio.disconnect().await;
            Err(error)
        }
    }
}

/// What to tell the user when a radio couldn't be paired.
fn pairing_problem(error: &RadioError) -> RadioPairingProblem {
    log::warn!("could not pair the radio: {error}");
    match error {
        RadioError::Timeout => RadioPairingProblem::NoAnswer,
        RadioError::Link(_) | RadioError::NotConnected => RadioPairingProblem::PortBusy,
        RadioError::Bluetooth(problem) => bluetooth_problem(*problem),
        RadioError::UsbRefused => RadioPairingProblem::UsbRefused,
        _ => RadioPairingProblem::Failed,
    }
}

/// What to tell the user when the ports couldn't be listed.
fn listing_problem(error: &RadioError) -> RadioPairingProblem {
    match error {
        RadioError::Bluetooth(problem) => bluetooth_problem(*problem),
        _ => RadioPairingProblem::Failed,
    }
}

fn bluetooth_problem(problem: ble::BluetoothProblem) -> RadioPairingProblem {
    match problem {
        ble::BluetoothProblem::Off => RadioPairingProblem::BluetoothOff,
        ble::BluetoothProblem::NoPermission => RadioPairingProblem::NoPermission,
        ble::BluetoothProblem::NotBonded => RadioPairingProblem::NotBonded,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_longer_between_looks_up_to_ten_seconds() {
        let mut wait = Duration::ZERO;
        let mut waits = Vec::new();
        for _ in 0..7 {
            wait = next_wait(wait);
            waits.push(wait.as_secs());
        }
        assert_eq!(waits, [1, 2, 4, 8, 10, 10, 10]);
    }

    #[test]
    fn a_link_that_keeps_dropping_as_it_comes_back_is_looked_for_less_and_less_often() {
        // #488: each time the link came back and dropped within a second, the look after waited the same second again.
        let mut last = Duration::ZERO;
        let mut waits = Vec::new();
        for _ in 0..6 {
            let first = next_wait(grow_from(Some(Duration::from_secs(1)), last));
            waits.push(first.as_secs());
            last = first;
        }
        assert_eq!(waits, [1, 2, 4, 8, 10, 10]);
        // A link that held starts from the shortest wait again, as does one the person paired.
        let after_steady = next_wait(grow_from(Some(STEADY_LINK), Duration::from_secs(10)));
        assert_eq!(after_steady, FIRST_RECONNECT_WAIT);
        assert_eq!(
            next_wait(grow_from(None, Duration::from_secs(10))),
            FIRST_RECONNECT_WAIT
        );
    }

    #[test]
    fn finds_the_paired_radio_on_its_port_or_by_its_serial_number() {
        let port = |path: &str, serial: Option<&str>| Port {
            path: path.to_owned(),
            description: None,
            serial_number: serial.map(str::to_owned),
            signal_dbm: None,
        };
        let info = RadioInfo {
            mesh: Mesh::MeshCore,
            public_key: "ab".repeat(32),
            name: "Ada's radio".to_owned(),
            settings: crate::radio::MOCK_SETTINGS,
            firmware: None,
            model: None,
            meshtastic: None,
        };
        let pairing = Pairing {
            port: "/dev/cu.usbmodem1101".to_owned(),
            serial_number: Some("A1B2".to_owned()),
            radio: RecordedRadio::new(&info),
        };
        let own = [
            port("/dev/cu.usbmodem1101", None),
            port("/dev/cu.other", Some("A1B2")),
        ];
        assert_eq!(
            find_paired(&own, &pairing).unwrap().path,
            "/dev/cu.usbmodem1101"
        );
        let moved = [
            port("/dev/cu.usbserial-1", None),
            port("/dev/cu.usbmodem2101", Some("A1B2")),
        ];
        assert_eq!(
            find_paired(&moved, &pairing).unwrap().path,
            "/dev/cu.usbmodem2101"
        );
        let gone = [port("/dev/cu.usbmodem2101", Some("C3D4"))];
        assert_eq!(find_paired(&gone, &pairing), None);
    }

    #[test]
    fn each_problem_has_its_wire_name() {
        for (problem, name) in [
            (RadioPairingProblem::CantPair, "cantPair"),
            (RadioPairingProblem::PortGone, "portGone"),
            (RadioPairingProblem::NoAnswer, "noAnswer"),
            (RadioPairingProblem::PortBusy, "portBusy"),
            (RadioPairingProblem::Failed, "failed"),
            (RadioPairingProblem::BluetoothOff, "bluetoothOff"),
            (RadioPairingProblem::NoPermission, "noPermission"),
            (RadioPairingProblem::NotBonded, "notBonded"),
        ] {
            assert_eq!(serde_json::to_value(problem).unwrap(), name);
        }
        assert_eq!(
            pairing_problem(&RadioError::Timeout),
            RadioPairingProblem::NoAnswer
        );
        assert_eq!(
            pairing_problem(&RadioError::Link("busy".to_owned())),
            RadioPairingProblem::PortBusy
        );
        assert_eq!(
            pairing_problem(&RadioError::InvalidText),
            RadioPairingProblem::Failed
        );
        for (problem, told) in [
            (
                ble::BluetoothProblem::Off,
                RadioPairingProblem::BluetoothOff,
            ),
            (
                ble::BluetoothProblem::NoPermission,
                RadioPairingProblem::NoPermission,
            ),
            (
                ble::BluetoothProblem::NotBonded,
                RadioPairingProblem::NotBonded,
            ),
        ] {
            assert_eq!(pairing_problem(&RadioError::Bluetooth(problem)), told);
            assert_eq!(listing_problem(&RadioError::Bluetooth(problem)), told);
        }
        assert_eq!(
            listing_problem(&RadioError::Timeout),
            RadioPairingProblem::Failed
        );
    }
}
