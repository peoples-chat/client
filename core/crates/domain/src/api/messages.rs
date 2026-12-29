// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/local_submissions.rs (sends).
//! Sends. Every command names the scope it is for, so one that comes after a switch of accounts is refused instead of
//! reaching the next account. See docs/messages.md.

use std::sync::Arc;

use crate::{
    Core,
    ids::group_id_from_hex,
    messages::newest_second,
    radio,
    runtime::{AppRuntime, OpenRuntime, RuntimeLease},
    scope::{AccountScope, SessionState},
};
pub use crate::{ipc::U64Text, messages::LocalSendAcceptance, subscriptions::OpenError};

crate::api! { $ messages as messages_api;
    /// Sends text. Answers once the message is stored here; MDK publishes it by itself. `clientToken` has 1 to 128 bytes and is
    /// new for each message: the conversation shows the message with it, and the same call with the same token sends nothing
    /// again. MDK makes the tags of the people the text mentions. `tags` are others: at most 64, of 16 KiB together, and no
    /// `imeta`.
    async fn send_text_with_client_token(core, scope_id: U64Text, group_id_hex: String, text: String,
        tags: Vec<Vec<String>>, client_token: String) -> Result<LocalSendAcceptance, OpenError>;
}

pub async fn send_text_with_client_token(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    text: String,
    tags: Vec<Vec<String>>,
    client_token: String,
) -> Result<LocalSendAcceptance, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let newest = newest_second(&lease, account, &group_id_hex).await;
    let radio_text = tags.is_empty().then(|| text.clone());
    let before = radio::scope::now_seconds();
    // MDK finishes what it admitted also when the page that asked for it is gone.
    let sent = scope.sends().admitted(&group_id_hex, newest, || {
        lease
            .runtime
            .submit_tagged_text(account, &group, text, tags, client_token)
    });
    let accepted = sent.await?;
    if let Some(text) = radio_text {
        let sent_between = before..=radio::scope::now_seconds();
        let group = hex::encode(group.as_slice());
        radio::scope::after_submit(&scope, &group, &accepted.message_id_hex, text, sent_between);
    }
    Ok(accepted.into())
}

/// For what the user asked for, which brings a suspended runtime back. The scope is asked for after that, which can take a
/// while: the account may have been switched since.
pub async fn for_user(
    runtime: &AppRuntime,
    session: &SessionState,
    scope_id: U64Text,
) -> Result<(RuntimeLease<OpenRuntime>, Arc<AccountScope>), OpenError> {
    let lease = runtime.lease_for_user().await?;
    let scope = session.scope(scope_id.into())?;
    Ok((lease, scope))
}
