// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls; see plugins/call/README.md.
//! The plugin `call` as the core's ports: the phone's own call screen (`PhoneCallScreen`), which the core tells of
//! every account's calls and listens to (`pc_domain::calls::phone`), and what the commands ask the system at a call
//! (`CallScreen`). The core's types of a report and of what the user did are turned into the plugin's and back here,
//! case by case.

use tauri::{AppHandle, Wry};
use tauri_plugin_call::{Error, SystemCall};

use pc_domain::ports::call_screen as core;

/// The phone's own call screen, for the core.
pub(crate) struct Phone(pub(crate) SystemCall<Wry>);

#[async_trait::async_trait]
impl pc_domain::ports::PhoneCallScreen for Phone {
    async fn report(&self, report: core::Report) -> Result<(), core::ReportError> {
        let report = report_of(report);
        match self.0.report(&report).await {
            Ok(()) => Ok(()),
            // Do Not Disturb, a blocked caller: the app's own screen rings alone.
            Err(Error::Refused) => Err(core::ReportError::Refused),
            Err(_) => {
                log::warn!("the system's call screen failed ({})", report.command());
                Err(core::ReportError::Failed)
            }
        }
    }

    async fn listen(&self, heard: core::HeardOnScreen) -> bool {
        self.0
            .listen(move |event| heard(event_of(event)))
            .await
            .is_ok()
    }
}

/// The core's report in the plugin's words.
fn report_of(report: core::Report) -> tauri_plugin_call::Report {
    use tauri_plugin_call::Report;
    match report {
        core::Report::Incoming {
            call_id,
            caller,
            video,
        } => Report::Incoming {
            call_id,
            caller,
            video,
        },
        core::Report::Outgoing {
            call_id,
            callee,
            video,
        } => Report::Outgoing {
            call_id,
            callee,
            video,
        },
        core::Report::Answered { call_id } => Report::Answered { call_id },
        core::Report::Connecting { call_id } => Report::Connecting { call_id },
        core::Report::Connected { call_id } => Report::Connected { call_id },
        core::Report::Ended { call_id, reason } => Report::Ended {
            call_id,
            reason: end_reason_of(reason),
        },
        core::Report::Muted { call_id, muted } => Report::Muted { call_id, muted },
        core::Report::Speaker { call_id, speaker } => Report::Speaker { call_id, speaker },
    }
}

fn end_reason_of(reason: core::EndReason) -> tauri_plugin_call::EndReason {
    use tauri_plugin_call::EndReason;
    match reason {
        core::EndReason::RemoteEnded => EndReason::RemoteEnded,
        core::EndReason::Unanswered => EndReason::Unanswered,
        core::EndReason::Failed => EndReason::Failed,
        core::EndReason::AnsweredElsewhere => EndReason::AnsweredElsewhere,
        core::EndReason::DeclinedElsewhere => EndReason::DeclinedElsewhere,
    }
}

/// What the plugin heard on the system's screen, in the core's words.
fn event_of(event: tauri_plugin_call::SystemEvent) -> core::SystemEvent {
    use tauri_plugin_call::SystemEvent;
    match event {
        SystemEvent::Answer { call_id } => core::SystemEvent::Answer { call_id },
        SystemEvent::End { call_id } => core::SystemEvent::End { call_id },
        SystemEvent::Muted { call_id, muted } => core::SystemEvent::Muted { call_id, muted },
        SystemEvent::Route { call_id, route } => core::SystemEvent::Route {
            call_id,
            route: route_of(route),
        },
    }
}

fn route_of(route: tauri_plugin_call::AudioRoute) -> core::AudioRoute {
    use tauri_plugin_call::AudioRoute;
    match route {
        AudioRoute::Earpiece => core::AudioRoute::Earpiece,
        AudioRoute::Speaker => core::AudioRoute::Speaker,
        AudioRoute::Bluetooth => core::AudioRoute::Bluetooth,
        AudioRoute::Wired => core::AudioRoute::Wired,
    }
}

/// The system's side of a call for the core's commands (`ports::CallScreen`).
pub(crate) struct Screen(pub(crate) AppHandle);

