// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/directory.rs, avatar.rs, and account.rs
// (follows, profile publication and pictures), and normalize_member_ref.
//! People: directory, profiles, follows, avatars. See docs/people.md.

use std::{collections::BTreeMap, sync::Arc};

use marmot_app::{AppError, AvatarAssetTarget, MarmotAppRuntime, UserSearchParams};

use crate::{
    Core,
    identity::profile_form,
    ids,
    people::{
        self,
        directory::blocking,
        followed::{Asked, Fetch, Followed},
        nicknames,
        nicknames::Nicknames,
        originals::OriginalPictures,
        picker::{self, Candidate, PickerSource, PickerTexts, Picking},
        search::{self, Aggregated, SearchAggregate, SearchItem, UserSearchSource},
    },
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::Opening,
};
pub use crate::{
    accounts::UserProfile,
    api::Sink,
    chats::list::AvatarAsset,
    error::CommandError,
    identity::profile_form::{ProfileCheck, ProfileDraft, ProfileField},
    ids::MemberRef,
    ipc::U64Text,
    people::nicknames::NicknameBook,
    people::originals::{Crop, CropOffset, OriginalPicture},
    people::picker::{
        Distinction, PeoplePicker, PickedPerson, PickerMode, PickerResolution, PickerShows,
        SearchProgress,
    },
    people::{
        CachedIdentity, Contact, FollowAvailabilityPage, FollowAvailabilityRefreshStatus,
        FollowState, GroupsWithPerson, KnownPerson, Nip05Verification, PersonProfile,
        RecipientResolution, UserSearchResult, UserSearchState,
    },
    session::settings::SettingsError,
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ people as people_api;
    /// The person named by a hex account id, an `npub` or an `nprofile`, alone or in a `nostr:` or `marmot://profile/` link.
    fn normalize_member_ref(core, member_ref: String) -> Result<MemberRef, CommandError>;

    /// Who is meant by what was typed into a search for people. Asks the domain of a Nostr address (NIP-05), so call it when
    /// the typing stops.
    async fn resolve_recipient(core, text: String) -> Result<RecipientResolution, CommandError>;

    /// Whether the Nostr address a profile declares is that person's. Asks the address's domain.
    async fn verify_nip05(core, declared_address: String, member_ref: String)
        -> Result<Nip05Verification, CommandError>;

    /// Opens a search for people by name. The search ends by itself; its subscription stays until it is closed.
    async fn open_user_search(core, scope_id: U64Text, query: String, channel: Sink<UserSearchState>)
        -> Result<OpenedSubscription<UserSearchState>, OpenError>;

    /// A picker of people: the account's people that the text matches, then those a search finds when the typing
    /// stops; or the one person a key, a link or an address names. `excluded` are never offered. Reads the account's
    /// people once: tell it what is typed later with `type_into_people_picker`.
    async fn open_people_picker(core, scope_id: U64Text, text: String, excluded: Vec<String>,
        channel: Sink<PeoplePicker>) -> Result<OpenedSubscription<PeoplePicker>, OpenError>;

    /// What is typed into an open picker now. False when it is closed.
    fn type_into_people_picker(core, sub_id: U64Text, text: String) -> bool;

    /// Tells an open search that the user followed or unfollowed somebody, which moves them in the list.
    fn set_user_search_follow_status(core, sub_id: U64Text, account_id_hex: String, is_following: bool);

    /// The people in this device's caches whose profile matches, without the network. With a limit of 0 there are none.
    async fn search_cached_users(core, scope_id: U64Text, query: String, limit: u32)
        -> Result<Vec<UserSearchResult>, OpenError>;

    /// The people the account has chats with, the latest first.
    async fn known_people(core, scope_id: U64Text) -> Result<Vec<KnownPerson>, OpenError>;

    /// Whom a picker lists before anything is typed, in its order: those the account follows first, of its chats by
    /// their latest activity and then the others by name; after them everybody else of its chats. Reads this device
    /// only.
    async fn contacts(core, scope_id: U64Text) -> Result<Vec<Contact>, OpenError>;

    /// The account's chats with a person, and the groups it could add them to.
    async fn groups_with_person(core, scope_id: U64Text, member_ref: String) -> Result<GroupsWithPerson, OpenError>;

    /// What this device knows of somebody.
    async fn person_profile(core, member_ref: String) -> Result<PersonProfile, OpenError>;

    /// What this device knows of at most 100 people: one row for each id, in their order. A bad id is a row without an
    /// account.
    async fn cached_identities(core, account_ids_hex: Vec<String>) -> Result<Vec<CachedIdentity>, OpenError>;

    /// Fetches somebody's profile, also from the active account's relays, and answers with what is known then.
    async fn refresh_profile(core, member_ref: String) -> Result<PersonProfile, OpenError>;

    /// What a profile's screen shows of somebody: what this device knows at once, then what the relays have, once.
    async fn open_person(core, member_ref: String, channel: Sink<PersonProfile>)
        -> Result<OpenedSubscription<PersonProfile>, OpenError>;

    /// What a list shows of some people: what this device knows of each at once, once each in their order, without a
    /// reference that names nobody; then, one after the other, what the relays have of those it has no name for.
    async fn open_people(core, member_refs: Vec<String>, channel: Sink<Vec<PersonProfile>>)
        -> Result<OpenedSubscription<Vec<PersonProfile>>, OpenError>;

    /// A made-up name for a new profile.
    fn random_profile_pseudonym(core) -> String;

    /// The form of the own profile as it is published: empty without one.
    fn profile_draft(core, profile: Option<UserProfile>) -> ProfileDraft;

    /// What the form of the own profile comes to: whether it has a name, which field cannot be published, and what Save
    /// publishes.
    fn check_profile(core, draft: ProfileDraft) -> ProfileCheck;

    /// Publishes an account's profile. Fields that are none are removed from it; those this app does not know are kept.
    /// Answers with what was published.
    async fn publish_user_profile(core, account_ref: String, profile: UserProfile) -> Result<UserProfile, OpenError>;

    /// Uploads a picture (base64) for a profile, and answers with its address. Anybody can see it.
    async fn upload_profile_image(core, account_ref: String, data: String, media_type: String)
        -> Result<String, OpenError>;

    /// Keeps the file a profile's or a group's picture was cut from, with the cut, on this device: the picture can be
    /// framed again without choosing the file again. `key` is the account's id, or `group:` and the group's. What was
    /// kept for it before goes. False when it was not kept. All of them go when an account leaves the device.
    async fn keep_original_picture(core, key: String, picture: OriginalPicture) -> bool;

    /// The file kept for `key`, with its cut. Null when none is.
    async fn original_picture(core, key: String) -> Option<OriginalPicture>;

    /// The cut picture that was on its way is published at `src`: the kept file is that picture's. Only the first
    /// address is taken: a picture another device published since is not this file's.
    async fn original_picture_published(core, key: String, src: String);

    /// Forgets the file kept for `key`.
    async fn forget_original_picture(core, key: String);

    /// The names the accounts of this device gave to others, by the account's id and then by the person's, in
    /// lowercase hex. They are on this device only and never published, and go with the account that gave them. None is
    /// in it for one of this device's own accounts, as they were last listed.
    async fn nicknames(core) -> NicknameBook;

    /// From now on `account_id_hex` calls `contact_id_hex` what is left of `name` once it is made safe; nothing left
    /// removes the nickname. One of this device's own accounts gets none. Answers as `nicknames` does.
    async fn set_nickname(core, account_id_hex: String, contact_id_hex: String, name: String)
        -> Result<NicknameBook, SettingsError>;

    /// Whether the account follows somebody, as last known here.
    async fn is_following(core, scope_id: U64Text, member_ref: String) -> Result<bool, OpenError>;

    /// The same for a profile's Follow, which one of this device's own accounts does not offer: they are not asked
    /// about.
    async fn follow_state(core, scope_id: U64Text, member_ref: String) -> Result<FollowState, OpenError>;

    /// Follows somebody, and answers with everybody the account follows now. `FollowListUnavailable`: nothing was changed,
    /// and it may be tried again.
    async fn follow_user(core, scope_id: U64Text, member_ref: String) -> Result<Vec<String>, OpenError>;

    /// Unfollows somebody, and answers as `followUser` does.
    async fn unfollow_user(core, scope_id: U64Text, member_ref: String) -> Result<Vec<String>, OpenError>;

    /// Which of the people the account follows can be invited, as last known here: at most 100, from after `after`.
    async fn follow_availability_page(core, scope_id: U64Text, after: Option<String>, limit: u32)
        -> Result<FollowAvailabilityPage, OpenError>;

    /// Asks for at most 100 of them. Callers share one refresh, and there is one a minute at most.
    async fn refresh_follow_availability(core, scope_id: U64Text) -> Result<FollowAvailabilityRefreshStatus, OpenError>;

    async fn follow_availability_status(core, scope_id: U64Text) -> Result<FollowAvailabilityRefreshStatus, OpenError>;

    /// Cancels a refresh. False when it was over, or another one had begun.
    async fn cancel_follow_availability(core, scope_id: U64Text, operation_id: U64Text) -> Result<bool, OpenError>;

    /// Asks MDK for the pictures of at most 16 targets that are on screen. Those it fetches come with a later update of the
    /// row they belong to.
    async fn request_avatar_assets(core, scope_id: U64Text, targets: Vec<String>)
        -> Result<Vec<AvatarAsset>, OpenError>;

    /// Forgets the pictures MDK keeps for the account, and the profile pictures in memory.
    async fn clear_avatar_cache(core, scope_id: U64Text) -> Result<(), OpenError>;
}

