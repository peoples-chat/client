// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/state/ (the tracker tests' cases)
use std::collections::BTreeSet;

use super::*;
use crate::media::read::auto_download::MediaNetwork::{self, Metered, Mobile, Wifi};

const WIFI: Capabilities = Capabilities {
    internet: true,
    validated: true,
    not_vpn: true,
    wifi: true,
    cellular: false,
    not_metered: true,
};
const CELLULAR: Capabilities = Capabilities {
    internet: true,
    validated: true,
    not_vpn: true,
    wifi: false,
    cellular: true,
    not_metered: false,
};

fn online_on_wifi() -> NetworkTracker {
    let mut tracker = NetworkTracker::default();
    tracker.apply(NetworkEvent::Seed {
        default: Some((1, WIFI)),
        validated: vec![1],
    });
    tracker
}

fn networks(list: &[MediaNetwork]) -> BTreeSet<MediaNetwork> {
    list.iter().copied().collect()
}

#[test]
fn the_bits_are_those_kotlin_sends() {
    assert_eq!(Capabilities::from_bits(1 | 2 | 4 | 8 | 32), WIFI);
    assert_eq!(Capabilities::from_bits(1 | 2 | 4 | 16), CELLULAR);
    assert_eq!(Capabilities::from_bits(0), Capabilities::default());
}

#[test]
fn a_network_is_validated_internet_only_when_it_is_no_vpn() {
    assert!(WIFI.validated_internet());
    assert!(
        !Capabilities {
            not_vpn: false,
            ..WIFI
        }
        .validated_internet()
    );
    assert!(
        !Capabilities {
            validated: false,
            ..WIFI
        }
        .validated_internet()
    );
    assert!(
        !Capabilities {
            internet: false,
            ..WIFI
        }
        .validated_internet()
    );
}

#[test]
fn kinds_follow_white_noise() {
    assert_eq!(WIFI.media_networks(), networks(&[Wifi]));
    assert_eq!(CELLULAR.media_networks(), networks(&[Mobile, Metered]));
    let metered_wifi = Capabilities {
        not_metered: false,
        ..WIFI
    };
    assert_eq!(metered_wifi.media_networks(), networks(&[Wifi, Metered]));
    // A cable is none of them, so it allows no automatic download.
    let cable = Capabilities {
        wifi: false,
        ..WIFI
    };
    assert_eq!(cable.media_networks(), networks(&[]));
}

#[test]
fn the_seed_is_no_recovery() {
    let tracker = online_on_wifi();
    assert_eq!(
        tracker.state(),
        &NetworkState {
            usable: true,
            networks: networks(&[Wifi]),
            restored: 0,
        }
    );
}

#[test]
fn nothing_before_the_seed_counts_as_a_recovery() {
    let mut tracker = NetworkTracker::default();
    tracker.apply(NetworkEvent::DefaultAvailable { handle: 1 });
    tracker.apply(NetworkEvent::ValidatedChanged {
        handle: 1,
        validated: true,
    });
    assert!(tracker.state().usable);
    assert_eq!(tracker.state().restored, 0);
}

#[test]
fn going_offline_and_back_is_one_recovery() {
    let mut tracker = online_on_wifi();
    assert!(tracker.apply(NetworkEvent::DefaultLost {
        handle: 1,
        replacement: None
    }));
    tracker.apply(NetworkEvent::ValidatedLost { handle: 1 });
    assert_eq!(
        tracker.state(),
        &NetworkState {
            usable: false,
            networks: networks(&[]),
            restored: 0,
        }
    );
    tracker.apply(NetworkEvent::DefaultAvailable { handle: 2 });
    assert_eq!(tracker.state().restored, 0, "not validated yet");
    tracker.apply(NetworkEvent::ValidatedChanged {
        handle: 2,
        validated: true,
    });
    assert_eq!(tracker.state().restored, 1);
    assert!(
        tracker.state().networks.is_empty(),
        "its kind is not known yet"
    );
    tracker.apply(NetworkEvent::DefaultCapabilities {
        handle: 2,
        capabilities: CELLULAR,
    });
    assert_eq!(tracker.state().networks, networks(&[Mobile, Metered]));
    // Repeated callbacks are no new recovery.
    tracker.apply(NetworkEvent::ValidatedChanged {
        handle: 2,
        validated: true,
    });
    tracker.apply(NetworkEvent::DefaultAvailable { handle: 2 });
    assert_eq!(tracker.state().restored, 1);
}

#[test]
fn a_handover_is_no_recovery_and_the_late_loss_of_the_old_default_is_ignored() {
    let mut tracker = online_on_wifi();
    // Mobile comes up and becomes the default before Wi-Fi's loss is told.
    tracker.apply(NetworkEvent::ValidatedChanged {
        handle: 2,
        validated: true,
    });
    tracker.apply(NetworkEvent::DefaultAvailable { handle: 2 });
    tracker.apply(NetworkEvent::DefaultCapabilities {
        handle: 2,
        capabilities: CELLULAR,
    });
    assert!(!tracker.apply(NetworkEvent::DefaultLost {
        handle: 1,
        replacement: None
    }));
    tracker.apply(NetworkEvent::ValidatedLost { handle: 1 });
    assert_eq!(
        tracker.state(),
        &NetworkState {
            usable: true,
            networks: networks(&[Mobile, Metered]),
            restored: 0,
        }
    );
}

#[test]
fn losing_one_of_two_validated_networks_keeps_it_usable() {
    let mut tracker = online_on_wifi();
    tracker.apply(NetworkEvent::ValidatedChanged {
        handle: 2,
        validated: true,
    });
    tracker.apply(NetworkEvent::ValidatedLost { handle: 2 });
    assert!(tracker.state().usable);
    tracker.apply(NetworkEvent::ValidatedChanged {
        handle: 1,
        validated: false,
    });
    assert!(!tracker.state().usable);
    assert!(tracker.state().networks.is_empty());
}

#[test]
fn a_description_of_another_network_than_the_default_is_stale() {
    let mut tracker = online_on_wifi();
    assert!(!tracker.apply(NetworkEvent::DefaultCapabilities {
        handle: 9,
        capabilities: CELLULAR,
    }));
    assert_eq!(tracker.state().networks, networks(&[Wifi]));
}

#[test]
fn a_loss_that_names_its_replacement_keeps_a_default() {
    let mut tracker = online_on_wifi();
    tracker.apply(NetworkEvent::DefaultLost {
        handle: 1,
        replacement: Some(2),
    });
    assert!(
        tracker.state().usable,
        "1 is still validated, 2 is the default"
    );
    assert!(tracker.state().networks.is_empty());
}
