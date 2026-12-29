// SPDX-License-Identifier: AGPL-3.0-only
//! What the tests share: a relay on this machine and clients over it ([`two_clients`], docs/two-client-tests.md), and
//! under one name each the test doubles that live in the crate they stand in for.
//!
//! A double stays in its own crate when that crate's unit tests use it: built for its tests, a crate is another crate
//! to the compiler than the one this crate links, so a double from here would not fit the types under test. The mock
//! radios stay because they are written against the radio's own checks, which are not public.
//!
//! Nothing of this is in the app. Everything here is behind the feature `kit`, which who uses the kit turns on: see
//! Cargo.toml for why a build that selects this crate without it must get nothing.
#![cfg(feature = "kit")]

pub mod two_clients;

/// A runtime's configuration for a test, and secrets kept in memory.
pub use pc_marmot::runtime::testing as runtime;
/// A scripted subscription, and a runtime that is always running.
pub use pc_marmot::subscriptions::testing as subscriptions;

/// A call's media engine without libwebrtc.
pub use pc_calls::fake_media as calls;
/// Mock radios on a mock mesh, and mock USB ports.
pub use pc_meshcore::mock as radio;
