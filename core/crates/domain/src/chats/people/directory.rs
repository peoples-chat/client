// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Recipients/RecipientDirectory.swift, RecipientCandidate.swift,
// RecipientQueryModel.swift (those followed first) and SharedGroupsProjection.swift
//! The people the active account has chats with, those it follows, and the chats shared with one of them. Read again
//! each time: MDK is the only place that keeps it.

use std::collections::{HashMap, HashSet};

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use super::{
    address::{group_name, hex32, image_url},
    types::{CachedIdentity, cached_identities},
};
use crate::{
    accounts::UserProfile,
    error::CommandError,
    ids::group_id_from_hex,
    ipc::{redact, saturating_u32},
    runtime::OpenRuntime,
};

/// A chat and who is in it.
#[derive(Clone, PartialEq, Eq)]
pub struct GroupSnapshot {
    group_id_hex: String,
    /// None: the group has no name of its own. A row's title is not one: a direct chat's is the other person's name.
    name: Option<String>,
    title: Option<String>,
    avatar_url: Option<String>,
    image_hash_hex: Option<String>,
    is_archived: bool,
    is_self_member: bool,
    pending_confirmation: bool,
    is_group: bool,
    last_activity_at: u64,
    member_ids_hex: Vec<String>,
    admin_ids_hex: Vec<String>,
    last_sender_id_hex: Option<String>,
}
redact!(GroupSnapshot);

#[derive(Clone, Default)]
struct Members {
    ids: Vec<String>,
    admins: Vec<String>,
}

impl GroupSnapshot {
    fn new(row: app::ChatListRow, members: Members) -> Self {
        // Nothing is fetched for an invitation that was not accepted.
        let pending = row.pending_confirmation;
        let avatar_url = row.avatar_url.filter(|_| !pending);
        let avatar = row.avatar.filter(|_| !pending);
        let name = group_name(&row.group_name);
        Self {
            title: name.clone().or_else(|| group_name(&row.title)),
            name,
            avatar_url: avatar_url.as_deref().and_then(image_url).map(Into::into),
            image_hash_hex: avatar.map(|avatar| avatar.image_hash_hex),
            is_archived: row.archived,
            is_self_member: row.self_membership == app::SelfMembership::Member,
            pending_confirmation: pending,
            is_group: row.conversation_kind == app::ChatConversationKind::Group,
            last_activity_at: row
                .last_message
                .as_ref()
                .map_or(row.updated_at, |message| message.timeline_at),
            last_sender_id_hex: row.last_message.map(|message| message.sender),
            group_id_hex: row.group_id_hex,
            member_ids_hex: members.ids,
            admin_ids_hex: members.admins,
        }
    }

    fn members(&self) -> HashSet<String> {
        self.member_ids_hex
            .iter()
            .map(|id| id.to_lowercase())
            .collect()
    }

    /// Only the two of them.
    fn is_between(&self, one: &str, other: &str) -> bool {
        self.member_ids_hex.len() == 2
            && self.members() == HashSet::from([one.to_lowercase(), other.to_lowercase()])
    }

    /// An open chat of two without a name, the only kind that tapping a person may open again.
    fn is_direct_chat(&self, target: &str, me: &str) -> bool {
        !self.is_group && self.name.is_none() && self.is_self_member && self.is_between(target, me)
    }
}

/// Somebody the account has a chat with.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct KnownPerson {
    pub account_id_hex: String,
    pub npub: String,
    /// The latest activity in any chat with them, in Unix seconds. The list is in this order.
    #[specta(type = u32)]
    pub last_activity_at: u64,
    /// The latest open chat of two without a name.
    pub direct_chat_group_id_hex: Option<String>,
    pub shared_chat_count: u32,
    /// The name to show them under (`types::shown_name`), after the account's own name for them.
    pub display_name: Option<String>,
    pub profile: Option<UserProfile>,
    /// The profile's picture, when its address may be fetched from.
    pub picture_url: Option<String>,
}
redact!(KnownPerson);

