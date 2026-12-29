// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift
//! Where the runtime is in its life, as the front end sees it.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::RuntimeError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RuntimePhase {
    /// Being opened and started.
    Starting,
    /// Local data can be read and changed. Relays may still be connecting.
    Running,
    /// Closing for the background. Nothing new is admitted.
    Suspending,
    /// Closed for the background; the next foreground opens it again.
    Suspended,
    /// Could not start. Only an explicit retry tries again.
    Failed,
    /// Closed for good: the app is exiting.
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeState {
    pub phase: RuntimePhase,
    /// How many times the runtime has started. A result from an older generation is out of date.
    pub generation: u32,
    /// Why the phase is `failed`.
    pub error: Option<RuntimeError>,
}

impl RuntimeState {
    pub(super) const INITIAL: Self = Self {
        phase: RuntimePhase::Starting,
        generation: 0,
        error: None,
    };
}
