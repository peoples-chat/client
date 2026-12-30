// SPDX-License-Identifier: AGPL-3.0-only
//! Owns the one `marmot-app` runtime: how it is configured, opened, started, suspended and closed. See docs/runtime.md.

mod config;
pub mod deployment;
pub mod development;
mod development_secrets;
mod error;
mod host;
mod lease;
mod legacy_id;
mod owner;
mod state;
pub mod storage_root;
#[doc(hidden)]
pub mod testing;

pub use config::{RuntimeConfig, SecretStorage};
pub use development_secrets::{
    DIRECTORY as DEVELOPMENT_SECRETS_DIRECTORY, DevelopmentSecrets, OpenKeychain, WriteTo,
};
pub use error::{RuntimeError, RuntimeErrorCode};
pub use host::{MarmotHost, OpenRuntime};
pub use lease::{Maintenance, RuntimeLease};
pub use owner::{RetryPolicy, RuntimeHost, RuntimeOwner};
pub use state::{RuntimePhase, RuntimeState};

/// The owner of the app's real runtime.
pub type AppRuntime = RuntimeOwner<MarmotHost>;
