// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+Notifications.swift
// (runNotificationListener, handleNotificationResponse) and Core/Notifications/MacLocalNotificationCenter.swift
// (posting, the click)
//! A computer's notifications while the app runs: MDK's are followed, what decides about each is read, the page words
//! the ones that are due, and a click on one waits for the page. Which are shown is `desktop`; the system that shows
//! them is the port `DesktopShell`.

use std::{
    sync::atomic::Ordering,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use marmot_app::{NotificationTrigger, NotificationUpdate};

use super::{
    calls::incoming_call_notice,
    desktop::{
        ChatState, DesktopNotificationOpened, Reads, Scheduled, ShownNotification, chat_verdict,
    },
    preferences::PreferencesSnapshot,
    radio::{Receiver, in_range_notice},
    state as notify_state,
};
use crate::{
    Core,
    calls::{missed::MissedCall, notice::known_name},
    executor,
    people::nicknames,
    ports::{
        CoreEvent,
        desktop::{DesktopShell, OnClicked},
    },
    radio::InRange,
    session::desktop::{DesktopError, DesktopErrorCode, lock},
    subscriptions::{Received, SubscriptionSource},
};

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

/// MDK's notifications while the app runs. Opened again whenever the runtime is. Ends at once on a phone.
pub(crate) async fn follow(core: Core) {
    if core.desktop_shell().is_none() {
        return;
    }
    let runtime = core.runtime().clone();
    let mut states = runtime.subscribe();
    loop {
        states.borrow_and_update();
        let source = runtime
            .lease()
            .ok()
            .and_then(|lease| lease.runtime.subscribe_notifications().ok());
        if let Some(mut source) = source {
            loop {
                match SubscriptionSource::recv(&mut source).await {
                    Received::Item(update) => consider(&core, update, false).await,
                    Received::Failed(_) => {}
                    Received::Ended(_) => break,
                }
            }
        }
        if states.changed().await.is_err() {
            return;
        }
    }
}

/// A text that came over the radio (#1047): considered as MDK's messages are, marked, once.
pub async fn radio_text(core: Core, update: NotificationUpdate) {
    consider(&core, update, true).await;
}

/// Reads what decides about one notification, decides, and gives it to the page when its batch window ends.
async fn consider(core: &Core, update: NotificationUpdate, by_radio: bool) {
    if update.is_from_self {
        return;
    }
    let runtime = core.runtime();
    let (Ok(lease), Ok(store)) = (runtime.lease(), notify_state::store(runtime)) else {
        return;
    };
    let names = nicknames::snapshot_of(runtime);
    let read = executor::spawn_blocking(move || {
        let open = &lease.runtime;
        let enabled = open
            .notification_settings(&update.account_ref)
            .map(|settings| settings.local_notifications_enabled)
            .ok();
        let chat = open
            .chat_list(&update.account_ref, true)
            .ok()
            .and_then(|rows| {
                rows.into_iter()
                    .find(|row| row.group_id_hex.eq_ignore_ascii_case(&update.group_id_hex))
            })
            .map(|row| ChatState {
                archived: row.archived,
                pending_confirmation: row.pending_confirmation,
            });
        let notify_mode = notify_state::read_state(
            &store,
            open,
            &update.account_ref,
            &update.account_id_hex,
            &update.group_id_hex,
        )
        .ok()
        .map(|state| state.mode);
        let reads = Reads {
            local_notifications_enabled: enabled,
            verdict: chat_verdict(update.trigger, chat),
            notify_mode,
            names,
        };
        (update, reads, store.snapshot())
    })
    .await;
    let Ok((update, reads, preferences)) = read else {
        return;
    };
    let desktop = core.desktop();
    let app_active = desktop.app_active.load(Ordering::SeqCst);
    let scheduled = if by_radio {
        lock(&desktop.deliveries).admit_by_radio(
            &update,
            &reads,
            &preferences,
            app_active,
            now_ms(),
        )
    } else {
        lock(&desktop.deliveries).admit(&update, &reads, &preferences, app_active, now_ms())
    };
    if let Some(scheduled) = scheduled {
        schedule(core, scheduled);
    }
}

/// A missed call (design audit P3): the account's "Notify me about calls", the chat's state and mode, and the preview
/// mode are read as for a message, and the page words it.
pub async fn missed_call(
    core: Core,
    receiver: Receiver,
    missed: MissedCall,
    sender_name: Option<String>,
) {
    let runtime = core.runtime();
    let (Ok(lease), Ok(store)) = (runtime.lease(), notify_state::store(runtime)) else {
        return;
    };
    let read = executor::spawn_blocking(move || {
        let open = &lease.runtime;
        let chat = open
            .chat_list(&receiver.account_ref, true)
            .ok()
            .and_then(|rows| {
                rows.into_iter()
                    .find(|row| row.group_id_hex.eq_ignore_ascii_case(&missed.group_id_hex))
            })
            .map(|row| ChatState {
                archived: row.archived,
                pending_confirmation: row.pending_confirmation,
            });
        let notify_mode = notify_state::read_state(
            &store,
            open,
            &receiver.account_ref,
            &receiver.account_id_hex,
            &missed.group_id_hex,
        )
        .ok()
        .map(|state| state.mode);
        let verdict = chat_verdict(NotificationTrigger::NewMessage, chat);
        (receiver, missed, verdict, notify_mode, store.snapshot())
    })
    .await;
    let Ok((receiver, missed, verdict, notify_mode, preferences)) = read else {
        return;
    };
    let desktop = core.desktop();
    let app_active = desktop.app_active.load(Ordering::SeqCst);
    let scheduled = lock(&desktop.deliveries).admit_missed_call(
        &receiver,
        &missed,
        sender_name.as_deref(),
        preferences.call_notifications(&receiver.account_id_hex),
        verdict,
        notify_mode,
        &preferences,
        app_active,
    );
    if let Some(scheduled) = scheduled {
        schedule(&core, scheduled);
    }
}

/// The calls that ring for the account `receiver` changed.
pub fn ringing(core: &Core, receiver: &Receiver, calls: Vec<MissedCall>) {
    lock(&core.desktop().rings).set(receiver, calls);
    tell_rings(core);
}

/// Tells of each call that rings while the window is not in front, once: as it starts ringing, and as the window goes
/// behind while it rings (design audit P3, boards 1.7.2 and 1.8.8). A click brings the window to the front, where the
/// incoming call is.
pub fn tell_rings(core: &Core) {
    let desktop = core.desktop();
    let due = lock(&desktop.rings).due(desktop.app_active.load(Ordering::SeqCst));
    for (receiver, call) in due {
        executor::spawn(incoming_call(core.clone(), receiver, call));
    }
}

/// Unless the account turned "Notify me about calls" off: the page is given the notice, which names the caller as the
/// preview mode allows, by the name the account knows them by on this device.
async fn incoming_call(core: Core, receiver: Receiver, call: MissedCall) {
    let runtime = core.runtime();
    // Choices that cannot be read: the calls are told, and nothing is said about the caller.
    let preferences = match notify_state::store(runtime) {
        Ok(store) => executor::spawn_blocking(move || store.snapshot())
            .await
            .unwrap_or(PreferencesSnapshot(None)),
        Err(_) => PreferencesSnapshot(None),
    };
    if !preferences.call_notifications(&receiver.account_id_hex) {
        return;
    }
    let preview_mode = preferences.preview_mode();
    let name = if preview_mode.reveals_sender_identity() {
        known_name(runtime, &receiver.account_id_hex, &call.peer_account_id_hex).await
    } else {
        None
    };
    let notice = incoming_call_notice(&receiver, &call, name.as_deref(), preview_mode);
    core.events()
        .tell(CoreEvent::DesktopNotificationDue(Box::new(notice)));
}

/// A contact came within radio range while the internet is down (#1046; the radio path decided when). Told unless the
/// account's notifications are off, under the name the account knows the contact by on this device: its nickname for
/// them first. A click brings the window to the front.
pub async fn contact_in_range(core: Core, receiver: Receiver, arrival: InRange) {
    let runtime = core.runtime();
    // A switch that cannot be read is on: it is about attention, as docs/notifications.md says.
    let on = match runtime.lease() {
        Ok(lease) => {
            let account_ref = receiver.account_ref.clone();
            let read = executor::spawn_blocking(move || {
                let settings = lease.runtime.notification_settings(&account_ref);
                settings.map_or(true, |settings| settings.local_notifications_enabled)
            });
            read.await.unwrap_or(true)
        }
        Err(_) => true,
    };
    if !on {
        return;
    }
    let (account, contact) = (&receiver.account_id_hex, &arrival.contact);
    let name = known_name(runtime, account, contact).await;
    let notice = in_range_notice(account, contact, name.as_deref());
    core.events()
        .tell(CoreEvent::DesktopNotificationDue(Box::new(notice)));
}

/// Gives the page the notification when its batch window ends, unless a newer one of its chat came meanwhile.
fn schedule(core: &Core, scheduled: Scheduled) {
    let core = core.clone();
    executor::spawn(async move {
        tokio::time::sleep(Duration::from_millis(scheduled.delay_ms)).await;
        let due =
            lock(&core.desktop().deliveries).due(&scheduled.presentation, scheduled.generation);
        if due {
            core.events()
                .tell(CoreEvent::DesktopNotificationDue(Box::new(
                    scheduled.presentation.into(),
                )));
        }
    });
}

/// Shows a notification in the page's words. A click on it is kept for the page, which opens the chat once it can.
pub(crate) fn show(
    core: &Core,
    shell: &dyn DesktopShell,
    shown: &ShownNotification,
) -> Result<(), DesktopError> {
    let route = lock(&core.desktop().deliveries).route(&shown.identifier);
    let clicked: OnClicked = {
        let core = core.clone();
        Box::new(move || {
            if let Some(route) = route {
                core.desktop().put_opened(route);
                core.events().tell(CoreEvent::DesktopNotificationOpened(
                    DesktopNotificationOpened {},
                ));
            }
        })
    };
    shell
        .show_notification(shown, clicked)
        .map_err(|_| DesktopError::new(DesktopErrorCode::NotificationFailed))
}
