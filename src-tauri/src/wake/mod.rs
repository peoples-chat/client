// SPDX-License-Identifier: AGPL-3.0-only
//! The wake collector is the crate pc-domain's `notify::wake`. Here are the C functions the
//! iOS notification extension calls it through (`ffi.rs`). See docs/notifications.md.

pub mod ffi;
#[cfg(test)]
mod fixture_tests;
