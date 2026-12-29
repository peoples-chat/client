// SPDX-License-Identifier: AGPL-3.0-only
//! The background connection on Android: a foreground service that keeps the runtime connected while the app is away.
//! The rules of turning it on and off (`delivery`), how the service starts the runtime (`supervisor`), and what
//! Android's callbacks say about the network (`network`). The service itself is behind the port `Background`; the
//! process it can start without the app is the app's (plugins/background/README.md).

pub mod delivery;
pub mod network;
pub mod supervisor;

pub use delivery::{
    BackgroundConnection, BackgroundConnectionChanged, BackgroundConnectionStop, BackgroundError,
    BackgroundErrorCode,
};
