// SPDX-License-Identifier: AGPL-3.0-only
//! The commands over real runtimes and a relay in this process: two devices of one account are linked and unlinked.

use std::{
    future::Future,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use cgka_traits::TransportEndpoint;
use marmot_app::{AccountSetupRequest, MediaUploadAttachmentRequest, MediaUploadRequest};
use nostr::prelude::{Keys, ToBech32};
use serde_json::{Value, json};
use tauri::{
    App, Manager,
    test::{MockRuntime, mock_builder, mock_context, noop_assets},
};
use zeroize::Zeroizing;

use super::*;
use crate::{
    accounts::{Accounts, Notice},
    commands::{
        chats::command_tests::{TURN, relay::TestRelay},
        conversation::command_tests::attachments::MediaServer,
        groups::command_tests::{Kit, code, settled, wire},
        media_read::{
            attachment_history_page, attachment_local_assets, attachment_transfer_snapshot,
            request_explicit_attachment,
        },
    },
    devices::events::{Told, told},
    groups::lifecycle::events::follow_events,
    media::read::AttachmentLocalTarget,
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    scope::ScopeAccount,
    subscriptions::SubscriptionRegistry,
};

async fn eventually<T, F: Future<Output = Option<T>>>(what: &str, read: impl Fn() -> F) -> T {
    let wait = async {
        loop {
            if let Some(found) = read().await {
                return found;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let waited = tokio::time::timeout(Duration::from_secs(90), wait).await;
    waited.unwrap_or_else(|_| panic!("{what} in time"))
}

fn slot(byte: &str) -> String {
    byte.repeat(32)
}

/// One installation, signed in to an account that others may be signed in to as well.
struct Device {
    _app_data: tempfile::TempDir,
    owner: AppRuntime,
    app: App<MockRuntime>,
    scope: U64Text,
    account: ScopeAccount,
    told: Arc<Mutex<Vec<Told>>>,
    noticed: Arc<Mutex<Vec<Notice>>>,
    accounts: Accounts,
}

impl Device {
    async fn sign_in(relay: &TestRelay, nsec: &str) -> Self {
        Self::sign_in_with_media(relay, nsec, Vec::new()).await
    }

    /// The same where new chats keep their attachments on these servers.
    async fn sign_in_with_media(relay: &TestRelay, nsec: &str, media: Vec<String>) -> Self {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let mut config =
            testing::config(vec![relay.url().to_owned()], MemorySecretStore::default());
        config.deployment.new_group_media_endpoints = media;
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        owner.start().await.expect("start");
        let told_here: Arc<Mutex<Vec<Told>>> = Arc::default();
        let telling = told_here.clone();
        tokio::spawn(follow_events(owner.clone(), move |event| {
            telling.lock().expect("told").extend(told(event));
        }));
        let relays = vec![TransportEndpoint(relay.url().to_owned())];
        let runtime = owner.lease().expect("lease").runtime.clone();
        let setup = AccountSetupRequest {
            import_nsec: Some(Zeroizing::new(nsec.to_owned())),
            default_relays: relays.clone(),
            bootstrap_relays: relays.clone(),
            inbox_relays: relays,
            publish_missing_relay_lists: true,
            publish_initial_key_package: true,
            ..Default::default()
        };
        let account = runtime
            .create_or_import_account(setup)
            .await
            .expect("sign in")
            .account;
        let account = ScopeAccount {
            account_ref: account.label,
            account_id_hex: account.account_id_hex,
        };
        let session = SessionState::new(SubscriptionRegistry::new(owner.subscribe()));
        let scope = session.activate(session.request(), account.clone()).await;
        let scope = scope.expect("activate").id().wire();
        let app = mock_builder()
            .manage(owner.clone())
            .manage(session)
            .manage(LinkRequests::default())
            .build(mock_context(noop_assets()))
            .expect("build");
        let noticed: Arc<Mutex<Vec<Notice>>> = Arc::default();
        let noticing = noticed.clone();
        let accounts = Accounts::new(Arc::new(move |notice| {
            noticing.lock().expect("notices").push(notice);
        }));
        Self {
            _app_data: app_data,
            owner,
            app,
            scope,
            account,
            told: told_here,
            noticed,
            accounts,
        }
    }

    fn runtime(&self) -> State<'_, AppRuntime> {
        self.app.state()
    }

    fn session(&self) -> State<'_, SessionState> {
        self.app.state()
    }

    async fn snapshot(&self) -> Value {
        let read = || device_link_snapshot(self.scope, self.runtime(), self.session());
        wire(settled(read).await.expect("read the snapshot"))
    }

    /// The other device's request, once it is in a state.
    async fn prompt(&self, state: &str) -> Value {
        eventually(state, || async {
            let snapshot = self.snapshot().await;
            let mut prompts = snapshot["prompts"].as_array().expect("prompts").iter();
            prompts.find(|p| p["state"]["type"] == state).cloned()
        })
        .await
    }

    /// This device's own link, once it is in a state.
    async fn link(&self, state: &str) -> Value {
        eventually(state, || async {
            let link = self.snapshot().await["newDevice"].clone();
            (link["type"] == state).then_some(link)
        })
        .await
    }

    async fn devices(&self) -> Value {
        let read = || linked_devices(self.scope, self.runtime(), self.session());
        wire(settled(read).await.expect("read the devices"))
    }

    async fn requests(&self) -> Value {
        let read = device_link_requests(self.runtime(), self.app.state());
        wire(read.await.expect("read the requests"))
    }

    fn was_told(&self, wanted: &Value) -> bool {
        let told = self.told.lock().expect("told");
        told.iter().any(|told| match told {
            Told::Changed(changed) => wire(changed) == *wanted,
            Told::Unlinked(unlinked) => wire(unlinked) == *wanted,
        })
    }

    async fn shut_down(&self) {
        self.owner.shut_down().await;
    }
}

/// Why MDK refused.
fn refusal<T>(result: Result<T, OpenError>) -> String {
    let error = wire(result.err().expect("refused"));
    assert_eq!(error["code"], "Runtime", "{error}");
    let details = error["details"].as_str().expect("details");
    let reason = details.rsplit_once("device group refused: ");
    reason.expect("a refusal").1.to_owned()
}

fn choices(label: &str) -> DeviceLinkChoices {
    let choices = json!({ "label": label, "addToAllChats": true, "bringHistory": false });
    serde_json::from_value(choices).expect("choices")
}

fn settings(settings: Value) -> LinkedDeviceSettings {
    serde_json::from_value(settings).expect("settings")
}

#[tokio::test(flavor = "multi_thread")]
async fn two_devices_compare_a_code_are_linked_and_one_removes_the_other() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let keys = Keys::generate();
    let nsec = keys.secret_key().to_bech32().expect("nsec");
    let first = Device::sign_in(&relay, &nsec).await;
    let second = Device::sign_in(&relay, &nsec).await;
    assert_eq!(first.account.account_id_hex, second.account.account_id_hex);
    let account = first.account.account_id_hex.clone();
    let (scope, runtime, session) = (first.scope, || first.runtime(), || first.session());

    // Each finds the other's sign-in: the second one was there after, the first one before.
    let listed = eventually("the new sign-in", || async {
        let check = || check_sign_ins(scope, runtime(), session());
        let listed = wire(settled(check).await.expect("check"));
        (listed != json!([])).then_some(listed)
    })
    .await;
    assert_eq!(listed[0]["state"], "prompt");
    let before = eventually("the earlier sign-in", || async {
        let check = || check_sign_ins(second.scope, second.runtime(), second.session());
        let listed = wire(settled(check).await.expect("check"));
        (listed != json!([])).then_some(listed)
    })
    .await;
    assert_eq!(before[0]["beforeThisDevice"], true);
    assert_eq!(before[0]["signedIn"], true);

    // The request arrives, and both show the same seven emoji.
    let start = || start_device_link(second.scope, second.runtime(), second.session());
    let started = wire(settled(start).await.expect("start"));
    assert_eq!(started["newDevice"]["type"], "waitingForAnswer");
    let prompt = first.prompt("comparing").await;
    let link = second.link("comparing").await;
    assert_eq!(prompt["state"]["code"], link["code"]);
    assert_eq!(link["code"].as_array().expect("a code").len(), 7);
    let prompt_id = prompt["promptId"].as_str().expect("an id").to_owned();
    assert_eq!(
        first.requests().await,
        json!([{ "accountIdHex": account, "promptIds": [prompt_id] }])
    );
    assert_eq!(second.requests().await, json!([]));
    assert!(first.was_told(&json!({ "accountIdHex": account, "part": "link" })));

    // A bad name is refused, and a good one links once both users agreed.
    let unnamed = || {
        link_device(
            scope,
            prompt_id.clone(),
            choices("  "),
            runtime(),
            session(),
        )
    };
    assert_eq!(refusal(settled(unnamed).await), "label_invalid");
    let long = "x".repeat(65);
    let named = || {
        link_device(
            scope,
            prompt_id.clone(),
            choices(&long),
            runtime(),
            session(),
        )
    };
    assert_eq!(refusal(settled(named).await), "label_invalid");
    let linking = || {
        link_device(
            scope,
            prompt_id.clone(),
            choices(" Phone "),
            runtime(),
            session(),
        )
    };
    settled(linking).await.expect("link");
    let confirm = || confirm_device_link_match(second.scope, second.runtime(), second.session());
    settled(confirm).await.expect("confirm");
    second.link("linked").await;
    first.prompt("linked").await;
    assert_eq!(first.requests().await, json!([]));

    // Each device writes what it runs itself.
    let devices = eventually("both devices", || async {
        let devices = first.devices().await;
        (devices[1]["client"] == "peoples.chat").then_some(devices)
    })
    .await;
    assert_eq!(devices.as_array().expect("devices").len(), 2);
    assert_eq!(devices[0]["isThisDevice"], true);
    assert_eq!(devices[1]["label"], "Phone");
    assert_eq!(devices[1]["bringHistory"], false);
    let phone = devices[1]["slotIdHex"].as_str().expect("a slot").to_owned();
    let own = devices[0]["slotIdHex"].as_str().expect("a slot").to_owned();
    assert_eq!(devices[1]["linkedBySlotIdHex"], json!(own));
    assert!(first.was_told(&json!({ "accountIdHex": account, "part": "devices" })));

    // Names and settings. The device group takes one change at a time.
    let long = "x".repeat(65);
    let rename = async |label: &str| {
        eventually("the device group is quiet", || async {
            let rename = || {
                let label = label.to_owned();
                rename_linked_device(scope, phone.clone(), label, runtime(), session())
            };
            match settled(rename).await {
                Err(error)
                    if wire(&error)["details"]
                        .as_str()
                        .is_some_and(|d| d.ends_with("device_group_busy")) =>
                {
                    None
                }
                answer => Some(answer),
            }
        })
        .await
    };
    assert_eq!(refusal(rename(&long).await), "label_too_long");
    rename(" Tablet ").await.expect("rename");
    let named = || async {
        let device = second.devices().await[0].clone();
        (device["label"] == "Tablet").then_some(())
    };
    eventually("the name on the other device", named).await;
    eventually("the settings", || async {
        let change = settings(json!({ "bringHistory": true, "keepWhileInactive": true }));
        let update =
            || update_linked_device_settings(scope, phone.clone(), change, runtime(), session());
        settled(update).await.ok()
    })
    .await;
    eventually("the settings on the other device", || async {
        let device = second.devices().await[0].clone();
        let set = device["bringHistory"] == true && device["keepWhileInactive"] == true;
        // What was not named stays.
        (set && device["addToAllChats"] == true).then_some(())
    })
    .await;
    let unknown = || remove_linked_device(scope, slot("ab"), runtime(), session());
    assert_eq!(refusal(settled(unknown).await), "unknown_device");
    let this = || remove_linked_device(scope, own.clone(), runtime(), session());
    assert_eq!(refusal(settled(this).await), "this_device");

    // The other device hears that it was removed, and leaves the account.
    let remove = || remove_linked_device(scope, phone.clone(), runtime(), session());
    settled(remove).await.expect("remove");
    eventually("the removal", || async {
        (first.devices().await.as_array().expect("devices").len() == 1).then_some(())
    })
    .await;
    let unlinked = json!({ "accountIdHex": account });
    eventually("the other device hears it", || async {
        second.was_told(&unlinked).then_some(())
    })
    .await;
    assert!(second.session().active_scope().is_some());
    second
        .accounts
        .leave_unlinked(&second.runtime(), &second.session(), &account)
        .await;
    assert!(second.session().active_scope().is_none());
    assert_eq!(second.requests().await, json!([]));
    {
        let noticed = second.noticed.lock().expect("notices");
        assert!(
            matches!(noticed.as_slice(), [Notice::Accounts(list), Notice::Scope(None)]
                if list.accounts[0].unlinked && list.accounts[0].signed_out)
        );
    }
    let closed = device_link_snapshot(second.scope, second.runtime(), second.session()).await;
    assert_eq!(code(closed), "scopeClosed");

    // A reset discards what this device knew of the others, and nothing else.
    eventually("the reset", || async {
        let reset = || reset_device_group_for_repair(scope, runtime(), session());
        settled(reset).await.ok()
    })
    .await;
    assert_eq!(first.devices().await, json!([]));
    assert!(first.session().active_scope().is_some());
    first.shut_down().await;
    second.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_is_declined_cancelled_and_a_sign_in_rejected() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let keys = Keys::generate();
    let nsec = keys.secret_key().to_bech32().expect("nsec");
    let first = Device::sign_in(&relay, &nsec).await;
    let second = Device::sign_in(&relay, &nsec).await;
    let account = first.account.account_id_hex.clone();
    let (scope, runtime, session) = (first.scope, || first.runtime(), || first.session());
    let start = || start_device_link(second.scope, second.runtime(), second.session());

    // Not now ends it on both sides.
    settled(start).await.expect("start");
    let prompt = first.prompt("comparing").await;
    let prompt_id = prompt["promptId"].as_str().expect("an id").to_owned();
    let decline = || decline_device_link(scope, prompt_id.clone(), runtime(), session());
    settled(decline).await.expect("decline");
    let ended = second.link("ended").await;
    assert_eq!(ended["reason"], "cancelledElsewhere");
    assert_eq!(first.requests().await, json!([]));
    assert_eq!(first.snapshot().await["prompts"], json!([]));

    // So does the new device's cancel.
    settled(start).await.expect("start again");
    let again = || start_device_link(second.scope, second.runtime(), second.session());
    assert_eq!(refusal(settled(again).await), "pairing_in_progress");
    let cancel = || cancel_device_link(second.scope, second.runtime(), second.session());
    let cancelled = wire(settled(cancel).await.expect("cancel"));
    assert_eq!(
        cancelled["newDevice"],
        json!({ "type": "ended", "reason": "cancelled" })
    );

    // "That was not me" raises the warning, which is dismissed.
    let listed = eventually("the sign-in", || async {
        let check = || check_sign_ins(scope, runtime(), session());
        let listed = wire(settled(check).await.expect("check"));
        (listed != json!([])).then_some(listed)
    })
    .await;
    let sign_in = listed[0]["slotIdHex"].as_str().expect("a slot").to_owned();
    let reject = || {
        answer_sign_in(
            scope,
            sign_in.clone(),
            SignInResponse::Reject,
            runtime(),
            session(),
        )
    };
    settled(reject).await.expect("reject");
    let read = || unrecognized_sign_ins(scope, runtime(), session());
    assert_eq!(wire(settled(read).await.expect("read")), json!([]));
    let warning = async || {
        let read = || compromise_warning(scope, runtime(), session());
        wire(settled(read).await.expect("read"))
    };
    let items = warning().await;
    assert_eq!(items[0]["reason"], "rejectedSignIn");
    assert_eq!(items[0]["slotIdHex"], json!(sign_in));
    eventually("the events", || async {
        let part = |part| first.was_told(&json!({ "accountIdHex": account, "part": part }));
        (part("signIns") && part("compromise")).then_some(())
    })
    .await;
    let dismiss = || dismiss_compromise_warning(scope, runtime(), session());
    settled(dismiss).await.expect("dismiss");
    assert_eq!(warning().await, json!([]));

    // The other device goes on without it.
    eventually("the first check", || async {
        let fresh = || start_fresh(second.scope, second.runtime(), second.session());
        settled(fresh).await.ok()
    })
    .await;
    let started = || started_fresh(second.scope, second.runtime(), second.session());
    assert!(settled(started).await.expect("read"));
    let read = || unrecognized_sign_ins(second.scope, second.runtime(), second.session());
    let earlier = wire(settled(read).await.expect("read"));
    for sign_in in earlier.as_array().expect("sign-ins") {
        assert_eq!(sign_in["state"], "notNow");
    }
    first.shut_down().await;
    second.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_with_one_device_has_nothing_to_show_and_says_why_it_refuses() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let (runtime, session) = (|| kit.runtime(), || kit.session());

    let snapshot = device_link_snapshot(scope, runtime(), session()).await;
    assert_eq!(
        wire(snapshot.expect("read")),
        json!({
            "newDevice": null,
            "prompts": [],
            "moves": [],
            "deviceGroupStalled": false,
            "chatProgress": [],
        })
    );
    let devices = linked_devices(scope, runtime(), session()).await;
    assert_eq!(wire(devices.expect("read")), json!([]));
    let overdue = key_package_refresh_overdue(scope, runtime(), session()).await;
    assert!(!overdue.expect("read"));
    let leftover = removed_device_leftover_chats(scope, runtime(), session()).await;
    assert_eq!(leftover.expect("read"), 0);
    let closed = chats_closed_to_linked_devices(scope, runtime(), session()).await;
    assert_eq!(closed.expect("read"), 0);
    let nothing = json!({ "devices": 0, "chats": [], "arrived": 0, "waiting": 0, "closed": 0 });
    let chats = linked_device_chats(scope, runtime(), session()).await;
    assert_eq!(wire(chats.expect("read")), nothing);
    let check = || check_linked_device_chats(scope, runtime(), session());
    assert_eq!(wire(settled(check).await.expect("check")), nothing);
    let unknown = account_devices_activation(scope, "ab".repeat(16), runtime(), session()).await;
    assert_eq!(code(unknown), "UnknownGroup");
    let bad = account_devices_activation(scope, "not hex".into(), runtime(), session()).await;
    assert_eq!(code(bad), "InvalidHex");
    let fresh = started_fresh(scope, runtime(), session()).await;
    assert!(!fresh.expect("read"));
    let imports = chat_history_imports(scope, runtime(), session()).await;
    assert!(imports.expect("read").is_empty());
    let warning = compromise_warning(scope, runtime(), session()).await;
    assert!(warning.expect("read").is_empty());

    let confirm = || confirm_device_link_match(scope, runtime(), session());
    assert_eq!(refusal(settled(confirm).await), "no_link_in_progress");
    let cancel = || cancel_device_link(scope, runtime(), session());
    assert_eq!(refusal(settled(cancel).await), "no_link_in_progress");
    let unknown = || link_device(scope, "none".into(), choices("Phone"), runtime(), session());
    assert_eq!(refusal(settled(unknown).await), "unknown_prompt");
    let decline = || decline_device_link(scope, "none".into(), runtime(), session());
    assert_eq!(refusal(settled(decline).await), "unknown_prompt");
    let rename = || rename_linked_device(scope, slot("ab"), "Phone".into(), runtime(), session());
    assert_eq!(refusal(settled(rename).await), "no_device_group");
    let change = settings(json!({ "bringHistory": true }));
    let update = || update_linked_device_settings(scope, slot("ab"), change, runtime(), session());
    assert_eq!(refusal(settled(update).await), "no_device_group");
    let remove = || remove_linked_device(scope, slot("ab"), runtime(), session());
    assert_eq!(refusal(settled(remove).await), "no_device_group");
    let reset = || reset_device_group_for_repair(scope, runtime(), session());
    assert_eq!(refusal(settled(reset).await), "no_device_group");
    let answer = || {
        let response = SignInResponse::NotNow;
        answer_sign_in(scope, slot("ab"), response, runtime(), session())
    };
    assert_eq!(refusal(settled(answer).await), "sign_in_unknown");
    let dismiss = || {
        let (none, slot) = ("none".into(), slot("ab"));
        dismiss_device_group_move_sibling(scope, none, slot, runtime(), session())
    };
    assert_eq!(refusal(settled(dismiss).await), "unknown_move");
}

/// The measurement of #402, on the MDK this links: an account that has chats from before a link, one it founded and one
/// another account founded, links a second device. How many chats are closed to it, and which reach it?
#[tokio::test(flavor = "multi_thread")]
async fn chats_made_before_a_link_are_counted_as_closed_or_reach_the_new_device() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let keys = Keys::generate();
    let nsec = keys.secret_key().to_bech32().expect("nsec");
    let first = Device::sign_in(&relay, &nsec).await;
    let me = first.account.account_id_hex.clone();
    let lease = first.owner.lease().expect("lease");
    let runtime = &lease.runtime;
    let relays = vec![TransportEndpoint(relay.url().to_owned())];
    let setup = AccountSetupRequest {
        default_relays: relays.clone(),
        bootstrap_relays: relays.clone(),
        inbox_relays: relays,
        publish_missing_relay_lists: true,
        publish_initial_key_package: true,
        ..Default::default()
    };
    let friend = runtime
        .create_identity(setup)
        .await
        .expect("another account");
    let friend = friend.account.account_id_hex;

    // Before the link: a chat this account founded (it is the admin) and one the friend founded (the friend is).
    let mine = runtime.create_group(&me, "Mine", std::slice::from_ref(&friend), None);
    let mine = mine
        .await
        .expect("found a chat")
        .operation
        .expect("a group");
    let theirs = runtime.create_group(&friend, "Theirs", std::slice::from_ref(&me), None);
    let theirs = theirs
        .await
        .expect("found a chat")
        .operation
        .expect("a group");
    let (mine_hex, theirs_hex) = (hex::encode(mine.as_slice()), hex::encode(theirs.as_slice()));
    let has = |group: &str, runtime: &marmot_app::MarmotAppRuntime| {
        let rows = runtime.chat_list(&me, true).expect("read the list");
        rows.iter().any(|row| row.group_id_hex == group)
    };
    let invited = || async { has(&theirs_hex, runtime).then_some(()) };
    eventually("the invitation", invited).await;
    let accept = || async { runtime.accept_group_invite(&me, &theirs).await.ok() };
    eventually("the invitation accepted", accept).await;

    // The link.
    let second = Device::sign_in(&relay, &nsec).await;
    let start = || start_device_link(second.scope, second.runtime(), second.session());
    settled(start).await.expect("start");
    let prompt = first.prompt("comparing").await;
    let prompt_id = prompt["promptId"].as_str().expect("an id").to_owned();
    let (scope, at, session) = (first.scope, || first.runtime(), || first.session());
    let linking = || link_device(scope, prompt_id.clone(), choices("Phone"), at(), session());
    settled(linking).await.expect("link");
    let confirm = || confirm_device_link_match(second.scope, second.runtime(), second.session());
    settled(confirm).await.expect("confirm");
    second.link("linked").await;

    // The count. On MDK v0.19.0 and on v0.22.0 alike both chats were founded with account-devices required, so none is
    // closed and both reach the new device.
    let lease_two = second.owner.lease().expect("lease");
    let reached = eventually("both chats on the new device", || async {
        let both = has(&mine_hex, &lease_two.runtime) && has(&theirs_hex, &lease_two.runtime);
        both.then_some(2)
    })
    .await;
    let closed = || chats_closed_to_linked_devices(scope, at(), session());
    let closed = settled(closed).await.expect("count");
    assert_eq!((closed, reached), (0, 2));

    // Chat by chat (#423): on the device that linked, both chats hold both devices, and the counts say so.
    let arrived = eventually("both devices in both chats", || async {
        let read = || linked_device_chats(scope, at(), session());
        let chats = wire(settled(read).await.expect("read the chats"));
        (chats["arrived"] == 2).then_some(chats)
    })
    .await;
    assert_eq!(
        (arrived["devices"].clone(), arrived["waiting"].clone()),
        (json!(2), json!(0))
    );
    assert_eq!(arrived["closed"], 0);
    let mut listed: Vec<_> = arrived["chats"].as_array().expect("chats").iter().collect();
    listed.sort_by_key(|chat| chat["groupIdHex"].as_str().map(str::to_owned));
    let mut expected = [mine_hex.clone(), theirs_hex.clone()];
    expected.sort();
    for (chat, group) in listed.iter().zip(&expected) {
        assert_eq!(
            **chat,
            json!({ "groupIdHex": group, "state": { "type": "arrived" }, "devicesHere": 2 })
        );
    }
    // Checking again asks the relays and answers the same.
    let check = || check_linked_device_chats(scope, at(), session());
    assert_eq!(wire(settled(check).await.expect("check")), arrived);
    // Both chats were founded with linked devices on, so MDK's readiness says so, for the admin and the member alike.
    for group in [&mine_hex, &theirs_hex] {
        let read = || account_devices_activation(scope, group.clone(), at(), session());
        assert_eq!(
            wire(settled(read).await.expect("readiness")),
            json!({ "activation": "alreadyEnabled", "ownAccount": null, "blockingAccounts": [] })
        );
    }
    eventually("the chats are told to be read again", || async {
        first
            .was_told(&json!({ "accountIdHex": me, "part": "chats" }))
            .then_some(())
    })
    .await;
    first.shut_down().await;
    second.shut_down().await;
}

