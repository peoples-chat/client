// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (the routes that wait for the
// app, flushPendingRoutes), Core/NavigationState.swift (the visible chat) and Settings/NotificationSettingsView.swift
// (Open Settings)
//! The phone's local notifications as the page sees them: where a tap goes, and which chat is on screen. See
//! plugins/notify/README.md.

use crate::Core;
pub use crate::notify::{NotificationFocus, NotificationRoute, push::NotificationPermission};

crate::api! { $ local_notifications as local_notifications_api;
    /// The chats of the notifications the user opened since the last call, oldest first. Empty on a desktop system.
    fn take_notification_routes(core) -> Vec<NotificationRoute>;

    /// Which chat is on screen, and whether the app is: a notification of that chat is not shown, and one that waits to be
    /// is taken away.
    fn set_notification_focus(core, focus: NotificationFocus);

    /// Whether the system lets the app notify, as it says now, without asking. None on a desktop system, which asks by itself,
    /// and when the system does not answer.
    async fn notification_permission(core) -> Option<NotificationPermission>;

    /// Opens the system's notification settings of the app, where a refusal is taken back. False on a desktop system, and
    /// when the system refuses.
    async fn open_notification_settings(core) -> bool;
}

pub fn take_notification_routes(core: &Core) -> Vec<NotificationRoute> {
    core.local_notifications().take_routes()
}

pub fn set_notification_focus(core: &Core, focus: NotificationFocus) {
    core.local_notifications().set_focus(focus);
}

pub async fn notification_permission(core: &Core) -> Option<NotificationPermission> {
    let permission = core.notifier()?.permission().await?;
    Some(permission.into())
}

