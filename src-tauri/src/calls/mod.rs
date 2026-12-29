// SPDX-License-Identifier: AGPL-3.0-only
//! The calls of the active account are the crate pc-domain's `calls`; this module names it again. Here is Android's
//! shim for the engine, which Kotlin finds by name in the app's library.

#[doc(hidden)]
#[cfg(all(target_os = "android", feature = "calls-media"))]
mod android;

pub use pc_domain::calls::*;

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use crate::runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    };

    /// Which builds have a media engine is this crate's to say, with its feature `calls-media` (#997). That the app
    /// offers calls where there is one is the core's test (core/crates/domain/src/api/calls_tests.rs).
    #[test]
    fn the_build_has_an_engine_with_the_feature_calls_media() {
        assert!(pc_domain::calls::media::HAS_ENGINE == cfg!(feature = "calls-media"));
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let owner = RuntimeOwner::new(MarmotHost::new(None, config));
        let told = Arc::new(|_: pc_domain::ports::CoreEvent| {});
        let core = pc_domain::Core::builder(owner, crate::commands::app::about(), told).build();
        #[cfg(not(target_os = "android"))]
        assert_eq!(
            crate::commands::calls::calls_available(&core),
            cfg!(feature = "calls-media")
        );
        #[cfg(all(feature = "calls-media", target_os = "macos"))]
        assert!(
            crate::commands::calls::calls_available(&core),
            "a Mac build makes calls"
        );
    }
}