/// Asks, with `refusals` in order before it is answered, and says how often it asked and published.
async fn asking(
    mut refusals: Vec<&'static str>,
    published: Result<(), AppError>,
) -> (Result<(), AppError>, usize, usize) {
    refusals.reverse();
    let (refusals, asked, publications) = (Mutex::new(refusals), Mutex::new(0), Mutex::new(0));
    let ask = || {
        *asked.lock().expect("asked") += 1;
        let refusal = refusals.lock().expect("refusals").pop();
        std::future::ready(
            refusal.map_or(Ok(()), |reason| Err(AppError::DeviceGroupRefused(reason))),
        )
    };
    let publish = || {
        *publications.lock().expect("published") += 1;
        std::future::ready(published)
    };
    let answer = publishing_when_needed(ask, publish).await;
    (
        answer,
        asked.into_inner().expect("asked"),
        publications.into_inner().expect("published"),
    )
}

// Without MDK: signing in with no initial key package does not make it refuse a link for that.
#[tokio::test]
async fn a_key_package_is_published_once_and_only_when_a_link_lacks_it() {
    const MISSING: &str = "key_package_not_published";
    assert!(matches!(asking(vec![], Ok(())).await, (Ok(()), 1, 0)));
    assert!(matches!(
        asking(vec![MISSING], Ok(())).await,
        (Ok(()), 2, 1)
    ));
    assert!(matches!(
        asking(vec![MISSING, MISSING], Ok(())).await,
        (Err(AppError::DeviceGroupRefused(MISSING)), 2, 1)
    ));
    assert!(matches!(
        asking(vec!["pairing_in_progress"], Ok(())).await,
        (
            Err(AppError::DeviceGroupRefused("pairing_in_progress")),
            1,
            0
        )
    ));
    assert!(matches!(
        asking(vec![MISSING], Err(AppError::TransportClosed)).await,
        (Err(AppError::TransportClosed), 1, 1)
    ));
}

