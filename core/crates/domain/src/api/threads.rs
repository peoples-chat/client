// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/message.rs (send_thread_message), as
// whitenoise-linux/app/threads.odin uses it.
//! Threads: a message that answers another one in a thread (NIP-22, kind 1111). Reading a thread needs no command: every
//! row of a conversation window says in `thread` where it is. See docs/threads.md.

use super::messages::{for_user, message_id};
use crate::{Core, ids::group_id_from_hex, messages::newest_second};
pub use crate::{ipc::U64Text, messages::SendSummary, subscriptions::OpenError};

crate::api! { $ threads as threads_api;
    /// Answers `parentMessageIdHex` in its thread: the root's when the parent is a message of a thread, the parent's own
    /// otherwise. MDK makes the thread's `E`, `K`, `P`, `e` and `k` tags from the parent's row and refuses them in `tags`;
    /// it makes the tags of the people the text mentions. `tags` are others, such as NIP-30 `emoji`. The parent must be
    /// stored on this device and not deleted: else it is `Runtime` with "thread parent is unavailable" (or "thread root is
    /// unavailable") in its details, and nothing is sent. It answers once the message was published, as a poll does.
    async fn send_thread_message(core, scope_id: U64Text, group_id_hex: String, parent_message_id_hex: String,
        text: String, tags: Vec<Vec<String>>) -> Result<SendSummary, OpenError>;
}

pub async fn send_thread_message(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    parent_message_id_hex: String,
    text: String,
    tags: Vec<Vec<String>>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let parent = message_id(parent_message_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let newest = newest_second(&lease, &scope.account().account_ref, &group_id_hex).await;
    let sent = scope.sends().started(&group_id_hex, newest, || {
        lease.runtime.send_thread_message(
            &scope.account().account_ref,
            &group,
            &parent,
            text,
            Vec::new(),
            tags,
        )
    });
    Ok(sent.await?.into())
}
