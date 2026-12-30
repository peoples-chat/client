// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Built from docs/device-linking-protocol.md.
//! Which relays a device links on (#463): the two tests of [`device`] that were among the protocol's, which are in the
//! crate pc-linking now.

use super::{Role, device, qr::QrCode, session::rendezvous_relays};

/// #463: the rendezvous relays first, then the runtime's, then the account's, each once; the code adds its hints.
#[test]
fn a_session_uses_the_rendezvous_relays_before_the_runtimes_and_the_accounts() {
    let rendezvous = crate::runtime::deployment::rendezvous_relays();
    let runtime = crate::runtime::deployment::runtime_relays();
    let account: Vec<String> = crate::runtime::deployment::ACCOUNT_RELAYS
        .iter()
        .map(|relay| (*relay).to_owned())
        .collect();
    // A new device: no account yet.
    assert_eq!(
        device::own_relays(&rendezvous, &runtime, &[]),
        [
            "wss://nos.lol",
            "wss://relay.primal.net",
            "wss://relay.us.whitenoise.chat",
            "wss://relay.eu.whitenoise.chat",
            "wss://relay.peoples.chat",
        ]
    );
    // A signed-in device: the account's list adds what is not there yet.
    assert_eq!(
        device::own_relays(&rendezvous, &runtime, &account),
        [
            "wss://nos.lol",
            "wss://relay.primal.net",
            "wss://relay.us.whitenoise.chat",
            "wss://relay.eu.whitenoise.chat",
            "wss://relay.peoples.chat",
            "wss://whitenoise.nostrdev.com",
        ]
    );
    // Development and tests: the runtime's relay only.
    let local = vec!["ws://127.0.0.1:7777".to_owned()];
    assert_eq!(device::own_relays(&[], &local, &local), local);
}

/// #463: a shown code names the rendezvous relays, so both devices meet on them; at most two, and only those a code
/// can carry.
#[test]
fn a_shown_code_names_its_rendezvous_relays() {
    let rendezvous = crate::runtime::deployment::rendezvous_relays();
    let hints = device::shown_hints(&rendezvous);
    assert_eq!(hints, ["wss://nos.lol", "wss://relay.primal.net"]);
    let code = QrCode::new(Role::Target, [7; 32], hints.clone());
    // The screens draw at most 180 bytes (src/features/profile/qrCode.ts, versions 1 to 9 at level M).
    assert!(code.encode().len() <= 180, "{}", code.encode().len());
    let scanned = QrCode::parse_for(Role::Source, &code.encode()).expect("a flow A code");
    assert_eq!(scanned.relay_hints, hints);
    // The scanner's relays then include them even if its own list lacks them.
    let other_version = vec!["wss://relay.us.whitenoise.chat".to_owned()];
    let relays = rendezvous_relays(&other_version, &scanned.relay_hints);
    assert!(relays.contains(&"wss://nos.lol".to_owned()));
    assert!(relays.contains(&"wss://relay.primal.net".to_owned()));
    // A local relay (tests) or more than two: not in a code.
    let many = vec![
        "ws://127.0.0.1:7777".to_owned(),
        "wss://a.example".to_owned(),
        "wss://b.example".to_owned(),
        "wss://c.example".to_owned(),
    ];
    assert_eq!(
        device::shown_hints(&many),
        ["wss://a.example", "wss://b.example"]
    );
    assert!(device::shown_hints(&[]).is_empty());
}

/// The deployment's list is in the crate of the runtime, which does not know what a code can carry.
#[test]
fn every_rendezvous_relay_of_the_deployment_fits_a_code() {
    for relay in crate::runtime::deployment::rendezvous_relays() {
        assert!(super::qr::valid_hint(&relay), "{relay}");
    }
}
