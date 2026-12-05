// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/reach.rs (relays and radio reach), core/src/transport.rs
// (the route) and core/src/interface.rs (`Reach`, `RadioIssue`). Brian allowed taking the radio code from main
// (2026-12-03). White Noise has no radio.
//! How a direct chat's messages can travel now, and which way a message goes (docs/radio.md, "Reach, path and
//! confirmation").
//!
//! **The relays.** MDK reports the account's relays as connected or not (`subscribe_relay_liveness`). A relay counts as
//! gone once it has stayed unconnected for [`DOWN_AFTER`], and as back as soon as it connects again, so a short drop
//! doesn't make a chat flicker. The internet reaches a chat while any of the account's relays does. The system's own
//! online flag plays no part: a device can be online while no relay answers.
//!
//! **The radio.** Without the internet, a direct chat is reachable by radio while the user's radio is connected, the
//! contact's record in the chat names a radio on the same mesh and preset, and the hour's airtime has room. The app
//! doesn't assume a contact is out of range for want of a recent sign of their radio, and sends nothing to find out.
//!
//! **The route**, by three rules: the internet while a relay is reachable; else radio, when the chat is reachable by
//! radio; else the message waits, and MDK publishes it once a relay is back. Every message is MDK's from the start, so a
//! message that went by radio has a relay copy too, which is its permanent record.

use std::collections::HashMap;
use std::time::Duration;

use serde::Serialize;
use specta::Type;
use tokio::time::Instant;

use super::RecordedRadio;

/// How long a relay must stay unconnected before it counts as gone.
pub const DOWN_AFTER: Duration = Duration::from_secs(10);

/// How a chat's messages can travel now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Reach {
    /// At least one relay is reachable.
    Internet,
    /// No relay is reachable, and the contact's radio is on the same mesh and preset as the user's.
    Radio,
    /// Neither: messages wait for a relay.
    Unreachable,
}

/// Why a chat can't be reached by radio.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RadioIssue {
    /// The user has no radio, or its link is down.
    NoRadio,
    /// The contact's record in the chat names no radio: they haven't shared one, or the chat isn't direct.
    NoContactRadio,
    /// The contact's radio runs another mesh.
    OtherMesh,
    /// The contact's radio uses another region or preset.
    OtherPreset,
    /// The user's radio has used the airtime the app allows it for this hour.
    AirtimeUsed,
}

/// Whether the contact's radio, as their record in the chat names it, can be reached from the user's radio, `own`. `own`
/// is `None` without a radio, or while its link is down. Without `airtime_left` for a message this hour, it can't.
pub fn radio_reach(
    own: Option<&RecordedRadio>,
    contact: Option<&RecordedRadio>,
    airtime_left: bool,
) -> Result<(), RadioIssue> {
    let own = own.ok_or(RadioIssue::NoRadio)?;
    let contact = contact.ok_or(RadioIssue::NoContactRadio)?;
    if own.mesh != contact.mesh {
        return Err(RadioIssue::OtherMesh);
    }
    // Radios hear each other only on the same frequency, bandwidth, spreading factor and coding rate: the same region and
    // preset.
    if preset(own) != preset(contact) {
        return Err(RadioIssue::OtherPreset);
    }
    if !airtime_left {
        return Err(RadioIssue::AirtimeUsed);
    }
    Ok(())
}

fn preset(radio: &RecordedRadio) -> (u32, u32, u8, u8) {
    (radio.freq, radio.bw, radio.sf, radio.cr)
}

/// How a message goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    Internet,
    Radio,
    /// No path now: MDK keeps the message until a relay is back.
    Wait,
}

/// The route for a message: with the relays reachable or not, and with the chat reachable by radio or why not.
pub fn route(relays_up: bool, radio: Result<(), RadioIssue>) -> Route {
    if relays_up {
        Route::Internet
    } else if radio.is_ok() {
        Route::Radio
    } else {
        Route::Wait
    }
}

/// The account's relays, and when each last connected or dropped.
#[derive(Debug, Default)]
pub struct Reachability {
    relays: HashMap<String, Link>,
}

#[derive(Clone, Copy, Debug)]
struct Link {
    connected: bool,
    /// When the connection last opened or closed, or when following began.
    since: Instant,
}

