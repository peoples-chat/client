// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-uniffi/tests/native_host_smoke.swift
//! One installation of the app's back end, driven through the owner the app uses.

use std::path::Path;

use cgka_traits::GroupId;
use marmot_app::{
    AccountSetupReadiness, AccountSetupRequest, AppError, AppMessageQuery, AppMessageRecord,
    ChatListRow,
};
use pc_marmot::{
    ids,
    runtime::{
        AppRuntime, MarmotHost, OpenRuntime, RuntimeLease, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
};
use tempfile::TempDir;
use tokio::{runtime::Handle, task::block_in_place, time::timeout};

use super::{STAGE_DEADLINE, TestRelay, Wake, until_true};

const CHAT_KIND: u64 = 9;

/// Its own storage root and its own in-memory secrets. Dropping it closes the runtime before its files are deleted, also
/// when a test fails; that needs a multi-thread Tokio runtime.
pub struct Client {
    relay: String,
    secrets: MemorySecretStore,
    owner: AppRuntime,
    account: Option<String>,
    app_data: TempDir,
}

impl Client {
    /// Open and started, without an account.
    pub async fn start(relay: &TestRelay) -> Self {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let secrets = MemorySecretStore::default();
        let config = testing::config(vec![relay.url().to_owned()], secrets.clone());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        let client = Self {
            relay: relay.url().to_owned(),
            secrets,
            owner,
            account: None,
            app_data,
        };
        client.owner.start().await.expect("start the runtime");
        client
    }

    /// The same with a new account that others can invite.
    pub async fn with_account(relay: &TestRelay) -> Self {
        let mut client = Self::start(relay).await;
        client.create_account().await;
        client
    }

    /// Creates a synthetic account and waits until its relay lists and first key package are published: an account that
    /// is only locally ready cannot be invited.
    pub async fn create_account(&mut self) {
        let created = self
            .lease()
            .runtime
            .create_identity_local_ready(self.setup_request())
            .await
            .expect("create an account");
        let account = created.account.account_id_hex;
        self.account = Some(account.clone());
        until_true("the account is published", &self.wake(), || {
            let readiness = self.lease().runtime.account_setup_readiness(&account);
            match readiness.expect("read the readiness") {
                AccountSetupReadiness::NetworkReady => true,
                AccountSetupReadiness::RecoveryRequired => panic!("publishing the account failed"),
                _ => false,
            }
        })
        .await;
    }

    /// Every relay list names the local relay: an empty bootstrap list does not mean offline.
    pub fn setup_request(&self) -> AccountSetupRequest {
        let relays = ids::endpoints(std::slice::from_ref(&self.relay));
        AccountSetupRequest {
            default_relays: relays.clone(),
            bootstrap_relays: relays.clone(),
            inbox_relays: relays,
            discovery_relays: self.lease().app.discovery_indexer_relays(),
            publish_missing_relay_lists: true,
            publish_initial_key_package: true,
            ..AccountSetupRequest::default()
        }
    }

    /// The account's id in hex.
    pub fn account(&self) -> &str {
        self.account.as_deref().expect("the client has an account")
    }

    /// The app's data directory, deleted with the client.
    pub fn app_data(&self) -> &Path {
        self.app_data.path()
    }

    /// The client's secrets as they are now, in a store of their own: with a copy of [`Client::app_data`], what another
    /// installation starts from.
    pub fn secrets(&self) -> MemorySecretStore {
        self.secrets.copy()
    }

    /// Wakes a wait on each of this client's MDK events.
    pub fn wake(&self) -> Wake {
        Wake::default().app(self)
    }

    pub fn owner(&self) -> &AppRuntime {
        &self.owner
    }

    /// The running `marmot-app`. Do not keep it across `close_and_reopen` or a suspension.
    pub fn lease(&self) -> RuntimeLease<OpenRuntime> {
        self.owner.lease().expect("the runtime is running")
    }

    /// What another process over the same files and secrets opens with, such as a notification wake.
    pub fn config(&self) -> pc_marmot::runtime::RuntimeConfig {
        testing::config(vec![self.relay.clone()], self.secrets.clone())
    }

    /// Ends the process, as far as MDK can tell, and starts another one over the same files and secrets.
    pub async fn close_and_reopen(&mut self) {
        self.owner.shut_down().await;
        let config = testing::config(vec![self.relay.clone()], self.secrets.clone());
        let host = MarmotHost::new(Some(self.app_data.path().to_owned()), config);
        self.owner = RuntimeOwner::new(host);
        self.owner.start().await.expect("start the runtime again");
    }

    /// Creates a group with every one of `members`, who still have to accept.
    pub async fn create_group(&self, name: &str, members: &[&Client]) -> GroupId {
        let members: Vec<String> = members
            .iter()
            .map(|member| member.account().to_owned())
            .collect();
        self.lease()
            .runtime
            .create_group(self.account(), name, &members, None)
            .await
            .expect("create a group")
            .operation
            .expect("every member can be invited")
    }

    /// Waits for the invitation and accepts it.
    pub async fn accept_invite(&self, group: &GroupId) {
        until_true("the invitation arrives", &self.wake(), || {
            self.chat(group).is_some()
        })
        .await;
        let accepted = timeout(STAGE_DEADLINE, async {
            loop {
                let lease = self.lease();
                match lease
                    .runtime
                    .accept_group_invite(self.account(), group)
                    .await
                {
                    // A sync holds the client, and refused before it changed anything.
                    Err(AppError::AccountWorkerBusy) => {}
                    accepted => return accepted,
                }
                drop(lease);
                tokio::time::sleep(super::POLL_INTERVAL).await;
            }
        });
        accepted
            .await
            .expect("the invitation is accepted in time")
            .expect("accept the invitation");
    }

    /// The chat's row in the list, archived or not.
    pub fn chat(&self, group: &GroupId) -> Option<ChatListRow> {
        let group = hex::encode(group.as_slice());
        self.chats()
            .into_iter()
            .find(|row| row.group_id_hex == group)
    }

    pub fn chats(&self) -> Vec<ChatListRow> {
        self.lease()
            .runtime
            .chat_list(self.account(), true)
            .expect("read the chat list")
    }

    /// Returns when MDK has accepted the text, which does not mean that anyone received it.
    pub async fn send(&self, group: &GroupId, text: &str) {
        self.lease()
            .runtime
            .send_message(self.account(), group, text.as_bytes().to_vec())
            .await
            .expect("send a message");
    }

    /// The decrypted text messages of a group that are stored here, sent and received.
    pub fn messages(&self, group: &GroupId) -> Vec<AppMessageRecord> {
        let query = AppMessageQuery {
            group_id_hex: Some(hex::encode(group.as_slice())),
            kinds: Some(vec![CHAT_KIND]),
            limit: None,
        };
        self.lease()
            .runtime
            .messages_with_query(self.account(), query)
            .expect("read the messages")
    }

    /// The messages of `sender` with this text.
    pub fn messages_from(
        &self,
        sender: &Client,
        group: &GroupId,
        text: &str,
    ) -> Vec<AppMessageRecord> {
        let mut messages = self.messages(group);
        messages.retain(|message| message.sender == sender.account() && message.plaintext == text);
        messages
    }

    /// Waits for `sender`'s message, which must have arrived once. Gives its id.
    pub async fn receive(&self, sender: &Client, group: &GroupId, text: &str) -> String {
        until_true("the message arrives", &self.wake(), || {
            !self.messages_from(sender, group, text).is_empty()
        })
        .await;
        let mut messages = self.messages_from(sender, group, text);
        assert_eq!(messages.len(), 1, "a message is stored once");
        messages.remove(0).message_id_hex
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        let owner = self.owner.clone();
        block_in_place(|| {
            // A close that hangs must not hide why the test failed.
            let _ = Handle::current().block_on(timeout(STAGE_DEADLINE, owner.shut_down()));
        });
    }
}
