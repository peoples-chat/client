// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Built from docs/device-linking-protocol.md sections 6.1, 6.5,
// 6.8 and 6.9; the commit-and-reveal and HMAC confirmation follow MDK v0.19.0's crates/marmot-pairing/src/sas.rs.
//! The shared base of the handover of the account key to a new device: the ephemeral kind and throwaway keys, the QR
//! code, the key schedule, sealed frames, limits, and a session that talks over the app's relays. The flows (A and B)
//! are built on this. See docs/device-linking-protocol.md, which is the source of truth.
//!
//! Nothing here logs, prints or formats a key, a secret, a frame or a QR code: the types that hold one have no `Debug`
//! that shows it, and secrets are erased when they are dropped.
//!
//! This crate is the protocol without an account: it names no Tauri, no `marmot-app` and no other crate of ours
//! (docs/core-split/README.md, 4.2). The app's `linking::device` drives it for an account and its runtime.

pub mod flow_a;
pub mod flow_b;
pub mod frame;
pub mod limits;
pub mod qr;
pub mod schedule;
pub mod session;
pub mod wire;

#[cfg(test)]
mod flow_a_tests;
#[cfg(test)]
mod flow_b_tests;
#[cfg(test)]
mod tests;

/// A fake relay for tests of the flows, here and in the app (its feature `test-support`).
#[cfg(any(test, feature = "test-support"))]
pub mod testing;

/// The version byte of every message and frame.
pub const VERSION: u8 = 1;

/// The one ephemeral kind of the handover (6.1). Proposed in the document; not registered.
pub const KIND: u16 = 24910;

/// Every label begins with this.
pub const LABEL_PREFIX: &str = "peoples.chat/handover/v1/";

/// A label of the protocol, as bytes: the prefix and the name.
pub fn label(name: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(LABEL_PREFIX.len() + name.len());
    out.extend_from_slice(LABEL_PREFIX.as_bytes());
    out.extend_from_slice(name.as_bytes());
    out
}

/// What a handover is for. In every transcript, so a session of one purpose can never be completed as another.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    Link,
    /// Guardian recovery (#1009), which may share this base.
    Recover,
}

impl Purpose {
    pub fn as_bytes(self) -> &'static [u8] {
        match self {
            Self::Link => b"link",
            Self::Recover => b"recover",
        }
    }
}

/// Which side a device is (section 6).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// The old device, which holds the key.
    Source,
    /// The new device.
    Target,
}

/// Fills a buffer from the system's randomness. Without it nothing can be made safely, so failing is fatal.
pub(crate) fn random<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    getrandom::fill(&mut out).expect("the system's randomness");
    out
}