pub fn normalize_member_ref(_core: &Core, member_ref: String) -> Result<MemberRef, CommandError> {
    ids::normalize_member_ref(&member_ref)
}

pub async fn resolve_recipient(
    core: &Core,
    text: String,
) -> Result<RecipientResolution, CommandError> {
    Ok(core.people().resolve(&text).await)
}

pub async fn verify_nip05(
    core: &Core,
    declared_address: String,
    member_ref: String,
) -> Result<Nip05Verification, CommandError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    Ok(core
        .people()
        .verify(&declared_address, &person.account_id_hex)
        .await)
}

pub async fn open_user_search(
    core: &Core,
    scope_id: U64Text,
    query: String,
    channel: Sink<UserSearchState>,
) -> Result<OpenedSubscription<UserSearchState>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let (source, mut aggregate) = user_search(core, scope_id, query).await?;
    core.registry().open(
        ticket,
        Opening {
            source,
            snapshot: SearchItem::Started,
            commands: (),
            convert: move |item| aggregate.apply(item),
            sink: channel,
        },
    )
}

/// A search for people by name, and what gathers what it finds.
async fn user_search(
    core: &Core,
    scope_id: U64Text,
    query: String,
) -> Result<(UserSearchSource, SearchAggregate), OpenError> {
    let query = public_query(query)?;
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let (native, account_ref) = (lease.runtime.clone(), scope.account().account_ref.clone());
    let follows = blocking(move || Ok(native.account_follows(&account_ref)?)).await;
    let source = lease
        .runtime
        .search_users(UserSearchParams {
            searcher_account_id_hex: scope.account().account_id_hex.clone(),
            query,
            radius_start: search::RADIUS_START,
            radius_end: search::RADIUS_END,
            radius_one_seeds: Vec::new(),
        })
        .await?;
    drop(lease);
    let aggregate = SearchAggregate::new(follows.unwrap_or_default());
    Ok((UserSearchSource::new(source), aggregate))
}

