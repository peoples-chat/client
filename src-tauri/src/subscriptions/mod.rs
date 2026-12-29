// SPDX-License-Identifier: AGPL-3.0-only
//! Live data for the front end. The subscriptions are the crate pc-marmot's, and the channel of Tauri that carries
//! their messages is pc-tauri's. See docs/subscriptions.md.

pub use pc_marmot::subscriptions::*;
