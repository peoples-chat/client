// SPDX-License-Identifier: AGPL-3.0-only
//! What the core tells whoever shows the app, outside any subscription.

use crate::{
    accounts::{AccountRemoved, AccountScopeChanged, AccountsChanged},
    calls::system::CallAudioChanged,
    devices::events::{DeviceUnlinked, DevicesChanged},
    groups::lifecycle::events::{GroupNoticeRaised, GroupStateUpdated},
    invites::InviteJoined,
    linking::device::CodeLinkChanged,
    media::{
        read::policy::AttachmentPermissionChanged,
        share::{MediaPickChosen, ShareReceived},
        write::outbox::OutgoingMediaChanged,
    },
    mutations::sweep::MessagesExpired,
    notify::{
        background::BackgroundConnectionChanged,
        desktop::{DesktopNotificationDue, DesktopNotificationOpened},
        local::{NotificationOpened, NotificationProblem},
        push::{PushRegistrationFailed, PushStatusChanged},
    },
    radio::notice::RadioContactInRange,
    session::app::{AppFocusChanged, LinkOpened, RuntimeStateChanged, ScenePhaseChanged},
    session::desktop::MenuCommandChosen,
    session::lock::AppLockChanged,
    updates::UpdateStatusChanged,
};

/// One thing the core tells. The app gives each its Tauri event, under the name the payload's type has in the front
/// end (`src-tauri/src/events.rs`).
#[derive(Clone)]
pub enum CoreEvent {
    AccountsChanged(AccountsChanged),
    AccountScopeChanged(AccountScopeChanged),
    AccountRemoved(AccountRemoved),
    DevicesChanged(DevicesChanged),
    DeviceUnlinked(DeviceUnlinked),
    GroupNoticeRaised(GroupNoticeRaised),
    GroupStateUpdated(GroupStateUpdated),
    InviteJoined(InviteJoined),
    MessagesExpired(MessagesExpired),
    AttachmentPermissionChanged(AttachmentPermissionChanged),
    UpdateStatusChanged(UpdateStatusChanged),
    RadioContactInRange(RadioContactInRange),
    CodeLinkChanged(CodeLinkChanged),
    OutgoingMediaChanged(OutgoingMediaChanged),
    MediaPickChosen(MediaPickChosen),
    ShareReceived(ShareReceived),
    /// Boxed: a notification with its words is several times the size of what else is told.
    DesktopNotificationDue(Box<DesktopNotificationDue>),
    DesktopNotificationOpened(DesktopNotificationOpened),
    MenuCommandChosen(MenuCommandChosen),
    PushStatusChanged(PushStatusChanged),
    PushRegistrationFailed(PushRegistrationFailed),
    BackgroundConnectionChanged(BackgroundConnectionChanged),
    NotificationOpened(NotificationOpened),
    NotificationProblem(NotificationProblem),
    CallAudioChanged(CallAudioChanged),
    RuntimeStateChanged(RuntimeStateChanged),
    AppFocusChanged(AppFocusChanged),
    ScenePhaseChanged(ScenePhaseChanged),
    AppLockChanged(AppLockChanged),
    LinkOpened(LinkOpened),
}

/// Delivers what the core tells. Called from any thread, and never waited for: it must not block.
pub trait EventSink: Send + Sync {
    fn tell(&self, event: CoreEvent);
}

impl<F: Fn(CoreEvent) + Send + Sync> EventSink for F {
    fn tell(&self, event: CoreEvent) {
        self(event);
    }
}
