//! The core's own copies of message text (#127). MDK keeps messages in its encrypted databases;
//! the core keeps a received radio message's text only until MDK has the message too, encrypted
//! meanwhile. Once MDK has it, in whatever state, MDK's record is the only one: a deletion (#122)
//! of it has no copy left to reach.
//!
//! A radio message whose relay copy hasn't come is out of MDK's reach. In a chat whose messages
//! disappear, [`super::expiry`] drops its text when its time is up (#124).

use super::{Core, radio_view};
use crate::interface::Message;
use crate::radio_store::RadioMessage;

impl Core {
    /// Takes the account's data key into use, and encrypts what an earlier version kept in plain.
    pub(super) fn use_data_key(&self, account_hex: &str) {
        let vault = &self.inner.vault;
        vault.use_account(account_hex);
        // The saved contacts open with this key (#176).
        self.inner.saved_contacts.reread();
        let sealed = self
            .inner
            .radio_store
            .seal_plain(|text, id| vault.seal(text, id));
        if let Err(error) = sealed.and_then(|()| self.inner.outbox.seal_plain()) {
            log::warn!("could not encrypt the messages kept so far: {error}");
        }
    }

    /// Drops the texts of the messages MDK has by now: their relay copies may have come while the
    /// app was closed.
    pub(super) fn settle_radio_copies(&self, account_hex: &str) {
        for kept in self.inner.radio_store.messages_with_text() {
            self.settle_radio_copy(account_hex, &kept);
        }
    }

    /// Drops the text of `kept` if MDK has the message. Returns whether it does.
    pub(super) fn settle_radio_copy(&self, account_hex: &str, kept: &RadioMessage) -> bool {
        let has = self
            .inner
            .messaging
            .has_message(account_hex, &kept.chat_id, &kept.id);
        if has {
            self.drop_radio_text(&kept.id);
        }
        has
    }

    /// MDK has the message `id`: the radio store keeps its text no longer.
    pub(super) fn drop_radio_text(&self, id: &str) {
        if let Err(error) = self.inner.radio_store.drop_text(id) {
            log::warn!("could not drop a radio message's text: {error}");
        }
    }

    /// The message `kept` as a chat's history shows it while only the radio store has it.
    pub(super) fn radio_only_message(
        &self,
        account_hex: &str,
        kept: &RadioMessage,
    ) -> Option<Message> {
        if !kept.holds_text() || self.settle_radio_copy(account_hex, kept) {
            return None;
        }
        let text = match &kept.sealed {
            Some(sealed) => self.inner.vault.open(sealed, &kept.id)?,
            None => kept.plain.clone()?,
        };
        Some(radio_view(kept, text))
    }
}
