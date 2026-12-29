// SPDX-License-Identifier: AGPL-3.0-only
//! Live data for the front end. The subscriptions are the crate pc-marmot's; here is the channel of Tauri that carries
//! their messages. See docs/subscriptions.md.

mod channel;

pub use channel::{ChannelId, SubscriptionChannel};
pub use pc_marmot::subscriptions::*;
