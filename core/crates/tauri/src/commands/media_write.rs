// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/media.rs (upload_message_draft_attachments),
// conversation_window.rs (stage_message_draft_attachment_file, read_message_draft_attachment) and local_submissions.rs
// (send_message_draft_with_client_token with uploads), and whitenoise-ios/whitenoise-ios/Conversation/MediaFileUpload.swift
//! Attachments: uploads. An attachment goes into the draft first, from a file or from bytes, made ready as White Noise iOS
//! makes it; the draft's attachments are uploaded when the user sends, and the draft is sent with them. Every command names
//! the scope it is for. See docs/uploads.md.

pub use pc_domain::api::media_write::*;

pc_domain::media_write_api!(table_commands $);
