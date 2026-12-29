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
    desktop::{
        ChatState, DesktopNotificationDue, DesktopNotificationOpened, Reads, Scheduled,
        ShownNotification, chat_verdict,
    },
    radio::Receiver,
    state as notify_state,
};
use crate::{
    Core,
    calls::missed::MissedCall,
    executor,
    ports::{
        CoreEvent,
        desktop::{DesktopShell, OnClicked},
    },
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
                    DesktopNotificationDue {
                        presentation: scheduled.presentation,
                    },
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