/// Somebody a picker lists before anything is typed: of the account's chats, or followed by it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    /// Of somebody followed with whom there is no chat: no activity, no chat, and what this device knows of them.
    pub person: KnownPerson,
    /// Whether the account follows them, as last known here.
    pub followed: bool,
}
redact!(Contact);

/// A chat with somebody.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SharedGroup {
    pub group_id_hex: String,
    /// None: there is nothing to call it by but its id.
    pub title: Option<String>,
    pub avatar_url: Option<String>,
    pub image_hash_hex: Option<String>,
    pub member_count: u32,
    pub is_direct_message: bool,
}
redact!(SharedGroup);

impl SharedGroup {
    fn new(snapshot: &GroupSnapshot, is_direct_message: bool) -> Self {
        Self {
            group_id_hex: snapshot.group_id_hex.clone(),
            title: snapshot.title.clone(),
            avatar_url: snapshot.avatar_url.clone(),
            image_hash_hex: snapshot.image_hash_hex.clone(),
            member_count: saturating_u32(snapshot.member_ids_hex.len()),
            is_direct_message,
        }
    }
}

/// An existing chat of two, also one with a name.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationChoice {
    pub group_id_hex: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub image_hash_hex: Option<String>,
    pub is_archived: bool,
    #[specta(type = u32)]
    pub last_activity_at: u64,
    pub pending_confirmation: bool,
}
redact!(ConversationChoice);

/// The account's chats as they concern one person, the latest activity first.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupsWithPerson {
    /// Those both are in.
    pub shared: Vec<SharedGroup>,
    /// Named groups the account administers that the person is not in. MDK still decides about the invitation.
    pub addable: Vec<SharedGroup>,
    /// What to offer before a new chat is started.
    pub conversations: Vec<ConversationChoice>,
    /// The chat a tap on the person may open again.
    pub direct_chat_group_id_hex: Option<String>,
}
redact!(GroupsWithPerson);

/// Every chat of the account, with its members.
pub async fn snapshots(
    runtime: &app::MarmotAppRuntime,
    account_ref: &str,
) -> Result<Vec<GroupSnapshot>, CommandError> {
    let (native, account) = (runtime.clone(), account_ref.to_owned());
    let rows = blocking(move || Ok(native.chat_list(&account, true)?)).await?;
    let mut members = HashMap::new();
    for page in rows.chunks(app::MAX_GROUP_MEMBER_IDS_PAGE_SIZE) {
        let ids: Vec<&str> = page.iter().map(|row| row.group_id_hex.as_str()).collect();
        match members_of(runtime, account_ref, &ids).await {
            Ok(found) => members.extend(found),
            // A page is read whole or not at all. One bad group must not hide the people of the others.
            Err(_) => {
                for id in ids {
                    if let Ok(found) = members_of(runtime, account_ref, &[id]).await {
                        members.extend(found);
                    }
                }
            }
        }
    }
    Ok(rows
        .into_iter()
        .map(|row| {
            let members = members.remove(&row.group_id_hex).unwrap_or_default();
            GroupSnapshot::new(row, members)
        })
        .collect())
}

async fn members_of(
    runtime: &app::MarmotAppRuntime,
    account_ref: &str,
    ids: &[&str],
) -> Result<HashMap<String, Members>, CommandError> {
    let groups = ids
        .iter()
        .map(|id| group_id_from_hex(id))
        .collect::<Result<Vec<_>, _>>()?;
    let rows = runtime.group_member_ids_page(account_ref, &groups).await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let members = Members {
                ids: row.member_ids_hex,
                admins: row.admin_ids_hex,
            };
            (row.group_id_hex, members)
        })
        .collect())
}

/// Runs a read of MDK's database off the async threads.
pub async fn blocking<T: Send + 'static>(
    read: impl FnOnce() -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError> {
    tokio::task::spawn_blocking(read)
        .await
        .map_err(|_| CommandError::Runtime {
            details: "a directory read stopped".to_owned(),
        })?
}

