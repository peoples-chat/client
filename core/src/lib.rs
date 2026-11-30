//! Protocol core of peoples.chat.
//!
//! All protocol logic lives here: identity, Marmot messaging, radio transports, transport
//! selection and recovery. The crate must not depend on Tauri or on any interface code, so
//! that the same core can run without a web view (background radio and push handling) and
//! can be wrapped by a native shell if needed.

mod app;
pub mod interface;
mod invite;
mod invites;
mod keys;
mod known_chats;
mod messaging;
mod nip05;
mod outbox;
mod photo;
mod private_file;
pub mod radio;
mod radio_store;
mod reach;
mod saved_contacts;
mod transport;
mod vault;

pub use app::{Core, MAX_ABOUT_CHARS, MAX_NAME_CHARS, MIN_EXPORT_PASSWORD_CHARS};
pub use messaging::{
    CHAT_MEDIA_SERVERS, CLIENT_NAME, ChatForm, ChatItem, ChatItems, ChatMembership,
    DEFAULT_INBOX_RELAYS, DEFAULT_RELAYS, DirectChat, DirectChats, ExistingAccount,
    INVITE_TOKEN_KIND, InviteToken, Messaging, MessagingError, MessagingOptions, NewAccount,
    PREVIOUS_DEFAULT_RELAYS, PROJECT_RELAYS, RADIO_ADDRESS_KIND, RadioAddressItem, RelayLink,
    RelayLinks, RelayLists, TextMessage, WHITE_NOISE_RELAYS, chat_media_servers, inbox_relays,
    lookup_relays, previous_relays, profile_copy_relays,
};
pub use radio_store::Transmission;
pub use reach::DOWN_AFTER;

/// Version of the core, shown by the shell to prove that the core is linked in.
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_matches_the_package_version() {
        assert_eq!(version(), env!("CARGO_PKG_VERSION"));
        assert!(!version().is_empty());
    }
}
