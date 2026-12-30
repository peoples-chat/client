// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/local_submissions.rs (sends),
// conversation_window.rs (drafts), message.rs (discarding a send) and chat_list.rs (what was read).
//! Sends, drafts and read state. Every command names the scope it is for, so one that comes after a switch of accounts is
//! refused instead of reaching the next account. See docs/messages.md.

pub use pc_domain::api::messages::*;

pc_domain::messages_api!(table_commands $);
