// SPDX-License-Identifier: AGPL-3.0-only
//! Live data for the front end: opening, delivering, guarding and closing subscriptions. See docs/subscriptions.md.

mod cursor;
mod message;
mod registry;
mod source;

pub use cursor::{ProjectionSequenceCursor, Revision};
pub use message::{
    ChannelId, MessageSink, OpenError, OpenedSubscription, ScopeError, ScopeErrorCode, ScopeId,
    SubscriptionChannel, SubscriptionId, SubscriptionMessage,
};
pub use registry::{OpenTicket, Opening, Published, SubscriptionHandle, SubscriptionRegistry};
pub use source::{Received, SubscriptionSource};

#[cfg(test)]
mod native_tests;
#[cfg(test)]
pub(crate) mod testing;
