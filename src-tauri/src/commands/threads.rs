// SPDX-License-Identifier: AGPL-3.0-only
//! Threads: a message that answers another one in a thread (NIP-22, kind 1111). Reading a thread needs no command: every
//! row of a conversation window says in `thread` where it is. See docs/threads.md.

pub use pc_domain::api::threads::*;

pc_domain::threads_api!(table_commands $);
