// SPDX-License-Identifier: AGPL-3.0-only
//! What an account's scope reaches of the core it is in. Each is one per core: two cores in one process, as the
//! development host has them, share none of it (docs/core-split/README.md, D7).

use std::sync::Arc;

use crate::{
    calls::{CallFollowers, MediaEngine},
    connectivity::Connectivity,
    notify::notices::{NoNotices, Notices},
    ports::{CoreEvent, EventSink},
    radio::background::Carriers,
};

/// A handle: its copies are the same parts.
#[derive(Clone)]
pub struct Around {
    /// The recovery a relay's return asks for.
    pub connectivity: Connectivity,
    /// The radio paths that carry the messages.
    pub carriers: Carriers,
    /// What follows each account's calls from their start.
    pub call_followers: CallFollowers,
    /// The engine an account's calls run their sound and pictures on. None: the build's own, one per process
    /// (`calls::media::default_engine`).
    pub media_engine: Option<Arc<dyn MediaEngine>>,
    /// Where a text over the radio is shown.
    pub notices: Arc<dyn Notices>,
    /// Where a contact within radio range is told.
    pub events: Arc<dyn EventSink>,
}

/// A core's own, which tells and shows nothing: for a session that no core made, as in tests of one area.
impl Default for Around {
    fn default() -> Self {
        Self {
            connectivity: Connectivity::default(),
            carriers: Carriers::default(),
            call_followers: CallFollowers::default(),
            media_engine: None,
            notices: Arc::new(NoNotices),
            events: Arc::new(|_: CoreEvent| {}),
        }
    }
}
