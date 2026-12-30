// SPDX-License-Identifier: AGPL-3.0-only
// Tests translated from White Noise: whitenoise-ios/whitenoise-iosTests (ChatMuteStore, NotificationPreviewStore and
// MutedChatMentionsStore tests), over a real runtime and a relay in this process.
//! The notification-choice commands.

use std::sync::Arc;

use crate::Core;
use cgka_traits::TransportEndpoint;
use marmot_app::AccountSetupRequest;

use super::*;
use crate::{
    api::chats::command_tests::{TURN, core, relay},
    chats::list::EpochMs,
    notify::{
        self,
        state::{PreferencesErrorCode, PreferencesFailure},
    },
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    scope::{AccountScope, ScopeAccount},
    subscriptions::OpenError,
};

struct Kit {
    app_data: tempfile::TempDir,
    _relay: relay::TestRelay,
    _turn: tokio::sync::MutexGuard<'static, ()>,
    owner: AppRuntime,
    core: Core,
    scope: Arc<AccountScope>,
    group: String,
}

impl Kit {
    async fn new() -> Self {
        let turn = TURN.lock().await;
        let relay = relay::TestRelay::start().await;
        let url = relay.url().to_owned();
        let app_data = tempfile::tempdir().expect("temporary directory");
        let host = MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(vec![url.clone()], MemorySecretStore::default()),
        );
        let owner = RuntimeOwner::new(host);
        owner.start().await.expect("start");
        let runtime = owner.lease().expect("lease").runtime.clone();
        let relays = vec![TransportEndpoint(url)];
        let request = AccountSetupRequest {
            default_relays: relays.clone(),
            bootstrap_relays: relays.clone(),
            inbox_relays: relays,
            publish_missing_relay_lists: true,
            publish_initial_key_package: true,
            ..Default::default()
        };
        let account = runtime
            .create_identity(request)
            .await
            .expect("account")
            .account;
        let group = runtime
            .create_group(&account.account_id_hex, "Climbers", &[], None)
            .await
            .expect("group");
        let core = core(&owner);
        let session = core.session();
        let scope = session
            .activate(
                session.request(),
                ScopeAccount {
                    account_ref: account.label,
                    account_id_hex: account.account_id_hex,
                },
            )
            .await
            .expect("activate");
        Self {
            app_data,
            _relay: relay,
            _turn: turn,
            owner,
            core,
            scope,
            group: hex::encode(group.operation.expect("a group").as_slice()),
        }
    }

    fn core(&self) -> &Core {
        &self.core
    }

    fn scope(&self) -> U64Text {
        self.scope.id().wire()
    }

    async fn mode(&self) -> ChatNotifyState {
        chat_notify_mode(self.core(), self.scope(), self.group.clone())
            .await
            .expect("read")
    }

    async fn set(&self, mode: ChatNotifyMode) -> ChatNotifyState {
        set_chat_notify_mode(self.core(), self.scope(), self.group.clone(), mode)
            .await
            .expect("write")
    }

    fn native(&self) -> marmot_app::MarmotAppRuntime {
        self.owner.lease().expect("lease").runtime.clone()
    }

    /// A message from Alice in the kit's chat, as MDK hands it to the running app.
    fn message(&self, message: &str, mention: bool) -> marmot_app::NotificationUpdate {
        let mut update = crate::notify::fixtures::update(&self.group, message, now_ms());
        update.account_ref = self.scope.account().account_ref.clone();
        update.account_id_hex = self.scope.account().account_id_hex.clone();
        update.is_mention = mention;
        update
    }

    /// What the running app's notifications show for `update`: the same reads as `notify::local::deliver`, the
    /// preferences file the commands write and MDK's storage.
    fn present(&self, update: &marmot_app::NotificationUpdate) -> Option<(String, String)> {
        let lease = self.owner.lease().expect("lease");
        let open = crate::runtime::OpenRuntime::clone(&lease);
        let preferences = notify::state::store(&self.owner).expect("store").snapshot();
        let notifications = self.core.local_notifications();
        let names = crate::people::nicknames::snapshot_of(&self.owner);
        tokio::task::block_in_place(|| {
            let reads = crate::notify::wake::StorageReads::new(&open).named(names);
            notifications
                .presenter()
                .present(update, &preferences, &reads, now_ms())
                .map(|shown| (shown.title, shown.body))
        })
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn state(
    mode: ChatNotifyMode,
    after_mute: ChatNotifyMode,
    muted_until_ms: Option<i64>,
) -> ChatNotifyState {
    ChatNotifyState {
        mode,
        muted_until_ms: muted_until_ms.map(EpochMs),
        after_mute,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_notifies_everything_until_set_to_mentions_only_or_muted_and_back() {
    use ChatNotifyMode::{All, MentionsOnly, Nothing};
    let kit = Kit::new().await;
    assert_eq!(kit.mode().await, state(All, All, None));

    assert_eq!(
        kit.set(MentionsOnly).await,
        state(MentionsOnly, MentionsOnly, None)
    );
    assert_eq!(kit.mode().await, state(MentionsOnly, MentionsOnly, None));

    // Muting is MDK's: the chat list and a wake see it.
    assert_eq!(kit.set(Nothing).await, state(Nothing, All, None));
    let account = kit.scope.account().account_ref.clone();
    let mdk = kit
        .native()
        .chat_notification_settings(&account, &kit.group)
        .expect("MDK's mute");
    assert!(mdk.muted && mdk.muted_until_ms.is_none());

    assert_eq!(kit.set(All).await, state(All, All, None));
    let mdk = kit
        .native()
        .chat_notification_settings(&account, &kit.group)
        .expect("MDK's mute");
    assert!(!mdk.muted);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_mute_for_a_while_keeps_mentions_only_for_after_it() {
    use ChatNotifyMode::{MentionsOnly, Nothing};
    let kit = Kit::new().await;
    kit.set(MentionsOnly).await;
    let until = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
        + 3_600_000;
    let account = kit.scope.account().account_ref.clone();
    kit.native()
        .set_chat_muted(&account, &kit.group, Some(until))
        .expect("mute for an hour");
    assert_eq!(kit.mode().await, state(Nothing, MentionsOnly, Some(until)));

    // One that ran out is over.
    kit.native()
        .set_chat_muted(&account, &kit.group, Some(1))
        .expect("mute in the past");
    assert_eq!(kit.mode().await, state(MentionsOnly, MentionsOnly, None));
}

#[tokio::test(flavor = "multi_thread")]
async fn device_choices_are_kept_beside_mdk_s_folder_where_a_wake_reads_them() {
    let kit = Kit::new().await;
    let defaults = notification_preferences(kit.core()).await.expect("read");
    assert_eq!(
        defaults,
        NotificationPreferences {
            preview_mode: NotificationPreviewMode::Generic,
            mentions_break_through_mute: true
        }
    );
    let changed = set_notification_preview_mode(kit.core(), NotificationPreviewMode::SenderOnly)
        .await
        .expect("write");
    assert_eq!(changed.preview_mode, NotificationPreviewMode::SenderOnly);
    let changed = set_mentions_break_through_mute(kit.core(), false)
        .await
        .expect("write");
    assert!(!changed.mentions_break_through_mute);
    let wake_reads = crate::notify::PreferencesStore::in_folder(kit.app_data.path()).snapshot();
    assert_eq!(
        wake_reads.preview_mode(),
        NotificationPreviewMode::SenderOnly
    );
    assert!(!wake_reads.mentions_break_through_mute());
}

/// A nickname is the core's (people/nicknames.rs), so a notification made without the page names a sender as the
/// account named them: the running app's, a wake's (the same reads), and the name of who calls.
#[tokio::test(flavor = "multi_thread")]
async fn a_sender_is_named_as_the_account_named_them_without_the_page() {
    use crate::{
        api::people::{nicknames, set_nickname},
        calls::notice::known_name,
        notify::fixtures::ALICE,
        people::nicknames::NicknameBook,
    };
    let kit = Kit::new().await;
    let me = kit.scope.account().account_id_hex.clone();
    set_notification_preview_mode(kit.core(), NotificationPreviewMode::SenderAndMessage)
        .await
        .expect("write");
    assert_eq!(
        kit.present(&kit.message("m1", false)),
        Some(("Climbers".into(), "Alice: see you at the wall".into()))
    );
    assert_eq!(nicknames(kit.core()).await, NicknameBook::new());

    let named = set_nickname(
        kit.core(),
        me.to_uppercase(),
        ALICE.into(),
        "  Ali\nfrom work ".into(),
    );
    let book = named.await.expect("kept");
    let mine = NicknameBook::from([(
        me.clone(),
        [(ALICE.to_owned(), "Ali from work".to_owned())].into(),
    )]);
    assert_eq!(book, mine, "made safe, under ids in lowercase");
    assert_eq!(nicknames(kit.core()).await, mine);
    // What waits of the chat is taken away, so the next message is worded alone and not counted with it.
    let alone = || drop(kit.core.local_notifications().presenter().preview_changed());
    alone();
    assert_eq!(
        kit.present(&kit.message("m2", false)),
        Some((
            "Climbers".into(),
            "Ali from work: see you at the wall".into()
        ))
    );
    assert_eq!(
        known_name(&kit.owner, &me, ALICE).await.as_deref(),
        Some("Ali from work")
    );
    // A wake reads the same file, from the folder alone.
    let wake = crate::people::nicknames::Nicknames::in_folder(kit.app_data.path()).snapshot();
    assert_eq!(wake.of(&me, ALICE).as_deref(), Some("Ali from work"));

    // One of this device's own accounts has no nickname, as the page was last told which they are.
    crate::api::accounts::list_accounts(kit.core())
        .await
        .expect("list");
    let own = set_nickname(kit.core(), me.clone(), me.clone(), "Me".into());
    assert_eq!(own.await.expect("answered"), mine);

    // Nothing left of a name takes the nickname away: the sender's own name is back.
    let removed = set_nickname(kit.core(), me.clone(), ALICE.into(), " ".into());
    assert_eq!(removed.await.expect("removed"), NicknameBook::new());
    alone();
    assert_eq!(
        kit.present(&kit.message("m3", false)),
        Some(("Climbers".into(), "Alice: see you at the wall".into()))
    );
    assert_ne!(
        known_name(&kit.owner, &me, ALICE).await.as_deref(),
        Some("Ali from work")
    );
}

/// The settings page's two device choices change what the running app's notifications show (Fable review F1).
#[tokio::test(flavor = "multi_thread")]
async fn the_preview_mode_and_the_mentions_switch_reach_the_notifications() {
    let kit = Kit::new().await;
    // A device that never chose reveals nothing.
    assert_eq!(
        kit.present(&kit.message("m1", false)),
        Some(("peoples.chat".into(), "New encrypted message".into()))
    );

    // The new mode is what the next notification says. The one that waited, worded in the old mode, is taken away, so
    // the next starts again rather than counting "2 new messages".
    set_notification_preview_mode(kit.core(), NotificationPreviewMode::SenderAndMessage)
        .await
        .expect("write");
    assert_eq!(
        kit.present(&kit.message("m2", false)),
        Some(("Climbers".into(), "Alice: see you at the wall".into()))
    );
    set_notification_preview_mode(kit.core(), NotificationPreviewMode::SenderOnly)
        .await
        .expect("write");
    assert_eq!(
        kit.present(&kit.message("m3", false)),
        Some(("Climbers".into(), "Alice sent a message".into()))
    );

    // A muted chat: a mention gets through while the switch is on, and not once it is off.
    kit.set(ChatNotifyMode::Nothing).await;
    assert_eq!(kit.present(&kit.message("m4", false)), None);
    assert!(kit.present(&kit.message("m5", true)).is_some());
    set_mentions_break_through_mute(kit.core(), false)
        .await
        .expect("write");
    assert_eq!(kit.present(&kit.message("m6", true)), None);
    set_mentions_break_through_mute(kit.core(), true)
        .await
        .expect("write");
    assert!(kit.present(&kit.message("m7", true)).is_some());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bad_group_id_or_closed_scope_is_refused_and_no_folder_is_unavailable() {
    let kit = Kit::new().await;
    let bad = chat_notify_mode(kit.core(), kit.scope(), "not hex".to_owned()).await;
    assert!(
        matches!(bad, Err(NotifyError::Open(OpenError::Command(_)))),
        "{bad:?}"
    );

    let unknown_scope = chat_notify_mode(kit.core(), U64Text(999_999), kit.group.clone()).await;
    assert_eq!(
        unknown_scope,
        Err(NotifyError::Open(OpenError::SCOPE_CLOSED))
    );

    let no_folder: AppRuntime = RuntimeOwner::new(MarmotHost::new(
        None,
        testing::config(Vec::new(), MemorySecretStore::default()),
    ));
    let unavailable = notification_preferences(&core(&no_folder)).await;
    assert_eq!(
        unavailable,
        Err(NotifyError::Preferences(PreferencesFailure {
            code: PreferencesErrorCode::PreferencesUnavailable
        }))
    );
    assert_eq!(
        serde_json::to_value(unavailable.unwrap_err()).unwrap(),
        serde_json::json!({ "code": "preferencesUnavailable" })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_me_about_calls_is_on_until_turned_off_and_holds_back_a_missed_call() {
    let kit = Kit::new().await;
    let read = || call_notifications(kit.core(), kit.scope());
    assert!(read().await.expect("read"), "on by default");
    let missed = crate::calls::missed::MissedCall {
        call_id: "c1".into(),
        group_id_hex: kit.group.clone(),
        peer_account_id_hex: crate::notify::fixtures::ALICE.into(),
        video: true,
        invited_at_ms: now_ms(),
    };
    let receiver = crate::notify::radio::Receiver {
        account_ref: kit.scope.account().account_ref.clone(),
        account_id_hex: kit.scope.account().account_id_hex.clone(),
    };
    // What the running app's notifications show for it: the same reads as `notify::local::missed_call`.
    let present = || {
        let lease = kit.owner.lease().expect("lease");
        let open = crate::runtime::OpenRuntime::clone(&lease);
        let preferences = notify::state::store(&kit.owner).expect("store").snapshot();
        let notifications = kit.core.local_notifications();
        tokio::task::block_in_place(|| {
            let reads = crate::notify::wake::StorageReads::new(&open);
            notifications
                .presenter()
                .present_missed_call(
                    &receiver,
                    &missed,
                    Some("Alice"),
                    &preferences,
                    &reads,
                    now_ms(),
                )
                .map(|shown| shown.body)
        })
    };
    // A device that never chose shows generic previews.
    assert_eq!(present().as_deref(), Some("Missed call"));

    let off = set_call_notifications(kit.core(), kit.scope(), false);
    assert!(!off.await.expect("write"));
    assert!(!read().await.expect("read"));
    assert_eq!(present(), None, "no missed-call notification");

    let on = set_call_notifications(kit.core(), kit.scope(), true);
    assert!(on.await.expect("write"));
    assert!(present().is_some());
}
