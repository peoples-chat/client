// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift
//! The event that tells the front end where the runtime is in its life. The state itself is the crate pc-marmot's
//! (`runtime::RuntimeState`); the event is Tauri's, so it is here.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

use super::RuntimeState;

/// The runtime's state changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStateChanged {
    pub state: RuntimeState,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{RuntimeErrorCode, RuntimePhase};

    #[test]
    fn the_state_is_serialised_in_camel_case() {
        let state = RuntimeState {
            phase: RuntimePhase::Failed,
            generation: 2,
            error: Some(RuntimeErrorCode::RuntimeOwnershipContention.into()),
        };
        assert_eq!(
            serde_json::to_value(RuntimeStateChanged { state }).expect("serialise"),
            serde_json::json!({"state": {
                "phase": "failed",
                "generation": 2,
                "error": {"code": "runtimeOwnershipContention"},
            }})
        );
    }
}
