// SPDX-License-Identifier: AGPL-3.0-only
//! Where the back end meets `marmot-app`, which owns all protocol state.

use std::path::Path;

use marmot_app::MarmotApp;

/// The `marmot-app` over the files in `root`, with no relays configured. It opens no connection.
pub fn marmot_app(root: &Path) -> MarmotApp {
    MarmotApp::with_relays(root, Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_marmot_app_has_no_accounts() {
        let root = tempfile::tempdir().expect("temporary directory");
        let unread = marmot_app(root.path())
            .account_unread_summary()
            .expect("read the accounts");
        assert!(unread.is_empty());
    }
}