pub async fn open_people_picker(
    core: &Core,
    scope_id: U64Text,
    text: String,
    excluded: Vec<String>,
    channel: Sink<PeoplePicker>,
) -> Result<OpenedSubscription<PeoplePicker>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let owner = scope.account().account_id_hex.clone();
    // Followed before the names are read, so that no change falls between.
    let renames = core.nickname_changes().follow();
    let (texts, typed) = PickerTexts::channel();
    let effects = Arc::new(PickerEffects {
        core: core.clone(),
        scope_id,
        owner: owner.to_lowercase(),
        own: core.accounts().listed_ids().await,
    });
    let picking = Picking {
        owner,
        text,
        excluded,
    };
    let (source, snapshot) = PickerSource::new(effects, picking, renames, typed).await;
    core.registry().open(
        ticket,
        Opening {
            source,
            snapshot,
            commands: texts,
            convert: |picker| picker,
            sink: channel,
        },
    )
}

pub fn type_into_people_picker(core: &Core, sub_id: U64Text, text: String) -> bool {
    core.registry()
        .handle::<PickerTexts, PeoplePicker>(sub_id.into())
        .is_some_and(|picker| picker.commands().typed(text))
}

/// What a picker asks of the account, the relays and the domains.
struct PickerEffects {
    core: Core,
    scope_id: U64Text,
    owner: String,
    /// This device's accounts, which have no nickname here.
    own: Vec<String>,
}

