// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/directory.rs, avatar.rs, and account.rs
// (follows, profile publication and pictures), and normalize_member_ref.
//! People: directory, profiles, follows, avatars. See docs/people.md.

use marmot_app::{AppError, AvatarAssetTarget, MarmotAppRuntime, UserSearchParams};
use tauri::State;

use crate::{
    accounts::UserProfile,
    chats::AvatarAsset,
    error::CommandError,
    ids::{self, MemberRef},
    ipc::U64Text,
    people::{
        self, CachedIdentity, FollowAvailabilityPage, FollowAvailabilityRefreshStatus,
        GroupsWithPerson, KnownPerson, Nip05Verification, People, PersonProfile,
        RecipientResolution, UserSearchResult, UserSearchState,
        directory::blocking,
        search::{self, SearchAggregate, SearchItem, UserSearchSource},
    },
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// The person named by a hex account id, an `npub` or an `nprofile`, alone or in a `nostr:` or `marmot://profile/` link.
#[tauri::command]
#[specta::specta]
pub fn normalize_member_ref(member_ref: String) -> Result<MemberRef, CommandError> {
    ids::normalize_member_ref(&member_ref)
}

/// Who is meant by what was typed into a search for people. Asks the domain of a Nostr address (NIP-05), so call it when
/// the typing stops.
#[tauri::command]
#[specta::specta]
pub async fn resolve_recipient(
    text: String,
    people: State<'_, People>,
) -> Result<RecipientResolution, CommandError> {
    Ok(people.resolve(&text).await)
}

/// Whether the Nostr address a profile declares is that person's. Asks the address's domain.
#[tauri::command]
#[specta::specta]
pub async fn verify_nip05(
    declared_address: String,
    member_ref: String,
    people: State<'_, People>,
) -> Result<Nip05Verification, CommandError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    Ok(people
        .verify(&declared_address, &person.account_id_hex)
        .await)
}

