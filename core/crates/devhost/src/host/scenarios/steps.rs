// SPDX-License-Identifier: AGPL-3.0-only
//! What a person of a scenario does, each a command of their core as their page would call it, and each done when the
//! others' apps could know of it: a scenario's next step does not have to wait for the last.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::host::world::Person;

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

impl Person {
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
        let mut asked = json!({ "scopeId": self.scope()?, "groupIdHex": chat });
        if let (Some(asked), Value::Object(more)) = (asked.as_object_mut(), more) {
            asked.extend(more);
        }
        self.ask(command, asked).await
    }

    /// Starts a chat of two with `other`, who accepts it.
    pub(super) async fn chat_with(&self, other: &Person) -> Result<String, String> {
        let start = json!({
            "scopeId": self.scope()?,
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
            "scopeId": self.scope()?,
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
