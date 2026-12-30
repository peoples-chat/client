// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift
//! What is told of the app as a whole, whoever's account is active: where the runtime is in its life, whether the
//! app's window has the focus, the app coming and going, and a link the system opened it with. The state of the
//! runtime is the crate pc-marmot's (`runtime::RuntimeState`), and the core follows it (`Core::start`); the other three
//! the system tells whoever runs the core, who tells the core (`Core::focus_changed`, `scene_changed`, `link_opened`).

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{ports::platform::SceneChange, runtime::RuntimeState};

/// The runtime's state changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStateChanged {
    pub state: RuntimeState,
}

/// The app's window got or lost the focus.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppFocusChanged {
    pub focused: bool,
}

/// The system opened the app with a link. `takeOpenedLink` has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkOpened {}

/// The app came or went, on a phone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScenePhaseChanged {
    pub change: SceneChange,
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{Arc, Mutex},
        time::Duration,
    };

    use super::*;
    use crate::{
        Core,
        accounts::testing::TURN,
        api::app::AppInfo,
        ports::{CoreEvent, platform::ScenePhase},
        runtime::{
            AppRuntime, MarmotHost, RuntimeErrorCode, RuntimeOwner, RuntimePhase,
            testing::{self, MemorySecretStore},
        },
    };

    /// What a core told of the app as a whole, each as the page gets it.
    type Told = Arc<Mutex<Vec<(&'static str, serde_json::Value)>>>;

    fn core_over(runtime: AppRuntime) -> (Core, Told) {
        let told = Told::default();
        let heard = Arc::clone(&told);
        let json = |payload: serde_json::Result<serde_json::Value>| payload.expect("JSON");
        let events = Arc::new(move |event: CoreEvent| {
            let one = match event {
                CoreEvent::RuntimeStateChanged(payload) => {
                    ("runtime", json(serde_json::to_value(payload)))
                }
                CoreEvent::AppFocusChanged(payload) => {
                    ("focus", json(serde_json::to_value(payload)))
                }
                CoreEvent::ScenePhaseChanged(payload) => {
                    ("scene", json(serde_json::to_value(payload)))
                }
                CoreEvent::LinkOpened(payload) => ("link", json(serde_json::to_value(payload))),
                _ => return,
            };
            heard.lock().expect("told").push(one);
        });
        let about = AppInfo {
            version: "1.0.0".into(),
            mdk_version: "1.0.0".into(),
            mdk_commit: "0000000".into(),
        };
        (Core::builder(runtime, about, events).build(), told)
    }

    fn told(told: &Told) -> Vec<(&'static str, serde_json::Value)> {
        told.lock().expect("told").clone()
    }

    /// The phases the runtime was told to be in, once the last of them is `phase`.
    async fn phases_until(told: &Told, phase: &str) -> Vec<String> {
        let phases = || -> Vec<String> {
            self::told(told)
                .into_iter()
                .filter(|(name, _)| *name == "runtime")
                .map(|(_, payload)| {
                    payload["state"]["phase"]
                        .as_str()
                        .expect("a phase")
                        .to_owned()
                })
                .collect()
        };
        let waited = tokio::time::timeout(Duration::from_secs(60), async {
            while phases().last().map(String::as_str) != Some(phase) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        assert!(waited.is_ok(), "never {phase}: {:?}", phases());
        phases()
    }

    #[tokio::test]
    async fn the_focus_the_scene_and_an_opened_link_are_told_as_the_core_hears_of_them() {
        let runtime = RuntimeOwner::new(MarmotHost::new(
            None,
            testing::config(Vec::new(), MemorySecretStore::default()),
        ));
        let (core, heard) = core_over(runtime);
        core.focus_changed(true);
        core.scene_changed(SceneChange {
            phase: ScenePhase::Background,
            at_ms: 1_764_675_600_123.5,
            cover: 3,
        });
        core.link_opened();
        core.focus_changed(false);
        assert_eq!(
            told(&heard),
            [
                ("focus", serde_json::json!({ "focused": true })),
                (
                    "scene",
                    serde_json::json!({
                        "change": { "phase": "background", "atMs": 1_764_675_600_123.5, "cover": 3 }
                    })
                ),
                ("link", serde_json::json!({})),
                ("focus", serde_json::json!({ "focused": false })),
            ]
        );
    }

    /// The core follows the runtime from the moment it is built: what changed before `start` is told when it starts,
    /// and every change after it.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_runtime_s_state_is_told_from_the_moment_the_core_is_built() {
        let _turn = TURN.lock().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let runtime = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(Vec::new(), MemorySecretStore::default()),
        ));
        let (core, heard) = core_over(runtime.clone());
        // Before the core starts: nothing is told yet.
        runtime.start().await.expect("start");
        assert_eq!(told(&heard), []);
        core.start();
        // The state it is in now, once: the states it went through meanwhile are gone.
        assert_eq!(phases_until(&heard, "running").await, ["running"]);
        assert_eq!(
            told(&heard)[0].1,
            serde_json::to_value(RuntimeStateChanged {
                state: runtime.state()
            })
            .expect("JSON")
        );
        // And each change from then on.
        runtime.suspend().await;
        let phases = phases_until(&heard, "suspended").await;
        assert_eq!(phases.first().map(String::as_str), Some("running"));
        runtime.shut_down().await;
    }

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
