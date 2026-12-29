// SPDX-License-Identifier: AGPL-3.0-only
//! Sending attachments is the crate pc-domain's `media::write`; this module names it again. The Apple encoder, which
//! calls the share plugin's crate, is here.

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) mod shrink_apple;

pub use pc_domain::media::write::*;
