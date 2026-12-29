// SPDX-License-Identifier: AGPL-3.0-only
//! People: who was meant, searching, the people of the account's chats, profiles, follows and pictures. The commands are
//! in commands/people.rs. See docs/people.md.

use pc_rules::address;
pub(crate) mod directory;
mod fetch;
mod nip05;
pub(crate) mod pictures;
mod recipient;
mod refresh;
pub(crate) mod search;
pub(crate) mod types;

use base64::{Engine, engine::general_purpose::STANDARD};

pub use directory::{ConversationChoice, GroupsWithPerson, KnownPerson, SharedGroup};
pub use nip05::Nip05Verification;
pub use recipient::RecipientResolution;
pub use search::{MatchQuality, MatchedField, UserSearchResult, UserSearchState};
pub use types::{
    CachedIdentity, FollowAvailability, FollowAvailabilityPage, FollowAvailabilityRefreshPhase,
    FollowAvailabilityRefreshStatus, FollowAvailabilitySource, FollowAvailabilityState,
    PersonProfile,
};

pub(crate) use address::image_url;
#[cfg(test)]
pub(crate) use fetch::{Attempt, Endpoint, FetchedPage, Resolver, exchange};
pub(crate) use fetch::{FetchError, FetchRequest, PageTransport, PinnedFetcher, Transport};
pub(crate) use refresh::refresh_profile;

use self::pictures::Pictures;
use crate::error::CommandError;

/// The people area's state.
pub struct People {
    transport: Transport,
    pictures: Pictures,
}

impl People {
    pub(crate) fn new(transport: Transport) -> Self {
        Self {
            transport,
            pictures: Pictures::default(),
        }
    }

    pub(crate) async fn resolve(&self, text: &str) -> RecipientResolution {
        recipient::resolve(&self.transport, text).await
    }

    pub(crate) async fn verify(&self, address: &str, account_id_hex: &str) -> Nip05Verification {
        nip05::verify(&self.transport, address, account_id_hex).await
    }

    /// The fetch from addresses other people chose, which the GIFs at GIPHY share (media/giphy.rs).
    pub(crate) fn transport(&self) -> &Transport {
        &self.transport
    }

    pub(crate) fn clear_pictures(&self) {
        self.pictures.clear();
    }
}

/// A picture made in the web view, for an upload. It is small, so it crosses as base64.
pub(crate) fn decode_picture(data: &str) -> Result<Vec<u8>, CommandError> {
    STANDARD
        .decode(data)
        .map_err(|_| CommandError::InvalidMediaReference {
            details: "the picture is not base64".to_owned(),
        })
}

#[cfg(test)]
pub(crate) mod testing {
    use super::People;
    pub(crate) use super::{
        fetch::Transport,
        nip05::tests::{answering, serving},
        pictures::tests::PNG,
    };

    pub(crate) fn people(transport: Transport) -> People {
        People::new(transport)
    }
}