/// Opens a search for people by name. The search ends by itself; its subscription stays until it is closed.
#[tauri::command]
#[specta::specta]
pub async fn open_user_search(
    scope_id: U64Text,
    query: String,
    channel: SubscriptionChannel<UserSearchState>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<UserSearchState>, OpenError> {
    let query = public_query(query)?;
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let lease = runtime.lease()?;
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
    let mut aggregate = SearchAggregate::new(follows.unwrap_or_default());
    registry.open(
        ticket,
        Opening {
            source: UserSearchSource::new(source),
            snapshot: SearchItem::Started,
            commands: (),
            convert: move |item| aggregate.apply(item),
            sink: channel,
        },
    )
}

/// Tells an open search that the user followed or unfollowed somebody, which moves them in the list.
#[tauri::command]
#[specta::specta]
pub fn set_user_search_follow_status(
    sub_id: U64Text,
    account_id_hex: String,
    is_following: bool,
    registry: State<'_, SubscriptionRegistry>,
) {
    if let Some(search) = registry.handle::<(), SearchItem>(sub_id.into()) {
        search.publish(SearchItem::Follow {
            account_id_hex,
            is_following,
        });
    }
}

/// The people in this device's caches whose profile matches, without the network. With a limit of 0 there are none.
#[tauri::command]
#[specta::specta]
pub async fn search_cached_users(
    scope_id: U64Text,
    query: String,
    limit: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<UserSearchResult>, OpenError> {
    let query = public_query(query)?;
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let (app, me) = (lease.app.clone(), scope.account().account_id_hex.clone());
    let found = blocking(move || {
        let directory = app.directory();
        Ok(directory.search_cached_users(&me, &query, limit as usize)?)
    })
    .await?;
    Ok(found.into_iter().map(Into::into).collect())
}

/// The people the account has chats with, the latest first.
#[tauri::command]
#[specta::specta]
pub async fn known_people(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<KnownPerson>, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = scope.account();
    let people =
        people::directory::known_people(&lease, &account.account_ref, &account.account_id_hex);
    Ok(people.await?)
}

/// The account's chats with a person, and the groups it could add them to.
#[tauri::command]
#[specta::specta]
pub async fn groups_with_person(
    scope_id: U64Text,
    member_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupsWithPerson, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = scope.account();
    let snapshots = people::directory::snapshots(&lease.runtime, &account.account_ref).await?;
    Ok(people::directory::groups_with(
        &snapshots,
        &person.account_id_hex,
        &account.account_id_hex,
    ))
}

/// What this device knows of somebody.
#[tauri::command]
#[specta::specta]
pub async fn person_profile(
    member_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<PersonProfile, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = runtime.lease()?;
    let open = lease.clone();
    Ok(blocking(move || people::types::person_profile(&open, person.account_id_hex)).await?)
}

/// What this device knows of at most 100 people: one row for each id, in their order. A bad id is a row without an
/// account.
#[tauri::command]
#[specta::specta]
pub async fn cached_identities(
    account_ids_hex: Vec<String>,
    runtime: State<'_, AppRuntime>,
) -> Result<Vec<CachedIdentity>, OpenError> {
    let lease = runtime.lease()?;
    let app = lease.app.clone();
    Ok(blocking(move || people::types::cached_identities(&app, &account_ids_hex)).await?)
}

/// Fetches somebody's profile, also from the active account's relays, and answers with what is known then.
#[tauri::command]
#[specta::specta]
pub async fn refresh_profile(
    member_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<PersonProfile, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = runtime.lease()?;
    let active = session.active_scope();
    let active_ref = active
        .as_ref()
        .map(|scope| scope.account().account_ref.as_str());
    people::refresh_profile(&lease, active_ref, &person.account_id_hex).await?;
    let open = lease.clone();
    Ok(blocking(move || people::types::person_profile(&open, person.account_id_hex)).await?)
}

/// A made-up name for a new profile.
#[tauri::command]
#[specta::specta]
pub fn random_profile_pseudonym() -> String {
    marmot_app::random_profile_pseudonym()
}

/// Publishes an account's profile. Fields that are none are removed from it; those this app does not know are kept.
/// Answers with what was published.
#[tauri::command]
#[specta::specta]
pub async fn publish_user_profile(
    account_ref: String,
    profile: UserProfile,
    runtime: State<'_, AppRuntime>,
) -> Result<UserProfile, OpenError> {
    let lease = runtime.lease_for_user().await?;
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

/// Uploads a picture (base64) for a profile, and answers with its address. Anybody can see it.
#[tauri::command]
#[specta::specta]
pub async fn upload_profile_image(
    account_ref: String,
    data: String,
    media_type: String,
    runtime: State<'_, AppRuntime>,
) -> Result<String, OpenError> {
    let bytes = people::decode_picture(&data)?;
    let lease = runtime.lease_for_user().await?;
    let address = lease
        .runtime
        .upload_profile_image(&account_ref, bytes, &media_type, None)
        .await?;
    let url = people::image_url(&address).ok_or_else(|| CommandError::InvalidMediaReference {
        details: "the image server answered with an address that cannot be used".to_owned(),
    })?;
    Ok(url.into())
}

/// The ids of everybody the account follows, as last known here.
#[tauri::command]
#[specta::specta]
pub async fn account_follows(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<String>, OpenError> {
    local(&runtime, &session, scope_id, |runtime, account| {
        runtime.account_follows(account)
    })
    .await
}

/// Whether the account follows somebody, as last known here.
#[tauri::command]
#[specta::specta]
pub async fn is_following(
    scope_id: U64Text,
    member_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    local(&runtime, &session, scope_id, move |runtime, account| {
        runtime.is_following(account, &person.account_id_hex)
    })
    .await
}

/// Follows somebody, and answers with everybody the account follows now. `FollowListUnavailable`: nothing was changed,
/// and it may be tried again.
#[tauri::command]
#[specta::specta]
pub async fn follow_user(
    scope_id: U64Text,
    member_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<String>, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = runtime.lease_for_user().await?;
    let scope = session.scope(scope_id.into())?;
    Ok(lease
        .runtime
        .follow_user(&scope.account().account_ref, &person.account_id_hex)
        .await?)
}

/// Unfollows somebody, and answers as `followUser` does.
#[tauri::command]
#[specta::specta]
pub async fn unfollow_user(
    scope_id: U64Text,
    member_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<String>, OpenError> {
    let person = ids::normalize_member_ref(&member_ref)?;
    let lease = runtime.lease_for_user().await?;
    let scope = session.scope(scope_id.into())?;
    Ok(lease
        .runtime
        .unfollow_user(&scope.account().account_ref, &person.account_id_hex)
        .await?)
}

/// Which of the people the account follows can be invited, as last known here: at most 100, from after `after`.
#[tauri::command]
#[specta::specta]
pub async fn follow_availability_page(
    scope_id: U64Text,
    after: Option<String>,
    limit: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<FollowAvailabilityPage, OpenError> {
    let page = local(&runtime, &session, scope_id, move |runtime, account| {
        runtime.follow_availability_page(account, after.as_deref(), limit as usize)
    })
    .await?;
    Ok(page.into())
}

/// Asks for at most 100 of them. Callers share one refresh, and there is one a minute at most.
#[tauri::command]
#[specta::specta]
pub async fn refresh_follow_availability(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<FollowAvailabilityRefreshStatus, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let status = lease
        .runtime
        .refresh_follow_availability(&scope.account().account_ref)
        .await?;
    Ok(status.into())
}

#[tauri::command]
#[specta::specta]
pub async fn follow_availability_status(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<FollowAvailabilityRefreshStatus, OpenError> {
    let status = local(&runtime, &session, scope_id, |runtime, account| {
        runtime.follow_availability_status(account)
    })
    .await?;
    Ok(status.into())
}

/// Cancels a refresh. False when it was over, or another one had begun.
#[tauri::command]
#[specta::specta]
pub async fn cancel_follow_availability(
    scope_id: U64Text,
    operation_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    local(&runtime, &session, scope_id, move |runtime, account| {
        runtime.cancel_follow_availability(account, operation_id.0)
    })
    .await
}

/// Asks MDK for the pictures of at most 16 targets that are on screen. Those it fetches come with a later update of the
/// row they belong to.
#[tauri::command]
#[specta::specta]
pub async fn request_avatar_assets(
    scope_id: U64Text,
    targets: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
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
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let assets = lease
        .runtime
        .request_avatar_assets(&scope.account().account_ref, targets)
        .await?;
    Ok(assets.into_iter().map(Into::into).collect())
}

/// Forgets the pictures MDK keeps for the account, and the profile pictures in memory.
#[tauri::command]
#[specta::specta]
pub async fn clear_avatar_cache(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    people: State<'_, People>,
) -> Result<(), OpenError> {
    let lease = runtime.lease_for_user().await?;
    let scope = session.scope(scope_id.into())?;
    people.clear_pictures();
    let account_ref = &scope.account().account_ref;
    Ok(lease.runtime.clear_avatar_cache(account_ref).await?)
}

area_commands!($ people [
    normalize_member_ref,
    resolve_recipient,
    verify_nip05,
    open_user_search,
    set_user_search_follow_status,
    search_cached_users,
    known_people,
    groups_with_person,
    person_profile,
    cached_identities,
    refresh_profile,
    random_profile_pseudonym,
    publish_user_profile,
    upload_profile_image,
    account_follows,
    is_following,
    follow_user,
    unfollow_user,
    follow_availability_page,
    refresh_follow_availability,
    follow_availability_status,
    cancel_follow_availability,
    request_avatar_assets,
    clear_avatar_cache,
]);

/// A search can leave this device, so a private key pasted into the field is never searched for, also not in a link.
fn public_query(query: String) -> Result<String, CommandError> {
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

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../people/command_tests.rs"]
mod command_tests;
