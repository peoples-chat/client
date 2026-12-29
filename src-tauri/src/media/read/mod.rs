// SPDX-License-Identifier: AGPL-3.0-only
//! Reading attachments is the crate pc-domain's `media::read`; this module names it again. Here are the scheme
//! `attachment` (`serve`), until it is a function of the core (docs/core-split/README.md, D5), and the system's
//! protection for a copy that is lent (`protection`).

pub(crate) mod protection;
pub(crate) mod serve;

pub use pc_domain::media::read::*;
