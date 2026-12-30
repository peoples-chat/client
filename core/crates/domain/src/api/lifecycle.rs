// SPDX-License-Identifier: AGPL-3.0-only
//! Opening, suspending and closing the runtime.

use crate::Core;
pub use crate::runtime::{RuntimeError, RuntimeState};

crate::api! { $ lifecycle as lifecycle_api;
    /// Where the runtime is in its life. `runtimeStateChanged` follows it.
    fn runtime_state(core) -> RuntimeState;

    /// Tries again to start the runtime after it failed. Answers with the state once it runs.
    async fn start_runtime(core) -> Result<RuntimeState, RuntimeError>;
}

pub fn runtime_state(core: &Core) -> RuntimeState {
    core.runtime().state()
}

pub async fn start_runtime(core: &Core) -> Result<RuntimeState, RuntimeError> {
    core.runtime().start().await
}
