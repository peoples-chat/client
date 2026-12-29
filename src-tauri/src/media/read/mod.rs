// SPDX-License-Identifier: AGPL-3.0-only
//! Reading attachments is the crate pc-domain's `media::read`; this module names it again. Here is the system's
//! protection for a copy that is lent (`protection`).

pub(crate) mod protection;

pub use pc_domain::media::read::*;