/// The account's database on a device, opened for a write of the test's own, as MDK v0.22.0 keeps and keys it: `accounts/<label>/session.sqlite`, with a key
/// derived from the account's secret and the salt beside it (`marmot-app/src/sqlcipher.rs`,
/// `derive_sqlcipher_key_material`, kind `Session`).
fn account_database(app_data: &Path, label: &str, keys: &Keys) -> rusqlite::Connection {
    fn find(folder: &Path, label: &str) -> Option<PathBuf> {
        for entry in std::fs::read_dir(folder).ok()?.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if let Some(found) = find(&path, label) {
                    return Some(found);
                }
            } else if path.file_name() == Some("session.sqlite".as_ref())
                && path.parent().and_then(Path::file_name) == Some(label.as_ref())
            {
                return Some(path);
            }
        }
        None
    }
    let database = find(app_data, label).expect("the account's database");
    // MDK counts every write to a chat's state; this one it is told of, so that it does not take it for a stranger's.
    storage_sqlite::expect_uncounted_writes_for_test(&database);
    let salt = std::fs::read_to_string(database.with_file_name("session.sqlite.salt"));
    let salt = hex::decode(salt.expect("its salt").trim()).expect("hex");
    let secret = Zeroizing::new(keys.secret_key().to_secret_bytes());
    let hkdf = hkdf::Hkdf::<sha2::Sha256>::new(Some(&salt), secret.as_slice());
    let mut info = Vec::new();
    let public = keys.public_key().to_bytes();
    for part in [
        b"marmot-app-sqlcipher-key".as_slice(),
        b"marmot-app/session-sqlcipher-key/v2",
        label.as_bytes(),
        public.as_slice(),
    ] {
        info.extend_from_slice(&(part.len() as u64).to_be_bytes());
        info.extend_from_slice(part);
    }
    let mut key = Zeroizing::new([0_u8; 32]);
    hkdf.expand(&info, key.as_mut_slice()).expect("a key");
    let connection = rusqlite::Connection::open(&database).expect("open");
    let key = storage_sqlite::SqlCipherKey::raw(*key);
    let hardening = storage_sqlite::SqlCipherHardening::cipher_only();
    storage_sqlite::open_hardened_sqlcipher(&connection, &key, hardening).expect("the right key");
    connection
}