impl picker::Effects for PickerEffects {
    type Search = Aggregated;

    async fn people(&self) -> Result<Vec<Candidate>, OpenError> {
        Ok(picker::known(&contacts(&self.core, self.scope_id).await?))
    }

    async fn search(&self, query: String) -> Result<Aggregated, OpenError> {
        let (source, aggregate) = user_search(&self.core, self.scope_id, query).await?;
        Ok(Aggregated::new(source, aggregate))
    }

    async fn resolve(&self, text: String) -> RecipientResolution {
        self.core.people().resolve(&text).await
    }

    async fn person(&self, account_id_hex: String, fetch: bool) -> Option<PersonProfile> {
        let person = if fetch {
            refresh_profile(&self.core, account_id_hex).await
        } else {
            person_profile(&self.core, account_id_hex).await
        };
        person.ok()
    }

    fn nicknames(&self) -> BTreeMap<String, String> {
        let mut book = nicknames::snapshot_of(self.core.runtime()).book(&self.own);
        book.remove(&self.owner).unwrap_or_default()
    }
}

pub fn set_user_search_follow_status(
    core: &Core,
    sub_id: U64Text,
    account_id_hex: String,
    is_following: bool,
) {
    if let Some(search) = core.registry().handle::<(), SearchItem>(sub_id.into()) {
        search.publish(SearchItem::Follow {
            account_id_hex,
            is_following,
        });
    }
}

pub async fn search_cached_users(
    core: &Core,
    scope_id: U64Text,
    query: String,
    limit: u32,
) -> Result<Vec<UserSearchResult>, OpenError> {
    let query = public_query(query)?;
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let (app, me) = (lease.app.clone(), scope.account().account_id_hex.clone());
    let found = blocking(move || {
        let directory = app.directory();
        Ok(directory.search_cached_users(&me, &query, limit as usize)?)
    })
    .await?;
    Ok(found.into_iter().map(Into::into).collect())
}

pub async fn known_people(core: &Core, scope_id: U64Text) -> Result<Vec<KnownPerson>, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = scope.account();
    let people =
        people::directory::known_people(&lease, &account.account_ref, &account.account_id_hex);
    Ok(people.await?)
}

pub async fn contacts(core: &Core, scope_id: U64Text) -> Result<Vec<Contact>, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = scope.account();
    let people = people::directory::contacts(&lease, &account.account_ref, &account.account_id_hex);
    Ok(people.await?)
}

pub async fn groups_with_person(
    core: &Core,
    scope_id: U64Text,
    member_ref: String,
) -> Result<GroupsWithPerson, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = scope.account();
    let snapshots = people::directory::snapshots(&lease.runtime, &account.account_ref).await?;
    Ok(people::directory::groups_with(
        &snapshots,
        &person.account_id_hex,
        &account.account_id_hex,
    ))
}

pub async fn person_profile(core: &Core, member_ref: String) -> Result<PersonProfile, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = core.runtime().lease()?;
    let open = lease.clone();
    Ok(blocking(move || people::types::person_profile(&open, person.account_id_hex)).await?)
}

pub async fn cached_identities(
    core: &Core,
    account_ids_hex: Vec<String>,
) -> Result<Vec<CachedIdentity>, OpenError> {
    let lease = core.runtime().lease()?;
    let app = lease.app.clone();
    Ok(blocking(move || people::types::cached_identities(&app, &account_ids_hex)).await?)
}

