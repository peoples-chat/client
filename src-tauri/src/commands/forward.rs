// SPDX-License-Identifier: AGPL-3.0-only
//! Forwarding. Text is forwarded with `sendTextWithClientToken`; this is for attachments. See docs/forward.md.

pub use pc_domain::api::forward::*;

pc_domain::forward_api!(table_commands $);
