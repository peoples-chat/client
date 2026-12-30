// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Forwarding/MessageForwardViewModel.swift (sendMedia), over
// MDK v0.19.0's crates/marmot-uniffi/src/commands/local_submissions.rs (upload_media_with_client_token)
//! Forwarding. Text is forwarded with `sendTextWithClientToken`; this is for attachments. See docs/forward.md.

use super::messages::for_user;
use crate::{Core, forward, ids::group_id_from_hex};
pub use crate::{
    forward::ForwardedAttachment, ipc::U64Text, messages::LocalSendAcceptance,
    subscriptions::OpenError,
};

crate::api! { $ forward as forward_api;
    /// Sends attachments of a message of `sourceGroupIdHex` into `destinationGroupIdHex` as one new message, with `caption` under
    /// them: the bytes kept on this device, encrypted again for that chat. 1 to 10 attachments, 50 MiB together. One that is not
    /// kept here is refused (`invalidMediaReference`), and nothing is sent. `clientToken` is new for each message; MDK refuses a
    /// token it took before (`runtime`), and `localSendStatus` answers what that one sent. Answers once MDK stored the message.
    async fn forward_attachments(core, scope_id: U64Text, source_group_id_hex: String,
        attachments: Vec<ForwardedAttachment>, destination_group_id_hex: String, caption: Option<String>,
        client_token: String) -> Result<LocalSendAcceptance, OpenError>;
}

pub async fn forward_attachments(
    core: &Core,
    scope_id: U64Text,
    source_group_id_hex: String,
    attachments: Vec<ForwardedAttachment>,
    destination_group_id_hex: String,
    caption: Option<String>,
    client_token: String,
) -> Result<LocalSendAcceptance, OpenError> {
    let source = group_id_from_hex(&source_group_id_hex)?;
    let destination = group_id_from_hex(&destination_group_id_hex)?;
    forward::check_count(&attachments)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = forward::forward(
        &lease.runtime,
        account,
        &source,
        &destination,
        attachments,
        caption,
        client_token,
    );
    Ok(sent.await?)
}
