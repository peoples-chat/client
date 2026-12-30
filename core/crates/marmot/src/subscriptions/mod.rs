// SPDX-License-Identifier: AGPL-3.0-only
//! Live data for the front end: opening, delivering, guarding and closing subscriptions. See docs/subscriptions.md.
//! The channel of Tauri that carries the messages is the app's.

mod blocks;
mod cursor;
mod message;
mod registry;
mod source;

pub use cursor::{ProjectionSequenceCursor, Revision};
pub use message::{
    MessageSink, OpenError, OpenedSubscription, ScopeError, ScopeErrorCode, ScopeId,
    SubscriptionId, SubscriptionMessage,
};
pub use registry::{OpenTicket, Opening, Published, SubscriptionHandle, SubscriptionRegistry};
pub use source::{Received, SubscriptionSource};

#[cfg(test)]
mod native_tests;
#[cfg(any(test, feature = "test-support"))]
#[doc(hidden)]
pub mod testing;
