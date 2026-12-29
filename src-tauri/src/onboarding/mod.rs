// SPDX-License-Identifier: AGPL-3.0-only
//! Signing up and in is the crate pc-domain's `identity::onboarding`; this module names it again. Here is the system's
//! clipboard (`clipboard`, AppKit and UIKit), which the shell keeps (docs/core-split/README.md, the port `Pasteboard`).

pub mod clipboard;

pub use pc_domain::identity::onboarding::*;