impl Link {
    fn up(&self, now: Instant) -> bool {
        self.connected || now < self.since + DOWN_AFTER
    }
}

impl Reachability {
    /// Takes the relays as they are at `now`: each by its address, connected or not. A relay that isn't connected yet
    /// gets [`DOWN_AFTER`] to connect, as after a drop. Returns whether a relay connected again after it had counted as
    /// gone.
    pub fn update(&mut self, links: &[(String, bool)], now: Instant) -> bool {
        let mut back = false;
        let mut relays = HashMap::with_capacity(links.len());
        for (url, connected) in links {
            let next = match self.relays.get(url) {
                Some(known) if known.connected == *connected => *known,
                known => {
                    back |= *connected && known.is_some_and(|known| !known.up(now));
                    Link {
                        connected: *connected,
                        since: now,
                    }
                }
            };
            relays.insert(url.clone(), next);
        }
        self.relays = relays;
        back
    }

    /// Whether the internet reaches the chats at `now`. Without any relay to go by there is nothing to report, and it
    /// does.
    pub fn internet(&self, now: Instant) -> bool {
        self.relays.is_empty() || self.relays.values().any(|link| link.up(now))
    }

    /// The soonest moment after `now` at which an unconnected relay counts as gone.
    pub fn next_change(&self, now: Instant) -> Option<Instant> {
        self.relays
            .values()
            .filter(|link| !link.connected)
            .map(|link| link.since + DOWN_AFTER)
            .filter(|at| *at > now)
            .min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::radio::MeshAddress;

    const SECOND: Duration = Duration::from_secs(1);

    fn links(relays: &[(&str, bool)]) -> Vec<(String, bool)> {
        relays
            .iter()
            .map(|(url, connected)| ((*url).to_owned(), *connected))
            .collect()
    }

    #[test]
    fn the_chats_are_cut_off_once_the_relays_have_been_gone_for_a_while() {
        let start = Instant::now();
        let mut relays = Reachability::default();
        relays.update(&links(&[("wss://a", true), ("wss://b", true)]), start);
        assert!(relays.internet(start));
        assert_eq!(relays.next_change(start), None);

        // One relay drops: the other still carries the chats.
        relays.update(&links(&[("wss://a", false), ("wss://b", true)]), start);
        assert!(relays.internet(start + 60 * SECOND));

        // The other drops 2 seconds later. The chats are cut off once both have been gone for DOWN_AFTER.
        let dropped = start + 2 * SECOND;
        relays.update(&links(&[("wss://a", false), ("wss://b", false)]), dropped);
        assert_eq!(relays.next_change(dropped), Some(start + DOWN_AFTER));
        assert!(relays.internet(dropped + DOWN_AFTER - SECOND));
        assert!(!relays.internet(dropped + DOWN_AFTER));
        assert_eq!(relays.next_change(dropped + DOWN_AFTER), None);

        // Either one connecting brings the chats back at once, and says the relays are back.
        let back = dropped + 30 * SECOND;
        assert!(relays.update(&links(&[("wss://a", false), ("wss://b", true)]), back));
        assert!(relays.internet(back));
    }

    #[test]
    fn a_short_drop_changes_nothing() {
        let start = Instant::now();
        let mut relays = Reachability::default();
        relays.update(&links(&[("wss://a", true)]), start);
        relays.update(&links(&[("wss://a", false)]), start + SECOND);
        // MDK tries again, and the attempt succeeds.
        let again = start + 6 * SECOND;
        assert!(!relays.update(&links(&[("wss://a", true)]), again));
        for seconds in 0..30 {
            assert!(relays.internet(start + seconds * SECOND));
        }
        assert_eq!(relays.next_change(again), None);
    }

    #[test]
    fn attempts_that_fail_do_not_restart_the_wait() {
        let start = Instant::now();
        let mut relays = Reachability::default();
        relays.update(&links(&[("wss://a", true)]), start);
        relays.update(&links(&[("wss://a", false)]), start);
        // Connecting and failing again reports "not connected" each time.
        relays.update(&links(&[("wss://a", false)]), start + 5 * SECOND);
        assert!(!relays.internet(start + DOWN_AFTER));
    }

    #[test]
    fn relays_that_never_connect_count_as_gone_after_the_wait() {
        let start = Instant::now();
        let mut relays = Reachability::default();
        relays.update(&links(&[("wss://a", false)]), start);
        assert!(relays.internet(start));
        assert_eq!(relays.next_change(start), Some(start + DOWN_AFTER));
        assert!(!relays.internet(start + DOWN_AFTER));
    }

    #[test]
    fn without_relays_there_is_nothing_to_report() {
        let relays = Reachability::default();
        assert!(relays.internet(Instant::now()));
        assert_eq!(relays.next_change(Instant::now()), None);
    }

    #[test]
    fn a_relay_that_comes_back_before_it_counted_as_gone_is_not_news() {
        let start = Instant::now();
        let mut relays = Reachability::default();
        relays.update(&links(&[("wss://a", false)]), start);
        assert!(!relays.update(&links(&[("wss://a", true)]), start + 2 * SECOND));
        // A relay the account just added is new, not back.
        assert!(!relays.update(
            &links(&[("wss://a", true), ("wss://b", true)]),
            start + 60 * SECOND
        ));
    }

    fn radio(key: char, sf: u8) -> RecordedRadio {
        RecordedRadio {
            mesh: "meshcore".to_owned(),
            addr: MeshAddress::MeshCore(key.to_string().repeat(64)),
            name: format!("{key}'s radio"),
            freq: 869_618,
            bw: 62_500,
            sf,
            cr: 8,
            preset: None,
            region: None,
        }
    }

    #[test]
    fn a_contact_is_reachable_by_radio_on_the_same_mesh_and_preset() {
        let own = radio('a', 8);
        let bea = radio('b', 8);
        let reach = |own: Option<&RecordedRadio>, contact: Option<&RecordedRadio>| {
            radio_reach(own, contact, true)
        };

        assert_eq!(reach(None, Some(&bea)), Err(RadioIssue::NoRadio));
        assert_eq!(reach(Some(&own), None), Err(RadioIssue::NoContactRadio));
        // Nothing has to have been heard from it, and its name plays no part.
        assert_eq!(reach(Some(&own), Some(&bea)), Ok(()));
        // Not once the hour's airtime is used.
        assert_eq!(
            radio_reach(Some(&own), Some(&bea), false),
            Err(RadioIssue::AirtimeUsed)
        );

        assert_eq!(
            reach(Some(&own), Some(&radio('b', 7))),
            Err(RadioIssue::OtherPreset)
        );
        for other in [
            RecordedRadio {
                freq: 869_525,
                ..bea.clone()
            },
            RecordedRadio {
                bw: 250_000,
                ..bea.clone()
            },
            RecordedRadio {
                cr: 5,
                ..bea.clone()
            },
        ] {
            assert_eq!(
                reach(Some(&own), Some(&other)),
                Err(RadioIssue::OtherPreset)
            );
        }
        let elsewhere = RecordedRadio {
            mesh: "meshtastic".to_owned(),
            ..bea
        };
        assert_eq!(
            reach(Some(&own), Some(&elsewhere)),
            Err(RadioIssue::OtherMesh)
        );
    }

    #[test]
    fn every_state_has_its_route() {
        use RadioIssue::*;
        use Route::{Internet, Radio, Wait};
        let table: [(bool, Result<(), RadioIssue>, Route); 12] = [
            // Rule 1: the internet while a relay is reachable, also when radio is.
            (true, Ok(()), Internet),
            (true, Err(NoRadio), Internet),
            (true, Err(NoContactRadio), Internet),
            (true, Err(OtherMesh), Internet),
            (true, Err(OtherPreset), Internet),
            (true, Err(AirtimeUsed), Internet),
            // Rule 2: radio when no relay is, and the contact's radio is on the same preset.
            (false, Ok(()), Radio),
            // Rule 3: otherwise the message waits, also when the hour's airtime is used.
            (false, Err(NoRadio), Wait),
            (false, Err(NoContactRadio), Wait),
            (false, Err(OtherMesh), Wait),
            (false, Err(OtherPreset), Wait),
            (false, Err(AirtimeUsed), Wait),
        ];
        for (relays_up, radio, expected) in table {
            assert_eq!(
                route(relays_up, radio),
                expected,
                "relays up {relays_up}, radio {radio:?}"
            );
        }
    }
}
