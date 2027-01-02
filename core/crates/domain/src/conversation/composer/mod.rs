// SPDX-License-Identifier: AGPL-3.0-only
//! The composer of each chat: what is written, its draft in MDK, and what is sent from it; and the composers of an answer
//! in a thread and of an edit, which have no draft (`text.rs`). See docs/composer.md.

pub mod keeper;
pub mod mdk;
pub mod mentions;
pub mod text;
