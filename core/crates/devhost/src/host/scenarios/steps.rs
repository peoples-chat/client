// SPDX-License-Identifier: AGPL-3.0-only
//! What a person of a scenario does, each a command of their core as their page would call it, and each done when the
//! others' apps could know of it: a scenario's next step does not have to wait for the last.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tokio::sync::watch;

use crate::{Outbox, call, host::world::Person};

/// How long anything a person does may take to reach another person of the world.
const REACHED_WITHIN: Duration = Duration::from_secs(60);

/// What `asks` answers, once it answers something.
async fn until<T, Asked>(what: impl Fn() -> String, asks: impl Fn() -> Asked) -> Result<T, String>
where
    Asked: Future<Output = Option<T>>,
{
    let found = async {
        loop {
            if let Some(found) = asks().await {
                return found;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(REACHED_WITHIN, found)
        .await
        .map_err(|_| format!("{} did not happen in time", what()))
}

/// Waits until the clock shows another second. MDK orders chats and messages by the second they were sent in, and reads
/// the system's clock: two things of a scenario that the page must show in an order are in seconds of their own.
pub(super) async fn a_second_later() {
    let into_the_second = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |now| now.subsec_millis());
    let left = 1_000_u64.saturating_sub(into_the_second.into());
    tokio::time::sleep(Duration::from_millis(left + 20)).await;
}

/// A person's calls as their app tells of them.
pub(super) struct Calls(watch::Receiver<Value>);

impl Calls {
    /// The first of the person's calls that is as `wanted`, once there is one.
    pub(super) async fn until(
        &self,
        what: &str,
        wanted: impl Fn(&Value) -> bool,
    ) -> Result<Value, String> {
        let mut lists = self.0.clone();
        let found = async {
            loop {
                let calls = lists.borrow_and_update()["calls"].clone();
                let found = calls
                    .as_array()
                    .and_then(|calls| calls.iter().find(|call| wanted(call)));
                if let Some(call) = found {
                    return Ok(call.clone());
                }
                if lists.changed().await.is_err() {
                    return Err(format!("{what}: the calls are followed no more"));
                }
            }
        };
        tokio::time::timeout(REACHED_WITHIN, found)
            .await
            .map_err(|_| format!("{what} did not happen in time"))?
    }
}

impl Person {
    /// The person's calls from now on. Their app is told that each list was handled, as a page tells it: the next
    /// comes only then.
    pub(super) async fn follows_calls(&self) -> Result<Calls, String> {
        let (lists, calls) = watch::channel(Value::Null);
        let core = self.core.clone();
        let outbox = Outbox::new(move |_, message| {
            let handled = json!({ "subId": message["subId"] });
            let nobody = Outbox::new(|_, _| false);
            if let Some(acknowledged) = call(&core, "ack_subscription", handled, &nobody) {
                tokio::spawn(acknowledged);
            }
            lists.send(message["data"].clone()).is_ok()
        });
        let asked = json!({ "scopeId": self.scope().await?, "channel": "calls" });
        let opened = call(&self.core, "open_call_changes", asked, &outbox)
            .ok_or("no command open_call_changes")?
            .await
            .map_err(|refused| format!("{}'s calls were not opened: {refused}", self.name))?;
        // What was there when it was opened comes with the answer, not as a message.
        let _ = opened;
        Ok(Calls(calls))
    }

    /// The person's chat of two with `other`.
    pub(super) async fn chat_of_two_with(&self, other: &Person) -> Result<String, String> {
        let peer = &other.account()?["accountIdHex"];
        let query = json!({ "view": "chats", "filter": [] });
        let asked = json!({ "scopeId": self.scope().await?, "query": query });
        let ids = self.ask("chat_list_ids", asked).await?;
        for id in ids.as_array().into_iter().flatten() {
            let Some(id) = id.as_str() else { continue };
            let row = self
                .in_chat(id, "presented_chat_list_row", json!({}))
                .await?;
            if row["row"]["conversationKind"] == "direct" && &row["presentation"]["peerId"] == peer
            {
                return Ok(id.to_owned());
            }
        }
        Err(format!("{} has no chat with {}", self.name, other.name))
    }

    /// The person's profile ID, as others name them.
    pub(super) fn npub(&self) -> Result<&str, String> {
        self.account()?["npub"]
            .as_str()
            .ok_or_else(|| format!("{}'s account has no profile ID", self.name))
    }

    /// A command about one of the person's chats.
    pub(super) async fn in_chat(
        &self,
        chat: &str,
        command: &str,
        more: Value,
    ) -> Result<Value, String> {
        let mut asked = json!({ "scopeId": self.scope().await?, "groupIdHex": chat });
        if let (Some(asked), Value::Object(more)) = (asked.as_object_mut(), more) {
            asked.extend(more);
        }
        self.ask(command, asked).await
    }

    /// Starts a chat of two with `other`, who accepts it.
    pub(super) async fn chat_with(&self, other: &Person) -> Result<String, String> {
        let start = json!({
            "scopeId": self.scope().await?,
            "memberRef": other.npub()?,
            "disappearingMessageSecs": 0,
        });
        let chat = self.ask("start_direct_conversation", start).await?;
        let chat = chat.as_str().ok_or("a chat has an id")?.to_owned();
        other.accept(&chat).await?;
        // Each has the chat under the other's name, as their chat list would see to: a chat of two whose other
        // person the app has no profile of gets that profile fetched by the page that lists it
        // (src/features/chats/peerProfiles.ts).
        for (one, named) in [(self, other), (other, self)] {
            let asked = json!({ "memberRef": named.npub()? });
            one.ask("refresh_profile", asked).await?;
            one.knows_as(&chat, &named.name).await?;
        }
        Ok(chat)
    }

    /// Makes a group with `members`, who are invited and have not answered.
    pub(super) async fn group(&self, name: &str, members: &[&Person]) -> Result<String, String> {
        let members = members
            .iter()
            .map(|member| member.npub())
            .collect::<Result<Vec<_>, _>>()?;
        let create = json!({
            "scopeId": self.scope().await?,
            "name": name,
            "memberRefs": members,
            "options": { "description": null, "initialImage": null, "disappearingMessageSecs": 0 },
        });
        let made = self.ask("create_group", create).await?;
        made["created"]["groupIdHex"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| format!("{} could not make the group {name}: {made}", self.name))
    }

    /// The chat as the person's chat list has it, once it is there.
    pub(super) async fn invited(&self, chat: &str) -> Result<Value, String> {
        until(
            || format!("{}'s invitation", self.name),
            || async {
                let row = self
                    .in_chat(chat, "presented_chat_list_row", json!({}))
                    .await;
                row.ok().filter(|row| !row.is_null())
            },
        )
        .await
    }

    /// Accepts the invitation to a chat, once it is there.
    pub(super) async fn accept(&self, chat: &str) -> Result<(), String> {
        until(
            || format!("{} accepting an invitation", self.name),
            || async {
                self.in_chat(chat, "accept_group_invite", json!({}))
                    .await
                    .ok()
            },
        )
        .await
        .map(|_| ())
    }

    /// Sends a text to a chat.
    pub(super) async fn say(&self, chat: &str, text: &str) -> Result<(), String> {
        let sent =
            json!({ "text": text, "tags": [], "clientToken": format!("{}: {text}", self.name) });
        self.in_chat(chat, "send_text_with_client_token", sent)
            .await
            .map(|_| ())
    }

    /// The chat's row, once its latest message is that text.
    pub(super) async fn hears(&self, chat: &str, text: &str) -> Result<Value, String> {
        until(
            || format!("{} hearing \"{text}\"", self.name),
            || async {
                let row = self
                    .in_chat(chat, "presented_chat_list_row", json!({}))
                    .await;
                row.ok()
                    .filter(|row| row["row"]["lastMessage"]["plaintext"] == text)
            },
        )
        .await
    }

    /// Leaves a group, and waits until somebody who manages it has let the person go: until then the group is one of
    /// the person's chats, with a leave under way.
    pub(super) async fn leaves(&self, chat: &str) -> Result<(), String> {
        self.in_chat(chat, "leave_group", json!({})).await?;
        until(
            || format!("{} leaving a group", self.name),
            || async {
                let row = self
                    .in_chat(chat, "presented_chat_list_row", json!({}))
                    .await;
                row.ok().filter(|row| {
                    let row = &row["row"];
                    row["selfMembership"] == "left"
                        && row["lastMessage"]["groupSystem"]["systemType"] == "member_left"
                })
            },
        )
        .await
        .map(|_| ())
    }

    /// Waits until the person's chat list calls a chat by that name.
    async fn knows_as(&self, chat: &str, title: &str) -> Result<(), String> {
        until(
            || format!("{} knowing a chat as {title}", self.name),
            || async {
                let row = self
                    .in_chat(chat, "presented_chat_list_row", json!({}))
                    .await;
                row.ok()
                    .filter(|row| row["presentation"]["title"]["text"] == title)
            },
        )
        .await
        .map(|_| ())
    }

    /// Reads a chat up to its latest message, once that is the text.
    pub(super) async fn reads(&self, chat: &str, text: &str) -> Result<(), String> {
        let row = self.hears(chat, text).await?;
        let read = json!({ "messageIdHex": row["row"]["lastMessage"]["messageIdHex"] });
        self.in_chat(chat, "mark_timeline_message_read", read)
            .await
            .map(|_| ())
    }
}
