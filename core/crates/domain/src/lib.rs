// SPDX-License-Identifier: AGPL-3.0-only
//! What the app does, area by area (docs/core-split/README.md, 4.3). It names MDK and the crates of the radio, the
//! calls, the linking and the media, and no Tauri: what an area needs from the system it is given.
//!
//! The areas come here one group at a time (P1.9). Until all are here, the app's module of the same name names an
//! area's items again and keeps what still names Tauri.

// `api!` reads a table one argument at a time, and the account setup's table is longer than the default depth allows.
#![recursion_limit = "256"]

pub mod api;
pub mod calls;
pub mod chats;
pub mod conversation;
mod door;
pub mod identity;
pub mod media;
pub mod network;
pub mod notify;
pub mod ports;
pub mod radio;
pub mod session;
pub mod updates;

pub use door::{Core, CoreBuilder};

// The names these had while the files here were the app's own modules, and each area a folder of its own. The files
// still say `crate::accounts`, `crate::scope` and so on.
use chats::{groups, invites, people, safety};
use conversation::{emoji, forward, link_previews, messages, mutations, polls, search, stickers};
use identity::{accounts, backup, devices, linking, nip46, onboarding};
use media::storage;
use network::connectivity;
use pc_marmot::{error, executor, ids, runtime, subscriptions, wire as ipc};
use session as scope;
