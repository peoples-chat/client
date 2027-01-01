// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/Notifications/DockBadgeController.swift, and
// whitenoise-linux/app/main.odin (the window's title) and app/shell.odin (tray_tick, the tray's tooltip)
//! The unread totals while the app runs on a computer: the badge, and the tray's tooltip.

use marmot_app::AccountAttentionSnapshot;

use super::badge::{self, BadgeController};
use crate::{
    Core,
    ports::desktop::DesktopShell,
    subscriptions::{Received, SubscriptionSource},
};

/// Follows MDK's totals. Opened again whenever the runtime is. Ends at once on a phone.
pub(crate) async fn follow(core: Core) {
    if core.desktop_shell().is_none() {
        return;
    }
    let runtime = core.runtime().clone();
    let mut states = runtime.subscribe();
    let mut controller = BadgeController::default();
    loop {
        states.borrow_and_update();
        let lease = runtime.lease().ok();
        let source = match lease {
            Some(lease) => lease.runtime.subscribe_account_attention().await.ok(),
            None => None,
        };
        if let Some(mut source) = source {
            show(&core, &mut controller, source.snapshot.clone());
            loop {
                match SubscriptionSource::recv(&mut source).await {
                    Received::Item(snapshot) => show(&core, &mut controller, snapshot),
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

fn show(core: &Core, controller: &mut BadgeController, snapshot: AccountAttentionSnapshot) {
    let Some(shell) = core.desktop_shell() else {
        return;
    };
    let attention = core.accounts().attention().project(snapshot, None);
    apply(core, shell, controller, &attention);
}

/// The badge when its total changed, and the tray's tooltip when the active account's did.
fn apply(
    core: &Core,
    shell: &dyn DesktopShell,
    controller: &mut BadgeController,
    attention: &crate::accounts::AccountAttention,
) {
    if let Some(label) = controller.apply(attention.application_badge_count.map(u64::from)) {
        shell.badge(label);
    }
    let active = core
        .session()
        .active_scope()
        .map(|scope| scope.account().account_id_hex.clone());
    let unread = badge::active_unread(attention, active.as_deref());
    super::unread_changed(core, shell, unread);
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::{
        accounts::AccountAttention,
        api::app::AppInfo,
        ports::{CoreEvent, desktop::testing::Scripted},
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    #[test]
    fn the_badge_is_written_when_the_total_changes_and_the_tray_says_what_is_unread() {
        let shell = Arc::new(Scripted::default());
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        let core = Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            about,
            Arc::new(|_: CoreEvent| {}),
        )
        .desktop_shell(shell.clone())
        .build();
        let mut controller = BadgeController::default();
        let total = |count: Option<u32>| AccountAttention {
            accounts: Vec::new(),
            application_badge_count: count,
            elsewhere: 0,
        };
        let mut show = |count: Option<u32>| {
            apply(&core, shell.as_ref(), &mut controller, &total(count));
            shell.take_asked()
        };
        assert_eq!(show(Some(3)), ["badge 3"]);
        assert!(show(Some(3)).is_empty(), "written only when it changes");
        assert!(show(None).is_empty(), "not known now: left as it is");
        assert_eq!(show(Some(0)), ["badge -"]);

        // Nobody is signed in, so the tray has nothing unread to say until the active account has.
        crate::session::desktop::unread_changed(&core, shell.as_ref(), 2);
        crate::session::desktop::unread_changed(&core, shell.as_ref(), 2);
        crate::session::desktop::unread_changed(&core, shell.as_ref(), 0);
        assert_eq!(
            shell.take_asked(),
            ["tooltip peoples.chat · 2 unread", "tooltip peoples.chat"]
        );
    }
}
