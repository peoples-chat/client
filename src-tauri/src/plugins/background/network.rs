// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/ValidatedInternetNetworkTracker.kt
// (the trackers) and state/ChatListConnectivityRuntime.kt (how Android's callbacks feed them)
//! What Android says about its networks, turned into one answer: is there usable internet, which kinds of network is it,
//! and did it just come back. Android's callbacks arrive in any order and repeat during a handover; only a real change
//! from offline to online counts as a recovery.

use std::collections::{BTreeMap, BTreeSet};

use crate::media::read::auto_download::MediaNetwork;

/// What Android says about one network. `handle` is `Network.getNetworkHandle()`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Capabilities {
    pub(crate) internet: bool,
    pub(crate) validated: bool,
    pub(crate) not_vpn: bool,
    pub(crate) wifi: bool,
    pub(crate) cellular: bool,
    pub(crate) not_metered: bool,
}

impl Capabilities {
    /// The bits `NetworkMonitor.bits` sends.
    pub(crate) fn from_bits(bits: i32) -> Self {
        let has = |bit: i32| bits & bit != 0;
        Self {
            internet: has(1),
            validated: has(2),
            not_vpn: has(4),
            wifi: has(8),
            cellular: has(16),
            not_metered: has(32),
        }
    }

    /// A validated physical network that reaches the internet. A VPN is not one: it runs over one.
    pub(crate) fn validated_internet(&self) -> bool {
        self.internet && self.validated && self.not_vpn
    }

    /// What the network counts as for automatic downloads. One that is none of these (a cable) allows nothing, as in
    /// White Noise: every kind of a connection has to allow a download.
    pub(crate) fn media_networks(&self) -> BTreeSet<MediaNetwork> {
        let mut networks = BTreeSet::new();
        if self.wifi {
            networks.insert(MediaNetwork::Wifi);
        }
        if self.cellular {
            networks.insert(MediaNetwork::Mobile);
        }
        if !self.not_metered {
            networks.insert(MediaNetwork::Metered);
        }
        networks
    }
}

/// One event of Android's two callbacks: the default network's, and the one for validated networks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum NetworkEvent {
    /// The networks there are when the callbacks are registered. Not a recovery, whatever it says.
    Seed {
        default: Option<(i64, Capabilities)>,
        /// Every validated physical network: during a handover there are two.
        validated: Vec<i64>,
    },
    DefaultAvailable {
        handle: i64,
    },
    DefaultCapabilities {
        handle: i64,
        capabilities: Capabilities,
    },
    /// `replacement` is the default Android names now, if any.
    DefaultLost {
        handle: i64,
        replacement: Option<i64>,
    },
    ValidatedChanged {
        handle: i64,
        validated: bool,
    },
    ValidatedLost {
        handle: i64,
    },
}

/// The answer after an event.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct NetworkState {
    /// There is a default network, and a validated physical one.
    pub(crate) usable: bool,
    /// What the default network counts as. Empty while there is no usable internet.
    pub(crate) networks: BTreeSet<MediaNetwork>,
    /// Counts the changes from offline to online. Process start is not one.
    pub(crate) restored: u64,
}

/// Follows both callbacks. Identity-aware: during a Wi-Fi to mobile handover Android may announce the new default before
/// the old one's loss, and that late loss must not clear the new default.
#[derive(Debug, Default)]
pub(crate) struct NetworkTracker {
    seeded: bool,
    default: Option<i64>,
    capabilities: BTreeMap<i64, Capabilities>,
    validated: BTreeSet<i64>,
    state: NetworkState,
}

impl NetworkTracker {
    pub(crate) fn state(&self) -> &NetworkState {
        &self.state
    }

    /// Applies one event. True when the answer changed.
    pub(crate) fn apply(&mut self, event: NetworkEvent) -> bool {
        match event {
            NetworkEvent::Seed { default, validated } => {
                self.seeded = true;
                self.default = default.map(|(handle, _)| handle);
                self.capabilities.clear();
                self.validated = validated.into_iter().collect();
                if let Some((handle, capabilities)) = default {
                    self.capabilities.insert(handle, capabilities);
                }
                // The seed is the state as it is: it is not a recovery.
                self.state.usable = self.default.is_some() && !self.validated.is_empty();
            }
            NetworkEvent::DefaultAvailable { handle } => {
                if self.default != Some(handle) {
                    // Another network: what the last one was says nothing about it.
                    self.capabilities.clear();
                }
                self.default = Some(handle);
            }
            NetworkEvent::DefaultCapabilities {
                handle,
                capabilities,
            } => {
                // Android names a default before it describes it; a description of another one is stale.
                if self.default != Some(handle) {
                    return false;
                }
                self.capabilities.insert(handle, capabilities);
            }
            NetworkEvent::DefaultLost {
                handle,
                replacement,
            } => {
                // A loss of an older default is stale.
                if self.default != Some(handle) {
                    return false;
                }
                self.capabilities.remove(&handle);
                self.default = replacement.filter(|replacement| *replacement != handle);
            }
            NetworkEvent::ValidatedChanged { handle, validated } => {
                if validated {
                    self.validated.insert(handle);
                } else {
                    self.validated.remove(&handle);
                }
            }
            NetworkEvent::ValidatedLost { handle } => {
                self.validated.remove(&handle);
            }
        }
        self.settle()
    }

    fn settle(&mut self) -> bool {
        let usable = self.default.is_some() && !self.validated.is_empty();
        let networks = match (
            usable,
            self.default
                .and_then(|handle| self.capabilities.get(&handle)),
        ) {
            (false, _) => BTreeSet::new(),
            (true, Some(capabilities)) => capabilities.media_networks(),
            // A new default whose kind Android has not said yet allows nothing until it does.
            (true, None) => BTreeSet::new(),
        };
        // Before the seed nothing is known, and nothing counts as a recovery.
        let restored = if self.seeded && usable && !self.state.usable {
            self.state.restored + 1
        } else {
            self.state.restored
        };
        let next = NetworkState {
            usable,
            networks,
            restored,
        };
        let changed = next != self.state;
        self.state = next;
        changed
    }
}

#[cfg(test)]
#[path = "network_tests.rs"]
mod tests;