/// The people in the chats, with what the directory knows of them.
pub async fn known_people(
    open: &OpenRuntime,
    account_ref: &str,
    me: &str,
) -> Result<Vec<KnownPerson>, CommandError> {
    let mut people = people_in(&snapshots(&open.runtime, account_ref).await?, me);
    let app = open.app.clone();
    blocking(move || {
        for page in people.chunks_mut(app::MAX_CACHED_IDENTITY_PAGE_SIZE) {
            let ids: Vec<String> = page.iter().map(|p| p.account_id_hex.clone()).collect();
            for (person, known) in page.iter_mut().zip(cached_identities(&app, &ids)?) {
                person.display_name = known.resolved_name;
                person.profile = known.profile;
                person.picture_url = known.picture_url;
            }
        }
        Ok(people)
    })
    .await
}

/// Whom a picker lists before anything is typed, in its order: those the account follows first, of the chats by their
/// latest activity and then the others by name; after them everybody else of the chats, by their latest activity.
/// Follows that cannot be read leave the people of the chats.
pub async fn contacts(
    open: &OpenRuntime,
    account_ref: &str,
    me: &str,
) -> Result<Vec<Contact>, CommandError> {
    let known = known_people(open, account_ref, me).await?;
    let (native, app, account) = (
        open.runtime.clone(),
        open.app.clone(),
        account_ref.to_owned(),
    );
    blocking(move || {
        let follows = native.account_follows(&account).unwrap_or_default();
        let followed: HashSet<String> = follows.iter().filter_map(|id| hex32(id)).collect();
        let in_chats: HashSet<&str> = known.iter().map(|p| p.account_id_hex.as_str()).collect();
        let mut missing: Vec<String> = followed
            .iter()
            .filter(|id| !in_chats.contains(id.as_str()))
            .cloned()
            .collect();
        missing.sort();
        let mut others = Vec::new();
        for page in missing.chunks(app::MAX_CACHED_IDENTITY_PAGE_SIZE) {
            // A page that cannot be read leaves its people without a name.
            let mut identities = cached_identities(&app, page)
                .unwrap_or_default()
                .into_iter();
            others.extend(
                page.iter()
                    .filter_map(|id| followed_only(id, identities.next())),
            );
        }
        Ok(contacts_first(known, &followed, others))
    })
    .await
}

/// Somebody followed with whom there is no chat, as far as this device knows them. None: their id is no key.
fn followed_only(account_id_hex: &str, identity: Option<CachedIdentity>) -> Option<KnownPerson> {
    let npub = app::npub_for_account_id(account_id_hex).ok()?;
    let (display_name, profile, picture_url) = identity.map_or((None, None, None), |known| {
        (known.resolved_name, known.profile, known.picture_url)
    });
    Some(KnownPerson {
        account_id_hex: account_id_hex.to_owned(),
        npub,
        last_activity_at: 0,
        direct_chat_group_id_hex: None,
        shared_chat_count: 0,
        display_name,
        profile,
        picture_url,
    })
}

/// `known` are the people of the chats, the latest first, and `others` those followed with whom there is no chat.
fn contacts_first(
    known: Vec<KnownPerson>,
    followed: &HashSet<String>,
    mut others: Vec<KnownPerson>,
) -> Vec<Contact> {
    others.sort_by(by_name);
    let (first, rest): (Vec<_>, Vec<_>) = known
        .into_iter()
        .partition(|person| followed.contains(&person.account_id_hex));
    let contact = |followed| move |person| Contact { person, followed };
    let followed = first.into_iter().chain(others).map(contact(true));
    followed
        .chain(rest.into_iter().map(contact(false)))
        .collect()
}