/// System Settings, Privacy & Security, Screen & System Audio Recording.
#[cfg(target_os = "macos")]
const SCREEN_ACCESS_SETTINGS: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

#[async_trait::async_trait]
impl pc_domain::ports::CallScreen for Screen {
    /// Android asks with its own dialog, once. iOS and a computer ask by themselves when the call opens the microphone:
    /// the plugin answers `Unsupported` there, which is none here, as when the phone did not answer.
    async fn ask_microphone(&self) -> Option<bool> {
        use tauri_plugin_phone::PhoneExt;
        self.0.phone().ask_microphone().await.ok()
    }

    fn open_screen_access_settings(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            tauri_plugin_opener::open_url(SCREEN_ACCESS_SETTINGS, None::<&str>).is_ok()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A report of the core reaches the native side by the plugin's command, with the plugin's fields; what the native
    /// side sends is heard in the core's words.
    #[test]
    fn reports_reach_the_native_side_by_command_with_camel_case_fields() {
        let report = report_of(core::Report::Ended {
            call_id: "c".into(),
            reason: core::EndReason::AnsweredElsewhere,
        });
        assert_eq!(report.command(), "reportEnded");
        assert_eq!(
            serde_json::to_value(&report).unwrap(),
            serde_json::json!({"type": "ended", "callId": "c", "reason": "answeredElsewhere"})
        );
        let speaker = report_of(core::Report::Speaker {
            call_id: "c".into(),
            speaker: true,
        });
        assert_eq!(speaker.command(), "setSpeaker");
        assert_eq!(speaker.call_id(), "c");
        let event: tauri_plugin_call::SystemEvent =
            serde_json::from_str(r#"{"type":"route","callId":"c","route":"bluetooth"}"#).unwrap();
        assert_eq!(
            event_of(event),
            core::SystemEvent::Route {
                call_id: "c".into(),
                route: core::AudioRoute::Bluetooth
            }
        );
    }

    /// Each of the core's reports is the plugin's of the same name, and each route and reason keeps its own.
    #[test]
    fn every_report_reason_and_route_keeps_its_name() {
        let id = || "c".to_owned();
        let commands = [
            (
                core::Report::Incoming {
                    call_id: id(),
                    caller: "Ada".into(),
                    video: true,
                },
                "reportIncoming",
            ),
            (
                core::Report::Outgoing {
                    call_id: id(),
                    callee: "Ada".into(),
                    video: false,
                },
                "reportOutgoing",
            ),
            (core::Report::Answered { call_id: id() }, "reportAnswered"),
            (
                core::Report::Connecting { call_id: id() },
                "reportConnecting",
            ),
            (core::Report::Connected { call_id: id() }, "reportConnected"),
            (
                core::Report::Muted {
                    call_id: id(),
                    muted: true,
                },
                "setMuted",
            ),
        ];
        for (report, command) in commands {
            assert_eq!(report_of(report).command(), command);
        }
        assert_eq!(
            serde_json::to_value(report_of(core::Report::Incoming {
                call_id: id(),
                caller: "Ada".into(),
                video: true,
            }))
            .unwrap(),
            serde_json::json!({"type": "incoming", "callId": "c", "caller": "Ada", "video": true})
        );
        let reasons = [
            (core::EndReason::RemoteEnded, "remoteEnded"),
            (core::EndReason::Unanswered, "unanswered"),
            (core::EndReason::Failed, "failed"),
            (core::EndReason::AnsweredElsewhere, "answeredElsewhere"),
            (core::EndReason::DeclinedElsewhere, "declinedElsewhere"),
        ];
        for (reason, name) in reasons {
            assert_eq!(
                serde_json::to_value(end_reason_of(reason)).unwrap(),
                serde_json::json!(name)
            );
        }
        // A route is told to the page by the core's type, and comes from the native side as the plugin's.
        for name in ["earpiece", "speaker", "bluetooth", "wired"] {
            let route: tauri_plugin_call::AudioRoute =
                serde_json::from_value(serde_json::json!(name)).unwrap();
            assert_eq!(
                serde_json::to_value(route_of(route)).unwrap(),
                serde_json::json!(name)
            );
        }
    }
}
