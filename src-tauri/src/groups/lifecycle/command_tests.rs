// SPDX-License-Identifier: AGPL-3.0-only
//! The commands over a real runtime and a relay in this process.

use std::{future::Future, time::Duration};

use serde_json::{Value, json};
use tokio::sync::mpsc;

use super::*;
use crate::{
    commands::{
        groups::{
            command_tests::{Kit, code, settled, wire},
            group_conversation_snapshot, start_direct_conversation,
        },
        messages::send_text_with_client_token,
    },
    groups::{
        GroupConversationSnapshot,
        lifecycle::events::{Told, follow},
    },
    ipc::SelfMembership,
    messages::SendAcceptDisposition,
};

const UNKNOWN: &str = "abababababababababababababababab";

/// Waits for something MDK does on its own.
async fn eventually<F: Future<Output = bool>>(what: &str, done: impl Fn() -> F) {
    let wait = async {
        while !done().await {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    let waited = tokio::time::timeout(Duration::from_secs(60), wait).await;
    waited.unwrap_or_else(|_| panic!("{what} in time"));
}

impl Kit {
    async fn leave(&self, scope: U64Text, group: &str) -> Result<SendSummary, OpenError> {
        settled(|| leave_group(scope, group.into(), self.runtime(), self.session())).await
    }

    async fn disband(&self, scope: U64Text, group: &str) -> Result<DisbandRequest, OpenError> {
        disband_group(scope, group.into(), self.runtime(), self.session()).await
    }

    async fn enable(&self, scope: U64Text, group: &str) -> Result<GroupMutationResult, OpenError> {
        enable_group_disbanding(scope, group.into(), self.runtime(), self.session()).await
    }

    async fn read(
        &self,
        scope: U64Text,
        group: &str,
    ) -> Result<GroupConversationSnapshot, OpenError> {
        group_conversation_snapshot(scope, group.into(), self.runtime(), self.session()).await
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_member_leaves_once() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    kit.invited(&bo, &group).await;
    let bos = kit.activate(&bo).await;
    kit.accept(bos, &group).await.expect("accept");
    let left = kit.leave(bos, &group).await.expect("leave");
    assert_eq!(left.accept_disposition, SendAcceptDisposition::Published);
    eventually("the leave", || async {
        let record = kit.snapshot(bos, &group).await.details.group;
        record.self_membership == SelfMembership::Left
    })
    .await;
    let again = code(kit.leave(bos, &group).await);
    assert!(
        ["LeaveAlreadyRequested", "MemberNotInGroup"]
            .map(Value::from)
            .contains(&again),
        "{again}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_blocked_leave_is_cancelled() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    let cancelled = cancel_leave(scope, group, kit.runtime(), kit.session()).await;
    assert_eq!(code(cancelled), "LeaveNotBlocked");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_admin_does_not_leave_the_others() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    let refused = code(kit.leave(scope, &group).await);
    assert_eq!(refused, "WouldRemoveLastAdmin");
    let state = kit.snapshot(scope, &group).await.management_state;
    assert!(state.is_self_admin && !state.leave_request_pending);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_group_is_deleted_here_only() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let rows = || {
        runtime
            .chat_list(&me.account_ref, true)
            .expect("read")
            .len()
    };
    assert_eq!(rows(), 1);
    let delete = || delete_group_local(scope, group.clone(), kit.runtime(), kit.session());
    assert!(settled(delete).await.expect("delete"));
    assert_eq!(rows(), 0);
    kit.invited(&bo, &group).await;
    let bos = kit.activate(&bo).await;
    let members = kit.snapshot(bos, &group).await.details.members;
    assert_eq!(members.len(), 2, "nobody left");
}

/// Delete chat for a chat of two (#979): it goes from this device only, and the other person's next message brings it back.
#[tokio::test(flavor = "multi_thread")]
async fn a_chat_of_two_deleted_here_comes_back_with_the_next_message() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let start = || {
        let person = bo.account_id_hex.clone();
        start_direct_conversation(scope, person, 0, kit.runtime(), kit.session())
    };
    let chat = settled(start).await.expect("start the chat");
    kit.invited(&bo, &chat).await;
    let bos = kit.activate(&bo).await;
    kit.accept(bos, &chat).await.expect("accept");

    let scope = kit.activate(&me).await;
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let row = || {
        let row = runtime.chat_list_row(&me.account_id_hex, &chat);
        row.expect("read the row")
    };
    assert!(row().is_some());
    let delete = || delete_group_local(scope, chat.clone(), kit.runtime(), kit.session());
    assert!(settled(delete).await.expect("delete"));
    assert!(row().is_none(), "gone from this device");

    let bos = kit.activate(&bo).await;
    let send = || {
        let text = "Still there?".to_owned();
        let token = "after-delete".to_owned();
        send_text_with_client_token(
            bos,
            chat.clone(),
            text,
            vec![],
            token,
            kit.runtime(),
            kit.session(),
        )
    };
    settled(send).await.expect("send");
    eventually("the chat back", || async {
        row()
            .and_then(|row| row.last_message)
            .map(|message| message.plaintext)
            == Some("Still there?".to_owned())
    })
    .await;
    let back = row().expect("the chat");
    assert_eq!(
        back.self_membership,
        marmot_app::SelfMembership::Member,
        "nobody left"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_group_is_forgotten_with_everything_it_needs() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    let forget = || forget_group_local(scope, group.clone(), kit.runtime(), kit.session());
    assert!(settled(forget).await.expect("forget"));
    assert!(!settled(forget).await.expect("forget again"));
    assert!(kit.read(scope, &group).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_admin_ends_a_group_for_everybody() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    kit.invited(&bo, &group).await;
    let before = kit.snapshot(scope, &group).await.management_state;
    if !before.can_disband {
        assert!(before.can_enable_disbanding);
        let enabled = kit.enable(scope, &group).await.expect("enable");
        assert!(enabled.management_state.disbanding_enabled);
        assert!(enabled.management_state.can_disband);
    }
    let request = kit.disband(scope, &group).await.expect("disband");
    assert_eq!(wire(request)["type"], "pending");
    eventually("the end", || async {
        kit.snapshot(scope, &group).await.details.group.disbanded
    })
    .await;
    let ended = kit.snapshot(scope, &group).await;
    assert!(!ended.management_state.can_disband && !ended.management_state.can_leave);
    let refused = kit.rename(scope, &group, Some("Again"), None).await;
    assert!(refused.is_err());
    let acknowledged =
        acknowledge_disband_failure(scope, group, kit.runtime(), kit.session()).await;
    assert!(!acknowledged.expect("ask"), "no request failed");
}

#[tokio::test(flavor = "multi_thread")]
async fn only_an_admin_ends_a_group() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    kit.invited(&bo, &group).await;
    let bos = kit.activate(&bo).await;
    kit.accept(bos, &group).await.expect("accept");
    assert_eq!(code(kit.disband(bos, &group).await), "NotGroupAdmin");
    assert_eq!(code(kit.enable(bos, &group).await), "NotGroupAdmin");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_healthy_group_has_nothing_to_acknowledge_or_recover() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    let id = || group.to_uppercase();
    let (runtime, session) = (|| kit.runtime(), || kit.session());

    let catching_up = acknowledge_group_catching_up(scope, id(), runtime(), session()).await;
    assert!(!catching_up.expect("ask"));
    let undelivered = acknowledge_group_commit_undelivered(scope, id(), runtime(), session()).await;
    assert!(!undelivered.expect("ask"));
    let delivery = group_commit_delivery(scope, id(), runtime(), session()).await;
    assert!(delivery.expect("read").is_none());
    let pending = group_pending_commit(scope, id(), runtime(), session()).await;
    assert!(pending.expect("read").is_none());
    let changes = group_changes_not_delivered(scope, id(), runtime(), session()).await;
    assert!(changes.expect("read").is_empty());
    let commit = "01".repeat(32);
    let removed = acknowledge_change_not_delivered(scope, id(), commit, runtime(), session()).await;
    assert!(!removed.expect("ask"));
    let status = group_recovery_status(scope, id(), runtime(), session()).await;
    assert_eq!(
        wire(status.expect("read")),
        json!({
            "groupIdHex": group,
            "automaticRecoveryFailed": false,
            "pendingReinvites": 0,
            "failedReinvites": 0,
            "rejoinInvitations": [],
            "historyMayBeIncomplete": false,
            "historyNoticeIds": [],
        })
    );
    let quarantined = quarantined_groups(scope, runtime(), session()).await;
    assert!(quarantined.expect("read").is_empty());
    let hydrated = retry_hydrate_quarantined_group(scope, id(), runtime(), session()).await;
    assert_eq!(code(hydrated), "UnknownGroup");
}

#[tokio::test(flavor = "multi_thread")]
async fn what_names_a_group_or_an_offer_is_checked() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    assert_eq!(code(kit.leave(scope, "nothex").await), "InvalidHex");
    assert_eq!(code(kit.leave(scope, UNKNOWN).await), "UnknownGroup");
    assert_eq!(code(kit.disband(scope, UNKNOWN).await), "UnknownGroup");
    let (runtime, session) = (|| kit.runtime(), || kit.session());
    let token = "01".repeat(32);
    let confirm = |welcome: &str, token: &str| {
        confirm_group_rejoin(scope, welcome.into(), token.into(), runtime(), session())
    };
    assert_eq!(code(confirm("nothex", &token).await), "InvalidHex");
    assert_eq!(code(confirm("01", "01").await), "InvalidHex");
    assert!(
        confirm(&token, &token).await.is_err(),
        "there is no such offer"
    );
    let declined = decline_group_rejoin(scope, "nothex".into(), runtime(), session()).await;
    assert_eq!(code(declined), "InvalidHex");
}

#[tokio::test(flavor = "multi_thread")]
async fn commands_are_for_the_account_that_asked() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    kit.activate(&bo).await;
    assert_eq!(code(kit.leave(scope, &group).await), "scopeClosed");
    assert_eq!(code(kit.disband(scope, &group).await), "scopeClosed");
    let forget = forget_group_local(scope, group.clone(), kit.runtime(), kit.session());
    assert_eq!(code(forget.await), "scopeClosed");
    let quarantined = quarantined_groups(scope, kit.runtime(), kit.session());
    assert_eq!(code(quarantined.await), "scopeClosed");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_brings_a_suspended_runtime_back_and_a_read_does_not() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    kit.owner.suspend().await;
    let read = group_recovery_status(scope, group.clone(), kit.runtime(), kit.session());
    assert_eq!(code(read.await), "runtimeUnavailable");
    let asked = acknowledge_group_catching_up(scope, group, kit.runtime(), kit.session());
    assert!(!asked.await.expect("ask"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_every_relay_refuses_fails_at_once_and_leaves_nothing_owed() {
    let kit = Kit::new().await;
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    kit.relay.refuse_group_events(true);
    let refused = kit.rename(scope, &group, Some("Refused"), None).await;
    assert_eq!(code(refused), "Publish");
    let (runtime, session) = (|| kit.runtime(), || kit.session());
    let pending = group_pending_commit(scope, group.clone(), runtime(), session()).await;
    assert!(pending.expect("read").is_none());
    let changes = group_changes_not_delivered(scope, group.clone(), runtime(), session()).await;
    assert!(changes.expect("read").is_empty());
    let delivery = group_commit_delivery(scope, group.clone(), runtime(), session()).await;
    assert!(delivery.expect("read").is_none());
    let record = kit.snapshot(scope, &group).await.details.group;
    assert_eq!(record.name, "Club");
    kit.relay.refuse_group_events(false);
    kit.rename(scope, &group, Some("Taken"), None)
        .await
        .expect("rename");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_leave_every_relay_refuses_is_still_asked_for() {
    let kit = Kit::new().await;
    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    kit.invited(&bo, &group).await;
    let bos = kit.activate(&bo).await;
    kit.accept(bos, &group).await.expect("accept");
    kit.relay.refuse_group_events(true);
    assert!(kit.leave(bos, &group).await.is_err());
    let again = code(kit.leave(bos, &group).await);
    assert_eq!(again, "LeaveAlreadyRequested");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_groups_of_every_runtime_are_followed() {
    let kit = Kit::new().await;
    let (told, mut heard) = mpsc::unbounded_channel();
    let following = tokio::spawn(follow(kit.owner.clone(), move |event| {
        // The test may be over.
        let _ = told.send(event);
    }));
    let me = kit.account().await;
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[]).await;
    let mut named = async |name: &str| {
        kit.rename(scope, &group, Some(name), None)
            .await
            .expect("rename");
        let updated = async {
            while let Some(event) = heard.recv().await {
                if let Told::Updated(updated) = event
                    && updated.group_id_hex == group
                {
                    return updated.account_id_hex;
                }
            }
            panic!("it stopped following");
        };
        tokio::time::timeout(Duration::from_secs(60), updated)
            .await
            .expect("the event in time")
    };
    assert_eq!(named("One").await, me.account_id_hex);
    // A runtime that nobody leases can be suspended, and the next one is followed as well.
    kit.owner.suspend().await;
    kit.owner.resume().await.expect("resume");
    assert_eq!(named("Two").await, me.account_id_hex);
    following.abort();
}
