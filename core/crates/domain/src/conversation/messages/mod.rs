// SPDX-License-Identifier: AGPL-3.0-only
//! What sends and drafts are on the wire. The commands are in api/messages.rs. See docs/messages.md.

mod draft;
mod order;
pub mod retry;
mod send;

pub use draft::{DraftRevisions, MessageDraftAttachmentInput};
pub use order::SendOrder;
pub use order::newest_second;
pub use send::{
    DiscardFailedSendOutcome, DiscardFailedSendResult, LocalSendAcceptance, LocalSendStatus,
    SendAcceptDisposition, SendMaintenanceDisposition, SendSummary,
};
