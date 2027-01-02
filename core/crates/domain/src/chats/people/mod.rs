// SPDX-License-Identifier: AGPL-3.0-only
//! People: who was meant, searching, the people of the account's chats, profiles, follows and pictures. The commands are
//! in api/people.rs. See docs/people.md.

use pc_rules::address;
pub mod directory;
mod fetch;
pub mod followed;
pub mod nicknames;
mod nip05;
pub mod originals;
pub mod picker;
pub mod pictures;
mod recipient;
mod refresh;
pub mod search;
pub mod types;
pub mod warmup;

use base64::{Engine, engine::general_purpose::STANDARD};

pub use directory::{Contact, ConversationChoice, GroupsWithPerson, KnownPerson, SharedGroup};
pub use nip05::Nip05Verification;
pub use recipient::RecipientResolution;
pub use search::{MatchQuality, MatchedField, UserSearchResult, UserSearchState};
pub use types::{
    CachedIdentity, FollowAvailability, FollowAvailabilityPage, FollowAvailabilityRefreshPhase,
    FollowAvailabilityRefreshStatus, FollowAvailabilitySource, FollowAvailabilityState,
    FollowState, PersonProfile,
};

pub use address::image_url;
#[cfg(test)]
pub use fetch::{Attempt, Endpoint, Resolver, exchange};
pub use fetch::{FetchError, FetchRequest, FetchedPage, PageTransport, PinnedFetcher, Transport};
pub use refresh::refresh_profile;

use std::sync::Arc;

use self::pictures::Pictures;
use crate::error::CommandError;

/// The people area's state. A handle: its copies are the same state.
#[derive(Clone)]
pub struct People {
    transport: Transport,
    pictures: Arc<Pictures>,
}

impl People {
    pub fn new(transport: Transport) -> Self {
        Self {
            transport,
            pictures: Arc::default(),
        }
    }

    pub async fn resolve(&self, text: &str) -> RecipientResolution {
        recipient::resolve(&self.transport, text).await
    }

    pub async fn verify(&self, address: &str, account_id_hex: &str) -> Nip05Verification {
        nip05::verify(&self.transport, address, account_id_hex).await
    }

    /// The fetch from addresses other people chose, which the GIFs at GIPHY share (media/giphy.rs).
    pub fn transport(&self) -> &Transport {
        &self.transport
    }

    pub fn clear_pictures(&self) {
        self.pictures.clear();
    }
}

/// A picture made in the web view, for an upload. It is small, so it crosses as base64.
pub fn decode_picture(data: &str) -> Result<Vec<u8>, CommandError> {
    STANDARD
        .decode(data)
        .map_err(|_| CommandError::InvalidMediaReference {
            details: "the picture is not base64".to_owned(),
        })
}

/// What tests of people start from: this crate's, and with the feature `test-support` the app's.
#[cfg(any(test, feature = "test-support"))]
pub mod testing {
    use std::sync::Arc;

    use serde_json::Value;

    pub use super::fetch::Transport;
    use super::{People, fetch::FetchError};

    pub const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";

    /// Answers every request with this document.
    pub fn serving(document: Value) -> Transport {
        answering(Ok(document.to_string().into_bytes()))
    }

    pub fn answering(answer: Result<Vec<u8>, FetchError>) -> Transport {
        Arc::new(move |_| {
            let answer = answer.clone();
            Box::pin(async move { answer })
        })
    }

    pub fn people(transport: Transport) -> People {
        People::new(transport)
    }
}