pub async fn refresh_profile(core: &Core, member_ref: String) -> Result<PersonProfile, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = core.runtime().lease()?;
    let active = core.session().active_scope();
    let active_ref = active
        .as_ref()
        .map(|scope| scope.account().account_ref.as_str());
    people::refresh_profile(&lease, active_ref, &person.account_id_hex).await?;
    let open = lease.clone();
    Ok(blocking(move || people::types::person_profile(&open, person.account_id_hex)).await?)
}

pub async fn open_person(
    core: &Core,
    member_ref: String,
    channel: Sink<PersonProfile>,
) -> Result<OpenedSubscription<PersonProfile>, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let (ticket, people) = open_followed(core, vec![person.account_id_hex]).await?;
    let Some(first) = people.first().cloned() else {
        let details = "nobody".to_owned();
        return Err(CommandError::InvalidIdentity { details }.into());
    };
    let source = Followed::new(people, Asked::Everybody, fetch(core));
    core.registry().open(
        ticket,
        Opening {
            snapshot: vec![first.clone()],
            source,
            commands: (),
            convert: move |people: Vec<PersonProfile>| {
                people.into_iter().next().unwrap_or_else(|| first.clone())
            },
            sink: channel,
        },
    )
}

pub async fn open_people(
    core: &Core,
    member_refs: Vec<String>,
    channel: Sink<Vec<PersonProfile>>,
) -> Result<OpenedSubscription<Vec<PersonProfile>>, OpenError> {
    let ids = member_refs
        .iter()
        .filter_map(|member_ref| ids::normalize_member_ref(member_ref).ok())
        .map(|person| person.account_id_hex)
        .collect();
    let (ticket, people) = open_followed(core, ids).await?;
    let source = Followed::new(people, Asked::Unknown, fetch(core));
    let snapshot = source.people().to_vec();
    core.registry().open(
        ticket,
        Opening {
            snapshot,
            source,
            commands: (),
            convert: |people| people,
            sink: channel,
        },
    )
}

/// A ticket of the app's, as what is known of somebody is the device's, and what this device knows of the people `ids`
/// name.
async fn open_followed(
    core: &Core,
    ids: Vec<String>,
) -> Result<(crate::subscriptions::OpenTicket, Vec<PersonProfile>), OpenError> {
    let ticket = core.registry().ticket(core.registry().app_scope())?;
    let lease = core.runtime().lease()?;
    let open = lease.clone();
    let people = blocking(move || {
        ids.into_iter()
            .map(|id| people::types::person_profile(&open, id))
            .collect::<Result<Vec<_>, _>>()
    })
    .await?;
    Ok((ticket, people))
}

/// Asks the relays for somebody through [`refresh_profile`].
fn fetch(core: &Core) -> Fetch {
    let core = core.clone();
    std::sync::Arc::new(move |id| {
        let core = core.clone();
        Box::pin(async move { refresh_profile(&core, id).await.ok() })
    })
}

pub fn profile_draft(_core: &Core, profile: Option<UserProfile>) -> ProfileDraft {
    profile_form::draft_of(profile.as_ref())
}

pub fn check_profile(_core: &Core, draft: ProfileDraft) -> ProfileCheck {
    profile_form::check(&draft)
}

pub fn random_profile_pseudonym(_core: &Core) -> String {
    marmot_app::random_profile_pseudonym()
}

pub async fn publish_user_profile(
    core: &Core,
    account_ref: String,
    profile: UserProfile,
) -> Result<UserProfile, OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    let indexers = lease.app.discovery_indexer_relays();
    let published = lease
        .runtime
        .publish_user_profile_using_account_relays_and_indexers(
            &account_ref,
            profile.into(),
            indexers,
        )
        .await?;
    Ok(published.into())
}