/// By name, whatever its case; who has none last, in the order of their keys.
fn by_name(a: &KnownPerson, b: &KnownPerson) -> std::cmp::Ordering {
    let keys = || a.account_id_hex.cmp(&b.account_id_hex);
    match (&a.display_name, &b.display_name) {
        (Some(first), Some(second)) => first
            .to_lowercase()
            .cmp(&second.to_lowercase())
            .then_with(|| first.cmp(second))
            .then_with(keys),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => keys(),
    }
}

/// Everybody in the chats and who wrote last, by the latest chat they are in.
fn people_in(snapshots: &[GroupSnapshot], me: &str) -> Vec<KnownPerson> {
    let me = me.to_lowercase();
    let mut recent: Vec<&GroupSnapshot> = snapshots.iter().collect();
    recent.sort_by_key(|snapshot| std::cmp::Reverse(snapshot.last_activity_at));
    let mut people: Vec<KnownPerson> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    for snapshot in recent {
        let mut seen = HashSet::new();
        let named = snapshot
            .member_ids_hex
            .iter()
            .chain(&snapshot.last_sender_id_hex);
        for id in named.filter_map(|id| hex32(id)) {
            if id == me || !seen.insert(id.clone()) {
                continue;
            }
            let place = match places.get(&id) {
                Some(place) => *place,
                None => {
                    let Ok(npub) = app::npub_for_account_id(&id) else {
                        continue;
                    };
                    people.push(KnownPerson {
                        account_id_hex: id.clone(),
                        npub,
                        last_activity_at: snapshot.last_activity_at,
                        direct_chat_group_id_hex: None,
                        shared_chat_count: 0,
                        display_name: None,
                        profile: None,
                        picture_url: None,
                    });
                    places.insert(id.clone(), people.len() - 1);
                    people.len() - 1
                }
            };
            let person = &mut people[place];
            person.shared_chat_count += 1;
            if person.direct_chat_group_id_hex.is_none() && snapshot.is_direct_chat(&id, &me) {
                person.direct_chat_group_id_hex = Some(snapshot.group_id_hex.clone());
            }
        }
    }
    people
}

