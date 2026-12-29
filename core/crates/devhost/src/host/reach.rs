// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! What a world's core reaches besides the world's relay: nothing. The app's core fetches from addresses other people
//! chose (who a Nostr address names, profile pictures, GIFs, the pages that links are previewed from), and offers a
//! remote signer two public relays to answer on. In a world every fetch fails as on a machine without a network, and
//! a remote signer is offered the world's relay.

use std::sync::Arc;

use pc_domain::{
    CoreBuilder,
    chats::people::{FetchError, PageTransport, People, Transport},
};

/// Gives the core a network that ends at this machine. `relay` is the world's.
pub(crate) fn within(builder: CoreBuilder, relay: &str) -> CoreBuilder {
    // No address for any name: what a fetch gets where there is no network.
    let people: Transport = Arc::new(|_| Box::pin(async { Err(FetchError::ResolutionFailed) }));
    let pages: PageTransport = Arc::new(|_| Box::pin(async { Err(FetchError::ResolutionFailed) }));
    builder
        .people(People::new(people))
        .pages(pages)
        .signer_relays(vec![relay.to_owned()])
}