pub async fn upload_profile_image(
    core: &Core,
    account_ref: String,
    data: String,
    media_type: String,
) -> Result<String, OpenError> {
    let bytes = people::decode_picture(&data)?;
    let lease = core.runtime().lease_for_user().await?;
    let address = lease
        .runtime
        .upload_profile_image(&account_ref, bytes, &media_type, None)
        .await?;
    let url = people::image_url(&address).ok_or_else(|| CommandError::InvalidMediaReference {
        details: "the image server answered with an address that cannot be used".to_owned(),
    })?;
    Ok(url.into())
}

/// Reads or writes the files pictures were cut from, off the thread that answers the page. None without a folder for
/// them, or when the work stopped.
async fn originals<T: Send + 'static>(
    core: &Core,
    work: impl FnOnce(OriginalPictures) -> Option<T> + Send + 'static,
) -> Option<T> {
    let pictures = OriginalPictures::in_folder(core.runtime().host().app_data()?);
    tokio::task::spawn_blocking(move || work(pictures))
        .await
        .ok()
        .flatten()
}

pub async fn keep_original_picture(core: &Core, key: String, picture: OriginalPicture) -> bool {
    let kept = originals(core, move |pictures| pictures.keep(&key, &picture).ok());
    kept.await.is_some()
}

pub async fn original_picture(core: &Core, key: String) -> Option<OriginalPicture> {
    originals(core, move |pictures| pictures.kept(&key)).await
}

pub async fn original_picture_published(core: &Core, key: String, src: String) {
    originals(core, move |pictures| pictures.published(&key, &src).ok()).await;
}

pub async fn forget_original_picture(core: &Core, key: String) {
    originals(core, move |pictures| pictures.forget(&key).ok()).await;
}

/// Reads or writes the names given to others, off the thread that answers the page. Without a folder for them there
/// are none, and none can be kept.
async fn names<T: Send + 'static>(
    core: &Core,
    work: impl FnOnce(Nicknames) -> std::io::Result<T> + Send + 'static,
) -> std::io::Result<T> {
    let nowhere = || std::io::Error::from(std::io::ErrorKind::NotFound);
    let store = Nicknames::in_folder(core.runtime().host().app_data().ok_or_else(nowhere)?);
    tokio::task::spawn_blocking(move || work(store))
        .await
        .map_err(std::io::Error::other)?
}

pub async fn nicknames(core: &Core) -> NicknameBook {
    let own = core.accounts().listed_ids().await;
    let book = names(core, move |store| Ok(store.snapshot().book(&own)));
    book.await.unwrap_or_default()
}

pub async fn set_nickname(
    core: &Core,
    account_id_hex: String,
    contact_id_hex: String,
    name: String,
) -> Result<NicknameBook, SettingsError> {
    let own = core.accounts().listed_ids().await;
    let owner = account_id_hex.clone();
    let book = names(core, move |store| {
        let contact = contact_id_hex.trim();
        if !own.iter().any(|id| id.eq_ignore_ascii_case(contact)) {
            store.set(&account_id_hex, contact, &name)?;
        }
        Ok(store.snapshot().book(&own))
    });
    let book = book.await?;
    core.nickname_changes().tell(&owner);
    Ok(book)
}

pub async fn is_following(
    core: &Core,
    scope_id: U64Text,
    member_ref: String,
) -> Result<bool, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    local(
        core.runtime(),
        core.session(),
        scope_id,
        move |runtime, account| runtime.is_following(account, &person.account_id_hex),
    )
    .await
}

pub async fn follow_state(
    core: &Core,
    scope_id: U64Text,
    member_ref: String,
) -> Result<FollowState, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let own = core.accounts().listed_ids().await;
    if own
        .iter()
        .any(|id| id.eq_ignore_ascii_case(&person.account_id_hex))
    {
        return Ok(FollowState::Own);
    }
    Ok(match is_following(core, scope_id, member_ref).await? {
        true => FollowState::Following,
        false => FollowState::NotFollowing,
    })
}

pub async fn follow_user(
    core: &Core,
    scope_id: U64Text,
    member_ref: String,
) -> Result<Vec<String>, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = core.runtime().lease_for_user().await?;
    let scope = core.session().scope(scope_id.into())?;
    Ok(lease
        .runtime
        .follow_user(&scope.account().account_ref, &person.account_id_hex)
        .await?)
}