/// A picture of its own for each chat.
fn picture(chat: &str) -> MediaUploadAttachmentRequest {
    MediaUploadAttachmentRequest {
        file_name: format!("{chat}.png"),
        media_type: "image/png".to_owned(),
        plaintext: format!("a picture in {chat}").into_bytes(),
        dim: None,
        thumbhash: None,
    }
}

impl Device {
    /// The chat's only picture, once it is here.
    async fn picture(&self, group: &str) -> AttachmentLocalTarget {
        eventually("the picture on this device", || async {
            let page = attachment_history_page(
                self.scope,
                group.to_owned(),
                10,
                None,
                self.runtime(),
                self.session(),
            );
            let page = wire(page.await.expect("a page"));
            let entry = page["entries"].as_array()?.first()?.clone();
            let target = json!({
                "messageIdHex": entry["messageIdHex"],
                "sourceMessageIdHex": entry["sourceMessageIdHex"],
                "attachmentIndex": entry["attachment"]["attachmentIndex"],
            });
            Some(serde_json::from_value(target).expect("a target"))
        })
        .await
    }

    async fn transfer(&self, group: &str, target: &AttachmentLocalTarget) -> Value {
        let read = attachment_transfer_snapshot(
            self.scope,
            group.to_owned(),
            vec![target.clone()],
            self.runtime(),
            self.session(),
        );
        wire(read.await.expect("a snapshot"))["items"][0].clone()
    }

