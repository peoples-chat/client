// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! What the tests of the dev host share.

use std::sync::OnceLock;

/// One runtime for every test of this process: the cores' tasks start on the runtime that was named first
/// (pc-marmot's executor.rs), so it has to outlive each test.
///
/// It stays when the last test's process leaves. So a test ends its worlds before it ends: a core that still read its
/// database then has crashed the process, since SQLCipher frees what it has when a process leaves.
pub(crate) fn runtime() -> &'static tokio::runtime::Runtime {
    static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| super::runtime().expect("a runtime"))
}
