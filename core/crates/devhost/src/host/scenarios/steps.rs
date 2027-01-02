// SPDX-License-Identifier: AGPL-3.0-only
//! What a person of a scenario does, each a command of their core as their page would call it, and each done when the
//! others' apps could know of it: a scenario's next step does not have to wait for the last.

use std::{
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, json};
use tokio::sync::watch;

use crate::{
    Outbox, call,
    host::{reach, scenarios::LEFT_OUT, world::Person},
};

/// How long anything a person does may take to reach another person of the world.
const REACHED_WITHIN: Duration = Duration::from_secs(60);

/// How long a chat that a test names may take to be in a person's list.
const FOUND_WITHIN: Duration = Duration::from_secs(10);

/// Whether everybody who was asked for is in a group, by what MDK said of each of them, in the order of the request.
/// The failure begins with `LEFT_OUT` when it is one that another try can mend.
fn everybody_in<'a>(
    outcomes: &Value,
    members: impl Iterator<Item = &'a str>,
) -> Result<(), String> {
    let outcomes = outcomes.as_array().map_or(&[][..], Vec::as_slice);
    for (at, member) in members.enumerate() {
        match outcomes
            .get(at)
            .and_then(|outcome| outcome["status"].as_str())
        {
            Some("selected") => {}
            Some("incomplete") => return Err(format!("{LEFT_OUT}MDK left {member} out")),
            why => {
                let why = why.unwrap_or("nothing said");
                return Err(format!("{member} could not be added ({why})"));
            }
        }
    }
    Ok(())
}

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
    /// Makes the person's account and a second one on the same device, in `other`'s name, and has the device open
    /// the person's. Nothing says which account a device opens that has remembered none but the order the core
    /// lists them in (`session/root/` in pc-domain), which is that of their keys: so the two are made, and when the
    /// wrong one leads, each publishes the other's name.
    pub(super) async fn sign_up_beside(&mut self, other: &str) -> Result<(), String> {
        let name = self.name.clone();
        self.sign_up().await?;
        let first = self.account()?.clone();
        other.clone_into(&mut self.name);
        let second = self.sign_up().await.map(|()| self.account().cloned());
        name.clone_into(&mut self.name);
        let second = second??;
        let listed = self.ask("list_accounts", json!({})).await?;
        if listed["accounts"][0]["accountIdHex"] == first["accountIdHex"] {
            self.uses(first);
            return Ok(());
        }
        // A profile replaces one of an earlier second only.
        a_second_later().await;
        for (account, name) in [(&second, name.as_str()), (&first, other)] {
            let named = json!({
                "accountRef": account["label"],
                "profile": {
                    "name": name, "displayName": name, "about": null, "picture": null, "banner": null,
                    "nip05": reach::address_of(name), "lud16": null,
                },
            });
            self.ask("publish_user_profile", named).await?;
        }
        self.uses(second);
        Ok(())
    }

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

    /// A command of the person's core for a test (server/controls.rs): in the person's own scope unless the arguments
    /// name one, and about the chat that the person's list calls `chat`, if one is named. Answers what the command
    /// answered or refused with.
    pub(crate) async fn does(
        &self,
        command: &str,
        arguments: Value,
        chat: Option<&str>,
    ) -> Result<Result<Value, Value>, String> {
        let mut arguments = match arguments {
            Value::Null => serde_json::Map::new(),
            Value::Object(arguments) => arguments,
            _ => return Err("a command's arguments are an object".to_owned()),
        };
        if !arguments.contains_key("scopeId") {
            arguments.insert("scopeId".to_owned(), self.scope().await?);
        }
        if let Some(title) = chat {
            let chat = self.chat_called(title).await?;
            arguments.insert("groupIdHex".to_owned(), chat.into());
        }
        let nobody = Outbox::new(|_, _| false);
        let waiting = call(&self.core, command, arguments.into(), &nobody)
            .ok_or_else(|| format!("no command {command}"))?;
        Ok(waiting.await)
    }

    /// The chat that the person's chat list has under that title: a group's name, or the other person's in a chat of
    /// two. It may be on its way to the person, so this waits a while for it.
    async fn chat_called(&self, title: &str) -> Result<String, String> {
        let mut has = Vec::new();
        let waited = tokio::time::Instant::now();
        loop {
            has.clear();
            for view in ["chats", "archived", "left"] {
                let query = json!({ "view": view, "filter": [] });
                let asked = json!({ "scopeId": self.scope().await?, "query": query });
                let ids = self.ask("chat_list_ids", asked).await?;
                for id in ids.as_array().into_iter().flatten() {
                    let Some(id) = id.as_str() else { continue };
                    let row = self
                        .in_chat(id, "presented_chat_list_row", json!({}))
                        .await?;
                    let called = row["presentation"]["title"]["text"].as_str();
                    if called == Some(title) {
                        return Ok(id.to_owned());
                    }
                    has.extend(called.map(str::to_owned));
                }
            }
            if waited.elapsed() > FOUND_WITHIN {
                has.sort();
                has.dedup();
                let name = &self.name;
                return Err(format!(
                    "{name} has no chat called \"{title}\"; {name} has: {}",
                    has.join(", ")
                ));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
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
    ///
    /// MDK makes a group without those whose relays did not answer its lookup in time, and says so only in what it
    /// answers (`MemberResolutionStatus::Incomplete`). The lookup has seconds to spare on a machine with nothing else
    /// to do and none on a loaded one. Such a group is not the scenario's, and inviting them again does not make it
    /// so: that is news in the chat to whoever was in it before, and moves the chat in their lists. The step fails
    /// with `LEFT_OUT`, and the world is begun again (`scenarios::begun_again`).
    pub(super) async fn group(&self, name: &str, members: &[&Person]) -> Result<String, String> {
        let refs = members
            .iter()
            .map(|member| member.npub())
            .collect::<Result<Vec<_>, _>>()?;
        let create = json!({
            "scopeId": self.scope().await?,
            "name": name,
            "memberRefs": refs,
            "options": { "description": null, "initialImage": null, "disappearingMessageSecs": 0 },
        });
        let made = self.ask("create_group", create).await?;
        let names = members.iter().map(|member| member.name.as_str());
        everybody_in(&made["memberOutcomes"], names)
            .map_err(|why| format!("{why}, when {} made the group {name}", self.name))?;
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
        // What the last try was refused with says why, when it never happens.
        let refused = Mutex::new(String::new());
        until(
            || {
                let why = refused.lock().map(|why| why.clone()).unwrap_or_default();
                format!("{} accepting an invitation ({why})", self.name)
            },
            || async {
                let accepted = self.in_chat(chat, "accept_group_invite", json!({})).await;
                accepted
                    .map_err(|why| refused.lock().map(|mut last| *last = why))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_group_is_the_scenario_s_only_with_everybody_who_was_asked_for() {
        let said = |statuses: &[&str]| {
            let outcomes: Vec<Value> = statuses
                .iter()
                .map(|status| json!({ "status": status }))
                .collect();
            everybody_in(&Value::Array(outcomes), ["Ben", "Carla"].into_iter())
        };
        assert_eq!(said(&["selected", "selected"]), Ok(()));
        // Their relays did not answer in time: another try can mend it.
        let left_out = said(&["selected", "incomplete"]).expect_err("somebody is missing");
        assert_eq!(left_out, format!("{LEFT_OUT}MDK left Carla out"));
        // Nothing mends these.
        for refused in [&["missingKeyPackage", "selected"][..], &["selected"], &[]] {
            let why = said(refused).expect_err("somebody is missing");
            assert!(!why.starts_with(LEFT_OUT), "{why}");
        }
    }
}
