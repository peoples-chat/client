// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift
// (AppState: CreateIdentityServicing) and whitenoise-ios/whitenoise-ios/Core/AppState.swift
// (createIdentityForProfileSetup, waitForIdentityProfileSetup, removeUnfinishedSignUpAccount)
//! The sign-up (O-1, `identity/sign_up/`), in the onboarding's table. The note to self it makes is ours (#395): White
//! Noise has none.

use async_trait::async_trait;

use crate::{
    Core,
    accounts::{AccountItem, AccountSetupReadiness, UserProfile},
    api::groups::CreateGroupOptions,
    api::{Sink, accounts, chats, groups, people, subscriptions},
    chats::list::{ChatListView, ChatListViewQuery},
    error::CommandError,
    identity::sign_up::{
        SignUpAnswer, SignUpCommand, SignUpSteps, SignUpView,
        journal::{ProfilePhoto, SignUpAccount},
    },
    subscriptions::{OpenError, OpenedSubscription, Opening},
};

/// MDK's steps, through the core's own commands.
struct CoreSteps<'a>(&'a Core);

fn account_of(item: AccountItem) -> SignUpAccount {
    SignUpAccount {
        account_ref: item.label,
        account_id_hex: item.account_id_hex,
        signed_out: item.signed_out,
    }
}

#[async_trait]
impl SignUpSteps for CoreSteps<'_> {
    async fn list_accounts(&self) -> Result<Vec<SignUpAccount>, OpenError> {
        let list = accounts::list_accounts(self.0).await?;
        Ok(list.accounts.into_iter().map(account_of).collect())
    }

    async fn load_profile(&self, account_id_hex: &str) -> Result<Option<UserProfile>, OpenError> {
        Ok(people::person_profile(self.0, account_id_hex.to_owned())
            .await?
            .profile)
    }

    async fn remove_account(&self, account: &SignUpAccount) -> Result<(), OpenError> {
        let left = accounts::remove_account_locally(self.0, account.account_ref.clone()).await?;
        if left.removed {
            Ok(())
        } else {
            Err(CommandError::RuntimeBusy.into())
        }
    }

    async fn create_identity(
        &self,
        profile: Option<UserProfile>,
    ) -> Result<(SignUpAccount, UserProfile), OpenError> {
        let created = accounts::create_identity(self.0, profile).await?;
        Ok((account_of(created.account), created.profile))
    }

    async fn resume_setup(&self, account_ref: &str) -> Result<(), OpenError> {
        accounts::resume_account_setup(self.0, account_ref.to_owned()).await?;
        Ok(())
    }

    async fn readiness(&self, account_ref: &str) -> Result<AccountSetupReadiness, OpenError> {
        accounts::account_setup_readiness(self.0, account_ref.to_owned()).await
    }

    async fn upload_photo(
        &self,
        account_ref: &str,
        photo: &ProfilePhoto,
    ) -> Result<String, OpenError> {
        people::upload_profile_image(
            self.0,
            account_ref.to_owned(),
            photo.data.clone(),
            photo.media_type.clone(),
        )
        .await
    }

    async fn publish_profile(
        &self,
        account_ref: &str,
        profile: UserProfile,
    ) -> Result<(), OpenError> {
        people::publish_user_profile(self.0, account_ref.to_owned(), profile).await?;
        Ok(())
    }

    async fn make_note_to_self(&self, account: &SignUpAccount) -> Result<(), OpenError> {
        make_note_to_self(self.0, account).await
    }
}

/// The name it is stored with, in English on every device: the app shows it translated.
const NOTE_TO_SELF_NAME: &str = "Note to self";
/// `group_member_ids_page` takes no more.
const PAGE_SIZE: usize = 100;

/// Makes the note to self of a new profile, pinned, unless it has one: a sign-up that is resumed, after it was made,
/// makes no second one. It is an ordinary group: the account its only member, and "Note to self" its stored name.
async fn make_note_to_self(core: &Core, account: &SignUpAccount) -> Result<(), OpenError> {
    // The new account's scope, which the app opens with it next.
    let scope = subscriptions::activate_account_scope(core, account.account_ref.clone())
        .await?
        .scope_id;
    let own = account.account_id_hex.to_lowercase();
    let mut ids = Vec::new();
    for view in [ChatListView::Chats, ChatListView::Archived] {
        let query = ChatListViewQuery {
            view,
            filter: Vec::new(),
        };
        ids.extend(chats::chat_list_ids(core, scope, query).await?);
    }
    let mut found = None;
    for page in ids.chunks(PAGE_SIZE) {
        for group in groups::group_member_ids_page(core, scope, page.to_vec()).await? {
            let alone =
                matches!(group.member_ids_hex.as_slice(), [member] if member.to_lowercase() == own);
            if !alone || found.is_some() {
                continue;
            }
            let row =
                chats::presented_chat_list_row(core, scope, group.group_id_hex.clone()).await?;
            if let Some(row) = row.filter(|it| it.row.group_name == NOTE_TO_SELF_NAME) {
                found = Some((group.group_id_hex, row.row.pinned));
            }
        }
    }
    let (group_id_hex, pinned) = match found {
        Some(found) => found,
        None => {
            let options = CreateGroupOptions {
                description: None,
                initial_image: None,
                disappearing_message_secs: 0,
            };
            let created = groups::create_group(
                core,
                scope,
                NOTE_TO_SELF_NAME.to_owned(),
                Vec::new(),
                options,
            )
            .await;
            match created {
                Ok(result) => (
                    result
                        .created
                        .ok_or(CommandError::RuntimeBusy)?
                        .group_id_hex,
                    false,
                ),
                // Made, though the answer says otherwise: never made again.
                Err(OpenError::Command(
                    CommandError::CreatedGroupProjectionUnavailable { group_id_hex }
                    | CommandError::CreatedGroupMemberReportUnavailable { group_id_hex },
                )) => (group_id_hex, false),
                Err(error) => return Err(error),
            }
        }
    };
    if !pinned {
        chats::set_chat_pinned(core, scope, group_id_hex, true).await?;
    }
    Ok(())
}

pub async fn open_sign_up(
    core: &Core,
    channel: Sink<SignUpView>,
) -> Result<OpenedSubscription<SignUpView>, OpenError> {
    let ticket = core.registry().ticket(core.registry().app_scope())?;
    let (snapshot, changes) = core.sign_up().follow();
    core.registry().open(
        ticket,
        Opening {
            source: crate::identity::sign_up::SignUpChanges(changes),
            snapshot,
            commands: (),
            convert: std::convert::identity,
            sink: channel,
        },
    )
}

pub async fn restore_sign_up(core: &Core) -> Result<SignUpView, OpenError> {
    core.sign_up().restore(&CoreSteps(core)).await
}

pub async fn send_sign_up(core: &Core, command: SignUpCommand) -> SignUpAnswer {
    let sign_up = std::sync::Arc::clone(core.sign_up());
    sign_up.send(&CoreSteps(core), command).await
}

pub fn sign_up_photo(core: &Core) -> Option<ProfilePhoto> {
    core.sign_up().photo()
}
