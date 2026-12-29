// SPDX-License-Identifier: AGPL-3.0-only
//! Remote signers (NIP-46). A pairing is started, its grants approved, and its signer connected; then it signs in, or
//! pairs an existing account again. An account's session is read back, reconnected, reviewed and ended by account. What
//! fails is `Nip46` with MDK's reason. See docs/remote-signer.md.

pub use pc_domain::api::nip46::*;

pc_domain::nip46_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../nip46/command_tests.rs"]
mod command_tests;