pub async fn open_notification_settings(core: &Core) -> bool {
    match core.notifier() {
        Some(notifier) => notifier.open_settings().await,
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{Arc, Mutex},
        time::Duration,
    };

    use cgka_traits::TransportEndpoint;
    use marmot_app::AccountSetupRequest;
    use nostr_sdk::local_relay::MockRelay;

    use super::*;
    use crate::{
        CoreBuilder,
        api::app::AppInfo,
        calls::missed::MissedCall,
        notify::{
            fixtures,
            local::{Delivery, NotificationProblemKind, Sink, deliver},
            preferences::{MdkMute, PreferencesSnapshot},
            radio::Receiver,
            wake::WakeReads,
        },
        ports::{
            CoreEvent, desktop,
            notifier::{
                ActionContext, ActionKind, Delivered, NotifierEvent, Route,
                testing::{Asked, Scripted},
            },
            push::Permission,
        },
        runtime::{
            AppRuntime, MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
        scope::ScopeAccount,
    };

    /// What the core told of the notifications.
    type Told = Arc<Mutex<Vec<String>>>;

    fn builder(runtime: AppRuntime, told: &Told) -> CoreBuilder {
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        let told = Arc::clone(told);
        Core::builder(
            runtime,
            about,
            Arc::new(move |event: CoreEvent| {
                let name = match event {
                    CoreEvent::NotificationOpened(_) => "opened".to_owned(),
                    CoreEvent::NotificationProblem(problem) => format!("{:?}", problem.kind),
                    _ => return,
                };
                told.lock().expect("told").push(name);
            }),
        )
    }

    /// A runtime that was never opened: what asks it anything fails.
    fn unopened() -> AppRuntime {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        RuntimeOwner::new(MarmotHost::new(None, config))
    }

    /// A phone's core over `runtime`, started, once its phone is listened to.
    async fn phone(runtime: AppRuntime, told: &Told, system: &Arc<Scripted>) -> Core {
        let core = builder(runtime, told).notifier(system.clone()).build();
        core.start();
        until("the phone is listened to", || {
            system.asked().contains(&Asked::Listen)
        })
        .await;
        core
    }

    async fn until(what: &str, done: impl Fn() -> bool) {
        let wait = async {
            while !done() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(30), wait)
            .await
            .unwrap_or_else(|_| panic!("{what} in time"));
    }

    fn route(message: &str) -> Route {
        Route {
            account_ref: "me".to_owned(),
            group_id_hex: "g1".to_owned(),
            notification_key: format!("key-g1-{message}"),
            message_id_hex: Some(message.to_owned()),
        }
    }

    /// Storage that lets every notification through.
    struct Shown;

    impl WakeReads for Shown {
        fn local_notifications_enabled(&self, _: &str) -> Option<bool> {
            Some(true)
        }

        fn chat_mute(&self, _: &str, _: &str) -> Option<MdkMute> {
            Some(MdkMute::default())
        }

        fn chats(&self, _: &str) -> Option<Vec<(String, bool)>> {
            Some(Vec::new())
        }
    }

    /// A notification of the chat "g1" of the account "me" waits for its batch. Its id.
    fn one_waits(core: &Core, message: &str) -> String {
        let update = fixtures::update("g1", message, 1);
        let preferences = PreferencesSnapshot(Some(Default::default()));
        let shown =
            core.local_notifications()
                .presenter()
                .present(&update, &preferences, &Shown, 0);
        shown.expect("shown").id
    }

    #[tokio::test]
    async fn a_core_that_is_given_no_phone_tells_none_anything_and_answers_as_a_computer() {
        let told = Told::default();
        let core = builder(unopened(), &told).build();
        core.start();
        assert!(core.notifier().is_none());
        assert_eq!(notification_permission(&core).await, None);
        assert!(!open_notification_settings(&core).await);
        assert!(take_notification_routes(&core).is_empty());
        // What the page says is kept all the same.
        one_waits(&core, "m1");
        set_notification_focus(
            &core,
            NotificationFocus {
                app_active: true,
                account_ref: Some("me".to_owned()),
                group_id_hex: Some("g1".to_owned()),
            },
        );
        assert!(core.local_notifications().presenter().app_active());
        assert_eq!(core.local_notifications().sink(), Sink::Nowhere);
        let update = fixtures::update("g1", "m2", 1);
        let delivered = deliver(core.runtime(), core.local_notifications(), update, false).await;
        assert_eq!(delivered, Delivery::Nowhere);
        assert!(told.lock().expect("told").is_empty());
    }

    /// As White Noise: the category with the actions is there before the first notification, and a tap that opened
    /// the app is heard before MDK's notifications are followed.
    #[tokio::test]
    async fn on_a_phone_the_actions_are_registered_before_it_is_listened_to_and_a_tap_waits_for_the_page()
     {
        let (told, system) = (Told::default(), Arc::new(Scripted::default()));
        let core = phone(unopened(), &told, &system).await;
        assert_eq!(system.asked(), [Asked::RegisterActions, Asked::Listen]);
        assert_eq!(core.local_notifications().sink(), Sink::Page);
        // A second start asks nothing again.
        core.start();

        assert!(system.tell(NotifierEvent::Tapped { route: route("m1") }));
        assert_eq!(*told.lock().expect("told"), ["opened"]);
        let routes = take_notification_routes(&core);
        assert_eq!(routes.len(), 1);
        assert_eq!(routes[0].group_id_hex, "g1");
        assert_eq!(routes[0].message_id_hex.as_deref(), Some("m1"));
        assert!(take_notification_routes(&core).is_empty(), "once");
        assert_eq!(system.asked(), [Asked::RegisterActions, Asked::Listen]);
    }

    #[tokio::test]
    async fn the_phone_says_whether_the_app_may_notify_and_opens_its_settings() {
        let system = Arc::new(Scripted {
            permission: Some(Permission::Denied),
            opens_settings: true,
            ..Scripted::default()
        });
        let core = builder(unopened(), &Told::default())
            .notifier(system.clone())
            .build();
        assert_eq!(
            notification_permission(&core).await,
            Some(NotificationPermission::Denied)
        );
        assert!(open_notification_settings(&core).await);
        assert_eq!(system.asked(), [Asked::OpenSettings]);

        // A system that does not answer, and one that refuses.
        let silent = Arc::new(Scripted::default());
        let core = builder(unopened(), &Told::default())
            .notifier(silent)
            .build();
        assert_eq!(notification_permission(&core).await, None);
        assert!(!open_notification_settings(&core).await);
    }

    #[tokio::test]
    async fn the_chat_that_comes_on_screen_and_a_read_take_its_notifications_off_the_phone() {
        let (told, system) = (Told::default(), Arc::new(Scripted::default()));
        let core = phone(unopened(), &told, &system).await;
        let waiting = one_waits(&core, "m1");
        set_notification_focus(
            &core,
            NotificationFocus {
                app_active: true,
                account_ref: Some("me".to_owned()),
                group_id_hex: Some("g1".to_owned()),
            },
        );
        let gone = Asked::RemovePending(vec![waiting]);
        until("what waited is taken away", || {
            system.asked().contains(&gone)
        })
        .await;

        // A read of the chat's last message: what the system lists of the chat goes, and nothing else.
        let listed = |id: &str, group: &str, is_action_failure: bool| Delivered {
            id: id.to_owned(),
            route: Some(Route {
                group_id_hex: group.to_owned(),
                ..route("m1")
            }),
            is_message: true,
            is_action_failure,
        };
        *system.delivered.lock().expect("delivered") = vec![
            listed("of the chat", "g1", false),
            listed("of another chat", "g2", false),
            listed("a failed action's notice", "g1", true),
        ];
        core.local_notifications().after_read(
            "me".to_owned(),
            "g1".to_owned(),
            "m1".to_owned(),
            Some(false),
        );
        let removed = Asked::RemoveDelivered(vec!["of the chat".to_owned()]);
        until("what was read is taken off the list", || {
            system.asked().contains(&removed)
        })
        .await;
        assert!(told.lock().expect("told").is_empty());
    }

    /// Alice and a group of hers, over a running runtime and a relay in this process.
    struct Home {
        _turn: tokio::sync::MutexGuard<'static, ()>,
        app_data: tempfile::TempDir,
        _relay: MockRelay,
        runtime: AppRuntime,
        alice: String,
        label: String,
        group: String,
    }

    impl Home {
        async fn new() -> Self {
            let turn = crate::accounts::testing::TURN.lock().await;
            let relay = MockRelay::run().await.expect("relay");
            let url = relay.url().await.to_string();
            let app_data = tempfile::tempdir().expect("temporary directory");
            let runtime: AppRuntime = RuntimeOwner::new(MarmotHost::new(
                Some(app_data.path().to_owned()),
                testing::config(vec![url.clone()], MemorySecretStore::default()),
            ));
            runtime.start().await.expect("start");
            let open = runtime.lease().expect("lease").runtime.clone();
            let relays = vec![TransportEndpoint(url)];
            let account = open
                .create_identity(AccountSetupRequest {
                    default_relays: relays.clone(),
                    bootstrap_relays: relays.clone(),
                    inbox_relays: relays,
                    publish_missing_relay_lists: true,
                    publish_initial_key_package: true,
                    ..Default::default()
                })
                .await
                .expect("account")
                .account;
            let group = open
                .create_group(&account.account_id_hex, "Climbers", &[], None)
                .await
                .expect("group");
            Self {
                _turn: turn,
                app_data,
                _relay: relay,
                runtime,
                alice: account.account_id_hex,
                label: account.label,
                group: hex::encode(group.operation.expect("a group").as_slice()),
            }
        }

        /// One of MDK's notifications of a message to Alice in her group.
        fn message(&self, message: &str) -> marmot_app::NotificationUpdate {
            let mut update = fixtures::update(&self.group, message, 1);
            update.account_ref = self.label.clone();
            update.account_id_hex = self.alice.clone();
            update.receiver.account_id_hex = self.alice.clone();
            update
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn one_of_mdk_s_notifications_is_shown_on_the_page_s_phone_and_a_refusal_is_told() {
        let home = Home::new().await;
        let (told, system) = (Told::default(), Arc::new(Scripted::default()));
        let core = phone(home.runtime.clone(), &told, &system).await;
        let notifications = core.local_notifications();

        let mut own = home.message("m0");
        own.is_from_self = true;
        let delivered = deliver(core.runtime(), notifications, own, false).await;
        assert_eq!(delivered, Delivery::HeldBack, "not one's own messages");

        let delivered = deliver(core.runtime(), notifications, home.message("m1"), false).await;
        assert_eq!(delivered, Delivery::Shown(Sink::Page));
        let shown = system.shown();
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0].route.account_ref, home.label);
        assert_eq!(shown[0].route.group_id_hex, home.group);
        assert_eq!(shown[0].route.message_id_hex.as_deref(), Some("m1"));
        assert!(shown[0].is_message);
        assert!(told.lock().expect("told").is_empty());

        // Another phone, which takes nothing.
        let (told, refusing) = (
            Told::default(),
            Arc::new(Scripted {
                refuses: true,
                ..Scripted::default()
            }),
        );
        let core = phone(home.runtime.clone(), &told, &refusing).await;
        let notifications = core.local_notifications();
        let delivered = deliver(core.runtime(), notifications, home.message("m2"), false).await;
        assert_eq!(delivered, Delivery::Failed(Sink::Page));
        assert_eq!(
            *told.lock().expect("told"),
            [format!("{:?}", NotificationProblemKind::Failed)]
        );
        home.runtime.shut_down().await;
    }

    /// What the areas hand to the core's notices is shown as MDK's messages are: on a phone by its phone, on a computer
    /// through the page, which words it. Nobody who runs the core chooses between the two.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_text_over_the_radio_and_a_missed_call_are_shown_where_the_core_s_notifications_are()
    {
        let home = Home::new().await;
        let account = || ScopeAccount {
            account_ref: home.label.clone(),
            account_id_hex: home.alice.clone(),
        };
        let missed = || MissedCall {
            call_id: "c1".to_owned(),
            group_id_hex: home.group.clone(),
            peer_account_id_hex: fixtures::ALICE.to_owned(),
            video: false,
            invited_at_ms: 1,
        };
        let receiver = || Receiver {
            account_ref: home.label.clone(),
            account_id_hex: home.alice.clone(),
        };

        let (told, system) = (Told::default(), Arc::new(Scripted::default()));
        let core = phone(home.runtime.clone(), &told, &system).await;
        let session = core.session();
        let scope = session.activate(session.request(), account()).await;
        let notices = Arc::clone(&scope.expect("activate").around().notices);
        notices.radio_text(home.message("m1"));
        until("the text is shown", || system.shown().len() == 1).await;
        assert_eq!(
            system.shown()[0].route.message_id_hex.as_deref(),
            Some("m1")
        );
        notices.missed_call(receiver(), missed());
        until("the missed call is shown", || system.shown().len() == 2).await;
        assert_eq!(system.shown()[1].route.group_id_hex, home.group);
        assert!(!system.shown()[1].is_message);
        session.deactivate().await;

        // A computer's core is given the same two, and its page is.
        let due: Arc<Mutex<Vec<String>>> = Arc::default();
        let heard = Arc::clone(&due);
        let titles: Arc<Mutex<Vec<String>>> = Arc::default();
        let named = Arc::clone(&titles);
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        let sink = Arc::new(move |event: CoreEvent| {
            if let CoreEvent::DesktopNotificationDue(due) = event {
                named.lock().expect("titles").push(due.title.english());
                heard.lock().expect("due").push(due.identifier);
            }
        });
        let computer = Core::builder(home.runtime.clone(), about, sink)
            .desktop_shell(Arc::new(desktop::testing::Scripted::default()))
            .build();
        let session = computer.session();
        let scope = session.activate(session.request(), account()).await;
        let notices = Arc::clone(&scope.expect("activate").around().notices);
        notices.radio_text(home.message("m2"));
        until("the page is given the text", || {
            due.lock().expect("due").len() == 1
        })
        .await;
        notices.missed_call(receiver(), missed());
        until("the page is given the missed call", || {
            due.lock().expect("due").len() == 2
        })
        .await;
        // A contact within radio range is the computer's to tell, by the name the account gave them; a phone, which
        // pairs no radio, has no notice of it.
        let contact = crate::notify::fixtures::ALICE;
        let names = crate::people::nicknames::Nicknames::in_folder(home.app_data.path());
        let me = receiver().account_id_hex;
        names.set(&me, contact, "Ali").expect("kept");
        let arrival = crate::radio::InRange {
            contact: contact.to_uppercase(),
            chat_id: None,
        };
        notices.contact_in_range(receiver(), arrival);
        until("the page is given the contact in range", || {
            due.lock().expect("due").len() == 3
        })
        .await;
        let told = due.lock().expect("due").clone();
        assert!(told[0].ends_with(&home.group), "{told:?}");
        let call = crate::notify::calls::missed_call_identifier(
            &receiver().account_ref,
            &missed().call_id,
        );
        assert_eq!(told[1], call);
        assert_eq!(told[2], format!("radio-in-range:{me}:{contact}"));
        assert_eq!(
            *titles.lock().expect("titles").last().expect("a title"),
            "Ali is within radio range"
        );
        assert!(system.shown().len() == 2, "nothing more on the phone");

        // Not while the account's notifications are off: the next that is told is the one after they are on again.
        let open = home.runtime.lease().expect("lease").runtime.clone();
        let label = home.label.clone();
        let switch = move |on: bool| {
            open.set_local_notifications_enabled(&label, on)
                .expect("the switch");
        };
        let arrives = |contact: &str| crate::radio::InRange {
            contact: contact.to_owned(),
            chat_id: None,
        };
        switch(false);
        notices.contact_in_range(receiver(), arrives(contact));
        tokio::time::sleep(Duration::from_millis(300)).await;
        switch(true);
        notices.contact_in_range(receiver(), arrives(fixtures::ME));
        until("the page is given the next contact in range", || {
            due.lock().expect("due").len() == 4
        })
        .await;
        let told = due.lock().expect("due").clone();
        assert_eq!(told[3], format!("radio-in-range:{me}:{}", fixtures::ME));
        assert_eq!(
            *titles.lock().expect("titles").last().expect("a title"),
            "A contact is within radio range"
        );
        home.runtime.shut_down().await;
    }

    /// The system holds time for an action until it is told that the action is done, whatever became of it.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_action_that_fails_is_told_on_the_page_in_front_and_the_phone_gets_its_time_back() {
        let (told, system) = (Told::default(), Arc::new(Scripted::default()));
        let core = phone(unopened(), &told, &system).await;
        set_notification_focus(
            &core,
            NotificationFocus {
                app_active: true,
                account_ref: None,
                group_id_hex: None,
            },
        );
        let chosen = |id: &str, kind, text: Option<&str>| NotifierEvent::Action {
            id: id.to_owned(),
            kind,
            route: route("m1"),
            text: text.map(str::to_owned),
            context: ActionContext::Foreground,
            background_time_remaining: None,
        };
        assert!(system.tell(chosen("a1", ActionKind::MarkRead, None)));
        let done = Asked::ActionDone("a1".to_owned(), false);
        until("the action is done", || system.asked().contains(&done)).await;
        assert_eq!(
            *told.lock().expect("told"),
            [format!("{:?}", NotificationProblemKind::MarkReadFailed)]
        );

        // Away from the screen the user is told by a notification instead.
        set_notification_focus(&core, NotificationFocus::default());
        assert!(system.tell(chosen("a2", ActionKind::Reply, Some("yes, at six"))));
        let done = Asked::ActionDone("a2".to_owned(), false);
        until("the action is done", || system.asked().contains(&done)).await;
        let shown = system.shown();
        assert_eq!(shown.len(), 1);
        assert!(shown[0].is_action_failure);
        assert_eq!(told.lock().expect("told").len(), 1, "no toast as well");
    }
}