pub async fn unfollow_user(
    core: &Core,
    scope_id: U64Text,
    member_ref: String,
) -> Result<Vec<String>, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = core.runtime().lease_for_user().await?;
    let scope = core.session().scope(scope_id.into())?;
    Ok(lease
        .runtime
        .unfollow_user(&scope.account().account_ref, &person.account_id_hex)
        .await?)
}

pub async fn follow_availability_page(
    core: &Core,
    scope_id: U64Text,
    after: Option<String>,
    limit: u32,
) -> Result<FollowAvailabilityPage, OpenError> {
    let page = local(
        core.runtime(),
        core.session(),
        scope_id,
        move |runtime, account| {
            runtime.follow_availability_page(account, after.as_deref(), limit as usize)
        },
    )
    .await?;
    Ok(page.into())
}

pub async fn refresh_follow_availability(
    core: &Core,
    scope_id: U64Text,
) -> Result<FollowAvailabilityRefreshStatus, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let status = lease
        .runtime
        .refresh_follow_availability(&scope.account().account_ref)
        .await?;
    Ok(status.into())
}

pub async fn follow_availability_status(
    core: &Core,
    scope_id: U64Text,
) -> Result<FollowAvailabilityRefreshStatus, OpenError> {
    let status = local(
        core.runtime(),
        core.session(),
        scope_id,
        |runtime, account| runtime.follow_availability_status(account),
    )
    .await?;
    Ok(status.into())
}

pub async fn cancel_follow_availability(
    core: &Core,
    scope_id: U64Text,
    operation_id: U64Text,
) -> Result<bool, OpenError> {
    local(
        core.runtime(),
        core.session(),
        scope_id,
        move |runtime, account| runtime.cancel_follow_availability(account, operation_id.0),
    )
    .await
}

pub async fn request_avatar_assets(
    core: &Core,
    scope_id: U64Text,
    targets: Vec<String>,
) -> Result<Vec<AvatarAsset>, OpenError> {
    let max = marmot_app::MAX_AVATAR_BATCH_ITEMS;
    if targets.len() > max {
        let details = format!("avatar batch exceeds {max} items");
        return Err(AppError::InvalidEncryptedMedia(details).into());
    }
    let targets = targets
        .iter()
        .map(|target| AvatarAssetTarget::from_opaque(target))
        .collect::<Result<Vec<_>, _>>()
        .map_err(AppError::from)?;
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let assets = lease
        .runtime
        .request_avatar_assets(&scope.account().account_ref, targets)
        .await?;
    Ok(assets.into_iter().map(Into::into).collect())
}

pub async fn clear_avatar_cache(core: &Core, scope_id: U64Text) -> Result<(), OpenError> {
    let lease = core.runtime().lease_for_user().await?;
    let scope = core.session().scope(scope_id.into())?;
    core.people().clear_pictures();
    let account_ref = &scope.account().account_ref;
    Ok(lease.runtime.clear_avatar_cache(account_ref).await?)
}

/// A search can leave this device, so a private key pasted into the field is never searched for, also not in a link.
pub fn public_query(query: String) -> Result<String, CommandError> {
    let text = query.trim();
    let bare = match text.get(..6) {
        Some(scheme) if scheme.eq_ignore_ascii_case("nostr:") => text[6..].trim_start(),
        _ => text,
    };
    if marmot_app::is_nostr_secret(bare) {
        return Err(CommandError::InvalidIdentity {
            details: "a private key is not searched for".to_owned(),
        });
    }
    Ok(query)
}

/// A call of MDK's that reads the database and waits for nothing else.
async fn local<T: Send + 'static>(
    runtime: &AppRuntime,
    session: &SessionState,
    scope_id: U64Text,
    call: impl FnOnce(&MarmotAppRuntime, &str) -> Result<T, AppError> + Send + 'static,
) -> Result<T, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let (native, account_ref) = (lease.runtime.clone(), scope.account().account_ref.clone());
    Ok(blocking(move || Ok(call(&native, &account_ref)?)).await?)
}

#[cfg(test)]
#[path = "people_tests.rs"]
mod command_tests;