pub fn groups_with(snapshots: &[GroupSnapshot], target: &str, me: &str) -> GroupsWithPerson {
    let (target, me) = (target.to_lowercase(), me.to_lowercase());
    let mut found = GroupsWithPerson::default();
    if target == me {
        return found;
    }
    let mut recent: Vec<&GroupSnapshot> = snapshots
        .iter()
        .filter(|snapshot| snapshot.is_self_member)
        .collect();
    recent.sort_by(|a, b| {
        b.last_activity_at
            .cmp(&a.last_activity_at)
            .then_with(|| a.group_id_hex.cmp(&b.group_id_hex))
    });
    for snapshot in recent {
        let members = snapshot.members();
        let joined = !snapshot.pending_confirmation && members.contains(&me);
        let unnamed = snapshot.name.is_none();
        if joined && snapshot.member_ids_hex.len() >= 2 && members.contains(&target) {
            let direct = unnamed && snapshot.member_ids_hex.len() == 2;
            found.shared.push(SharedGroup::new(snapshot, direct));
        }
        let mut admins = snapshot.admin_ids_hex.iter();
        let administers = admins.any(|id| id.to_lowercase() == me);
        if joined && administers && !unnamed && !members.contains(&target) {
            found.addable.push(SharedGroup::new(snapshot, false));
        }
        if snapshot.is_between(&target, &me) {
            found.conversations.push(ConversationChoice {
                group_id_hex: snapshot.group_id_hex.clone(),
                name: snapshot.name.clone(),
                avatar_url: snapshot.avatar_url.clone(),
                image_hash_hex: snapshot.image_hash_hex.clone(),
                is_archived: snapshot.is_archived,
                last_activity_at: snapshot.last_activity_at,
                pending_confirmation: snapshot.pending_confirmation,
            });
        }
        if found.direct_chat_group_id_hex.is_none() && snapshot.is_direct_chat(&target, &me) {
            found.direct_chat_group_id_hex = Some(snapshot.group_id_hex.clone());
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn person(id: &str, name: Option<&str>) -> KnownPerson {
        KnownPerson {
            account_id_hex: id.to_owned(),
            npub: format!("npub-of-{id}"),
            last_activity_at: 0,
            direct_chat_group_id_hex: None,
            shared_chat_count: 0,
            display_name: name.map(str::to_owned),
            profile: None,
            picture_url: None,
        }
    }

    /// A picker's order before anything is typed (White Noise: RecipientQueryModel).
    #[test]
    fn those_followed_come_first_of_the_chats_as_they_are_then_the_others_by_name() {
        // Nobody followed, or follows that cannot be read: the chats' people as they are.
        let chats = vec![person("c1", Some("Zoe")), person("c2", None)];
        let as_they_are = contacts_first(chats, &HashSet::new(), Vec::new());
        let ids: Vec<&str> = as_they_are
            .iter()
            .map(|contact| contact.person.account_id_hex.as_str())
            .collect();
        assert_eq!(ids, ["c1", "c2"]);

        // The chats' order is their latest activity: it is kept, among the followed and among the rest.
        let known = vec![
            person("c1", Some("Zoe")),
            person("c2", None),
            person("c3", Some("Ann")),
        ];
        let others = vec![
            person("f4", None),
            person("f3", Some("bo")),
            person("f2", None),
            person("f1", Some("Åse")),
            person("f5", Some("Bo")),
            person("f6", Some("anna")),
        ];
        let followed: HashSet<String> = ["c3", "c1", "f1", "f2", "f3", "f4", "f5", "f6"]
            .map(str::to_owned)
            .into();
        let listed = contacts_first(known, &followed, others);
        let order: Vec<(&str, bool)> = listed
            .iter()
            .map(|contact| (contact.person.account_id_hex.as_str(), contact.followed))
            .collect();
        assert_eq!(
            order,
            [
                ("c1", true),
                ("c3", true),
                // By name, whatever its case; the same name in two cases by its letters, then by key.
                ("f6", true),
                ("f5", true),
                ("f3", true),
                ("f1", true),
                // Who has no name, by key.
                ("f2", true),
                ("f4", true),
                ("c2", false),
            ]
        );
    }

    // The first multiples of the curve's generator.
    const ME: &str = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    const BO: &str = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
    const CLEO: &str = "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9";

    fn chat(id: &str, name: Option<&str>, at: u64, members: &[&str]) -> GroupSnapshot {
        GroupSnapshot {
            group_id_hex: id.to_owned(),
            name: name.map(str::to_owned),
            title: name.map(str::to_owned),
            avatar_url: None,
            image_hash_hex: None,
            is_archived: false,
            is_self_member: true,
            pending_confirmation: false,
            is_group: false,
            last_activity_at: at,
            member_ids_hex: members.iter().map(|id| (*id).to_owned()).collect(),
            admin_ids_hex: vec![ME.to_uppercase()],
            last_sender_id_hex: None,
        }
    }

    fn ids(groups: &[SharedGroup]) -> Vec<&str> {
        groups
            .iter()
            .map(|group| group.group_id_hex.as_str())
            .collect()
    }

    #[test]
    fn people_are_listed_by_the_latest_chat_they_are_in() {
        let mut left = chat("left", Some("Left"), 40, &[ME]);
        left.last_sender_id_hex = Some(CLEO.into());
        let people = people_in(
            &[
                chat("direct", None, 10, &[ME, BO]),
                chat(
                    "group",
                    Some("Club"),
                    30,
                    &[ME, &BO.to_uppercase(), BO, CLEO],
                ),
                left,
                chat("older", None, 5, &[BO, ME]),
                chat("odd", None, 50, &["not-an-id", &"ff".repeat(31)]),
            ],
            &ME.to_uppercase(),
        );
        let seen: Vec<_> = people
            .iter()
            .map(|p| {
                (
                    p.account_id_hex.as_str(),
                    p.last_activity_at,
                    p.shared_chat_count,
                )
            })
            .collect();
        assert_eq!(seen, [(CLEO, 40, 2), (BO, 30, 3)]);
        assert_eq!(
            people[1].direct_chat_group_id_hex.as_deref(),
            Some("direct")
        );
        assert_eq!(people[0].direct_chat_group_id_hex, None);
        assert!(people[0].npub.starts_with("npub1"));
    }

    #[test]
    fn only_an_open_unnamed_chat_of_two_is_opened_again() {
        let direct = chat("d", None, 1, &[ME, BO]);
        assert!(direct.is_direct_chat(&BO.to_uppercase(), ME));
        let mut left = direct.clone();
        left.is_self_member = false;
        let mut group = direct.clone();
        group.is_group = true;
        for other in [
            left,
            group,
            chat("n", Some("Us"), 1, &[ME, BO]),
            chat("three", None, 1, &[ME, BO, CLEO]),
            chat("alone", None, 1, &[ME]),
            chat("other", None, 1, &[ME, CLEO]),
        ] {
            assert!(!other.is_direct_chat(BO, ME), "{}", other.group_id_hex);
        }
    }

    #[test]
    fn shared_addable_and_direct_chats_are_told_apart() {
        let mut invited = chat("invited", Some("New"), 90, &[ME, BO]);
        invited.pending_confirmation = true;
        let mut left = chat("left", Some("Left"), 80, &[ME, BO]);
        left.is_self_member = false;
        let mut member = chat("member", Some("Not mine"), 70, &[ME, CLEO]);
        member.admin_ids_hex = vec![CLEO.into()];
        let found = groups_with(
            &[
                chat("direct", None, 10, &[ME, BO]),
                chat("us", Some("Us"), 20, &[ME, BO]),
                chat("club", Some("Club"), 30, &[ME, BO, CLEO]),
                chat("mine", Some("Mine"), 40, &[ME, CLEO]),
                chat("unnamed", None, 50, &[ME, CLEO]),
                invited,
                left,
                member,
            ],
            BO,
            ME,
        );
        assert_eq!(ids(&found.shared), ["club", "us", "direct"]);
        let direct: Vec<bool> = found.shared.iter().map(|g| g.is_direct_message).collect();
        assert_eq!(direct, [false, false, true]);
        assert_eq!(ids(&found.addable), ["mine"]);
        let choices: Vec<_> = found
            .conversations
            .iter()
            .map(|c| (c.group_id_hex.as_str(), c.pending_confirmation))
            .collect();
        assert_eq!(
            choices,
            [("invited", true), ("us", false), ("direct", false)]
        );
        assert_eq!(found.direct_chat_group_id_hex.as_deref(), Some("direct"));
        let with_me = groups_with(&[chat("d", None, 1, &[ME, BO])], ME, ME);
        assert_eq!(with_me, GroupsWithPerson::default());
    }

    #[test]
    fn a_row_gives_no_picture_for_an_invitation() {
        let mut row = crate::chats::list::presented_row("ab").row;
        row.group_name = " ".into();
        row.title = "Bo".into();
        row.avatar_url = Some("https://cdn.example/a.png".into());
        row.pending_confirmation = false;
        let shown = GroupSnapshot::new(row.clone(), Members::default());
        assert_eq!(shown.name, None);
        assert_eq!(shown.title.as_deref(), Some("Bo"));
        assert!(shown.avatar_url.is_some() && shown.member_ids_hex.is_empty());
        row.avatar_url = Some("https://127.0.0.1/a.png".into());
        let unsafe_picture = GroupSnapshot::new(row.clone(), Members::default());
        assert_eq!(unsafe_picture.avatar_url, None);
        row.avatar_url = Some("https://cdn.example/a.png".into());
        row.pending_confirmation = true;
        let invited = GroupSnapshot::new(row, Members::default());
        assert_eq!(invited.avatar_url, None);
    }
}
