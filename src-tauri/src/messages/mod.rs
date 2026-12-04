// SPDX-License-Identifier: AGPL-3.0-only
//! What sends and drafts are on the wire. The commands are in commands/messages.rs. See docs/messages.md.

mod draft;
mod order;
mod send;

pub use draft::{DraftRevisions, MessageDraftAttachmentInput};
pub use order::SendOrder;
pub(crate) use order::newest_second;
pub use send::{
    DiscardFailedSendOutcome, DiscardFailedSendResult, LocalSendAcceptance, LocalSendStatus,
    SendAcceptDisposition, SendMaintenanceDisposition, SendSummary,
};
