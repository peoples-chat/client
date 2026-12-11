// SPDX-License-Identifier: AGPL-3.0-only
//! Registers the commands and events with Tauri and generates src/backend/bindings.ts.

use tauri_specta::{Builder, ErrorHandlingMode, collect_events};

use crate::{
    accounts, commands, desktop, devices, error::CommandError, events, groups, ipc, media,
    mutations, push, radio, runtime, subscriptions,
};

/// How the bindings turn a rejected call into a result. A command's own error is an object with a code. Anything else
/// is a fault of the call itself (an unknown command, a bad argument, no permission); it is thrown, and its text is
/// dropped because it can quote the arguments.
const TYPED_ERROR: &str = r#"async function typedError<T, E>(result: Promise<T>): Promise<{ status: "ok"; data: T } | { status: "error"; error: E }> {
    try {
        return { status: "ok", data: await result };
    } catch (e) {
        if (e instanceof Error) throw e;
        if (typeof e === "object" && e !== null && "code" in e) return { status: "error", error: e as E };
        throw new Error("The back end refused the call.");
    }
}

// @ts-ignore: the generator's check of the function above is never read, which tsconfig.json forbids"#;

pub(crate) fn builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .error_handling(ErrorHandlingMode::Result)
        .typed_error_impl(TYPED_ERROR)
        .commands(commands::all())
        .events(collect_events![
            accounts::AccountsChanged,
            accounts::AccountScopeChanged,
            accounts::AccountRemoved,
            desktop::DesktopNotificationDue,
            desktop::MenuCommandChosen,
            desktop::DesktopNotificationOpened,
            devices::events::DevicesChanged,
            devices::events::DeviceUnlinked,
            events::AppFocusChanged,
            events::CallAudioChanged,
            events::LinkOpened,
            events::MediaPickChosen,
            events::ScenePhaseChanged,
            events::ShareReceived,
            crate::linking::device::CodeLinkChanged,
            media::read::AttachmentPermissionChanged,
            media::write::outbox::OutgoingMediaChanged,
            groups::lifecycle::events::GroupNoticeRaised,
            groups::lifecycle::events::GroupStateUpdated,
            crate::invites::InviteJoined,
            mutations::sweep::MessagesExpired,
            crate::plugins::background::BackgroundConnectionChanged,
            crate::plugins::notify::NotificationOpened,
            crate::plugins::notify::NotificationProblem,
            push::PushRegistrationFailed,
            push::PushStatusChanged,
            radio::notice::RadioContactInRange,
            runtime::RuntimeStateChanged,
            crate::updates::UpdateStatusChanged,
        ])
        // What the next areas need on both sides, before a command uses it.
        .typ::<ipc::SelfMembership>()
        .typ::<ipc::MessageTag>()
        .typ::<ipc::TimelineMessageQuery>()
        .typ::<subscriptions::ChannelId>()
        .typ::<subscriptions::OpenedSubscription<()>>()
        .typ::<subscriptions::SubscriptionMessage<()>>()
        .typ::<(
            crate::notify::NotificationPlan,
            crate::notify::NotificationFocus,
            crate::wake::WakeReport,
        )>()
        .constant("errorCodes", CommandError::CODES)
}

#[cfg(test)]
mod tests {
    use std::{env, fs, path::Path};

    use specta_typescript::Typescript;

    use super::builder;
    use crate::subscriptions::{OpenError, OpenedSubscription, SubscriptionChannel};

    #[derive(serde::Serialize, specta::Type)]
    struct ExampleRow {
        title: Option<String>,
    }

    /// The shape of an area's open command.
    #[tauri::command]
    #[specta::specta]
    async fn open_example(
        scope_id: crate::ipc::U64Text,
        channel: SubscriptionChannel<Vec<ExampleRow>>,
    ) -> Result<OpenedSubscription<Vec<ExampleRow>>, OpenError> {
        let _ = (scope_id, channel);
        Err(OpenError::SCOPE_CLOSED)
    }

    #[test]
    fn an_open_command_is_typed_with_its_channel() {
        let dir = tempfile::tempdir().expect("temporary directory");
        let file = dir.path().join("bindings.ts");
        tauri_specta::Builder::<tauri::Wry>::new()
            .error_handling(tauri_specta::ErrorHandlingMode::Result)
            .commands(tauri_specta::collect_commands![open_example])
            .export(Typescript::default(), &file)
            .expect("generate the TypeScript bindings");
        let text = fs::read_to_string(file).expect("read the generated bindings");
        assert!(
            text.contains("openExample: (scopeId: U64Text, channel: ChannelId,"),
            "{text}"
        );
        assert!(text.contains("typedError<OpenedSubscription<ExampleRow_Serialize[]>, OpenError>"));
        assert!(text.contains("export type ChannelId = string"), "{text}");
    }

    /// Fails when src/backend/bindings.ts is not what the Rust side generates. `npm run bindings` rewrites it.
    #[test]
    fn typescript_bindings_are_in_step() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/backend/bindings.ts");
        let dir = tempfile::tempdir().expect("temporary directory");
        let fresh = dir.path().join("bindings.ts");
        builder()
            .export(Typescript::default(), &fresh)
            .expect("generate the TypeScript bindings");
        let fresh = fs::read_to_string(&fresh).expect("read the generated bindings");
        if env::var_os("UPDATE_BINDINGS").is_some() {
            fs::write(&file, &fresh).expect("write src/backend/bindings.ts");
        }
        let committed = fs::read_to_string(&file)
            .unwrap_or_default()
            .replace("\r\n", "\n");
        assert!(
            committed == fresh,
            "src/backend/bindings.ts is out of step with the Rust side: run `npm run bindings`"
        );
    }
}