    /// Asks for the picture as a tap does, and waits until its download is in one of these states.
    async fn tap(&self, group: &str, target: &AttachmentLocalTarget, states: &[&str]) -> Value {
        let tap = request_explicit_attachment(
            self.scope,
            group.to_owned(),
            target.clone(),
            self.runtime(),
            self.session(),
        );
        assert!(tap.await.expect("asked").is_some());
        eventually(&format!("one of {states:?}"), || async {
            let status = self.transfer(group, target).await;
            let state = status["state"].as_str().unwrap_or_default();
            states.contains(&state).then_some(status)
        })
        .await
    }
}

/// #466: pictures sent before a device was linked. The history that the linking device sends carries each one's key, so
/// the new device opens it although it was not in the epoch it was sent in. One without a key is never downloaded, and
/// its download says why instead of waiting for ever.
#[tokio::test(flavor = "multi_thread")]
async fn pictures_from_before_a_link_open_on_the_new_device_or_say_they_have_no_key() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let server = MediaServer::start().await;
    let keys = Keys::generate();
    let nsec = keys.secret_key().to_bech32().expect("nsec");
    let first = Device::sign_in_with_media(&relay, &nsec, vec![server.url.clone()]).await;
    let me = first.account.account_id_hex.clone();
    let lease = first.owner.lease().expect("lease");
    let runtime = &lease.runtime;
    let relays = vec![TransportEndpoint(relay.url().to_owned())];
    let setup = AccountSetupRequest {
        default_relays: relays.clone(),
        bootstrap_relays: relays.clone(),
        inbox_relays: relays,
        publish_missing_relay_lists: true,
        publish_initial_key_package: true,
        ..Default::default()
    };
    let friend = runtime.create_identity(setup).await.expect("a friend");
    let friend = friend.account.account_id_hex;

    // Before the link: a picture in each of two chats.
    let mut chats = Vec::new();
    for name in ["Kept", "Forgotten"] {
        let group = runtime.create_group(&me, name, std::slice::from_ref(&friend), None);
        let group = group.await.expect("a chat").operation.expect("a group");
        let request = MediaUploadRequest {
            attachments: vec![picture(name)],
            caption: None,
            send: false,
            blossom_server: Some(server.url.clone()),
            message_tags: vec![],
        };
        let uploaded = runtime.upload_media(&me, &group, request).await;
        let references = uploaded.expect("uploaded").attachments;
        let references = references.into_iter().map(|one| one.reference).collect();
        let sent = runtime.send_media_attachments(&me, &group, references, None);
        sent.await.expect("sent");
        chats.push(hex::encode(group.as_slice()));
    }
    drop(lease);
    let [kept, forgotten] = [chats[0].clone(), chats[1].clone()];

    // The link, with the history, as the app asks for it.
    let second = Device::sign_in(&relay, &nsec).await;
    let start = || start_device_link(second.scope, second.runtime(), second.session());
    settled(start).await.expect("start");
    let prompt = first.prompt("comparing").await;
    let prompt_id = prompt["promptId"].as_str().expect("an id").to_owned();
    let choices: DeviceLinkChoices = serde_json::from_value(
        json!({ "label": "Phone", "addToAllChats": true, "bringHistory": true }),
    )
    .expect("choices");
    let linking = || {
        link_device(
            first.scope,
            prompt_id.clone(),
            choices.clone(),
            first.runtime(),
            first.session(),
        )
    };
    settled(linking).await.expect("link");
    let confirm = || confirm_device_link_match(second.scope, second.runtime(), second.session());
    settled(confirm).await.expect("confirm");
    second.link("linked").await;

    // Both pictures came with the history, each with its key; the new device has no media secret of those epochs.
    let (kept_picture, forgotten_picture) = (
        second.picture(&kept).await,
        second.picture(&forgotten).await,
    );
    let database = account_database(second._app_data.path(), &second.account.account_ref, &keys);
    for (group, target) in [(&kept, &kept_picture), (&forgotten, &forgotten_picture)] {
        let keys = "SELECT count(*) FROM imported_media_file_keys WHERE group_id_hex = ?1 AND message_id_hex = ?2";
        let imported: i64 = database
            .query_row(keys, [group, &target.message_id_hex], |row| row.get(0))
            .expect("keys");
        let secrets = "SELECT count(*) FROM encrypted_media_epoch_secrets WHERE group_id_hex = ?1 AND source_epoch <= 1";
        let secrets: i64 = database
            .query_row(secrets, [group], |row| row.get(0))
            .expect("secrets");
        assert_eq!((imported, secrets), (1, 0));
    }
    // The second one's key is taken away, as when it does not come: the sending device had no secret of that epoch any
    // more (MDK sends only what it has; while its MLS state holds an epoch, it derives the secret again).
    let forget = "DELETE FROM imported_media_file_keys WHERE group_id_hex = ?1";
    assert_eq!(database.execute(forget, [&forgotten]).expect("forget"), 1);
    drop(database);

    // The picture whose key came with the history opens, from the epoch the new device was never in.
    let target = kept_picture;
    let status = second.tap(&kept, &target, &["ready", "failed"]).await;
    assert_eq!(status["state"], "ready", "{status}");
    assert_eq!(status["keyUnavailable"], false);
    let assets = attachment_local_assets(
        second.scope,
        kept.clone(),
        vec![target],
        second.runtime(),
        second.session(),
    );
    let assets = wire(assets.await.expect("assets"));
    assert_eq!(assets[0]["byteCount"], picture("Kept").plaintext.len());

    // The one that came without a key is never downloaded, and says why.
    let downloads = server.downloads();
    let target = forgotten_picture;
    let status = second
        .tap(&forgotten, &target, &["retryScheduled", "failed", "ready"])
        .await;
    assert_eq!(
        (&status["state"], &status["keyUnavailable"]),
        (&json!("retryScheduled"), &json!(true)),
        "{status}"
    );
    assert_eq!(status["attempt"], 0);
    assert_eq!(server.downloads(), downloads, "nothing was fetched");
    first.shut_down().await;
    second.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn commands_are_for_the_account_that_asked_and_only_requests_bring_the_runtime_back() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let old = kit.activate(&me).await;
    let scope = kit.activate(&bo).await;
    let (runtime, session) = (|| kit.runtime(), || kit.session());
    let read = linked_devices(old, runtime(), session()).await;
    assert_eq!(code(read), "scopeClosed");
    let start = start_device_link(old, runtime(), session()).await;
    assert_eq!(code(start), "scopeClosed");
    let reset = reset_device_group_for_repair(old, runtime(), session()).await;
    assert_eq!(code(reset), "scopeClosed");

    kit.owner.suspend().await;
    let read = device_link_snapshot(scope, runtime(), session()).await;
    assert_eq!(code(read), "runtimeUnavailable");
    let dismiss = || dismiss_compromise_warning(scope, runtime(), session());
    settled(dismiss).await.expect("dismiss");
}
