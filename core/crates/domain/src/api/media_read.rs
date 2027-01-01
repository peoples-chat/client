// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/attachment_access.rs, attachment_controls.rs
// and attachment_history.rs
//! Attachments: reading, downloads, history. The bytes go over the scheme `attachment`, see media/read/serve.rs. Every
//! command names the scope it is for, as those in messages.rs do. See docs/attachments.md.

use std::path::Path;

use marmot_app::{AppError, AttachmentAssetRef};
use pc_media::gif::MAX_ATTACHED_GIF_BYTES;

use super::messages::{for_user, local};
use crate::{
    Core,
    conversation::withheld::Withheld,
    ids::group_id_from_hex,
    media::{
        giphy,
        read::{
            access::within_limit,
            acquire::{self, Asked, Downloads, Follow},
            auto_download::MediaNetwork,
            document, handoff,
            history::AttachmentRole,
            policy::Limits,
            serve,
            transfers::{AttachmentTransferStatus, TransferSource},
        },
    },
    subscriptions::{Opening, Received, SubscriptionSource},
};
pub use crate::{
    api::Sink,
    error::CommandError,
    ipc::U64Text,
    media::{
        giphy::RemoteGifLoad,
        read::{
            AttachmentAcquisition, AttachmentControl, AttachmentDemand, AttachmentDownloadPolicy,
            AttachmentEntry, AttachmentHandoffOpening, AttachmentHandoffProgress,
            AttachmentHandoffReleaseOutcome, AttachmentHistoryVersion, AttachmentLocalAsset,
            AttachmentLocalTarget, AttachmentPageRead, AttachmentTransferSnapshot,
            AutomaticAttachmentRequest, DocumentContent, DocumentFormat, MediaAutoDownloadLevel,
            MediaAutoDownloadLevels, MediaAutoDownloadType,
        },
    },
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ media_read as media_read_api;
    /// An attachment kept here, or downloaded first when `demand` asks for it (`media/read/acquire.rs`): answers when it is
    /// kept, or why it will not be. Without a demand it is only looked for. `previewByteLimit`: larger is not shown.
    /// Giving up waiting stops no download.
    async fn acquire_attachment(core, scope_id: U64Text, group_id_hex: String, target: AttachmentLocalTarget,
        demand: Option<AttachmentDemand>, preview_byte_limit: Option<u32>) -> Result<AttachmentAcquisition, OpenError>;

    /// Which of these attachments of a chat, 64 at most, are kept here: in the same order, repeats too. Nothing is downloaded.
    async fn attachment_local_assets(core, scope_id: U64Text, group_id_hex: String, targets: Vec<AttachmentLocalTarget>)
        -> Result<Vec<AttachmentLocalAsset>, OpenError>;

    /// Asks for an attachment that is on the screen. It is downloaded if automatic downloads of its kind are allowed now, and
    /// what was cancelled, removed or failed stays so. Asked again, it moves ahead of other automatic downloads.
    async fn request_automatic_attachment(core, scope_id: U64Text, group_id_hex: String, target: AttachmentLocalTarget)
        -> Result<AutomaticAttachmentRequest, OpenError>;

    /// Downloads an attachment the user tapped. It joins a download that is under way, and does not start again what was
    /// cancelled, removed or failed. Null when the attachment cannot be asked for; a reference does not say that it is there.
    async fn request_explicit_attachment(core, scope_id: U64Text, group_id_hex: String, target: AttachmentLocalTarget)
        -> Result<Option<String>, OpenError>;

    /// The same, and starts again what was cancelled, removed or failed. For a deliberate retry.
    async fn download_attachment_again(core, scope_id: U64Text, group_id_hex: String, target: AttachmentLocalTarget)
        -> Result<Option<String>, OpenError>;

    /// Cancels or retries a download, or removes what is kept here. False when the reference is out of date or there is
    /// nothing to do.
    async fn control_attachment(core, scope_id: U64Text, reference: String, control: AttachmentControl)
        -> Result<bool, OpenError>;

    /// How far the downloads of these attachments, 64 at most, are.
    async fn attachment_transfer_snapshot(core, scope_id: U64Text, group_id_hex: String,
        targets: Vec<AttachmentLocalTarget>) -> Result<AttachmentTransferSnapshot, OpenError>;

    /// Follows the same: a changed state at once, progress four times a second at most. Closing it stops no download.
    async fn open_attachment_transfers(core, scope_id: U64Text, group_id_hex: String,
        targets: Vec<AttachmentLocalTarget>, channel: Sink<AttachmentTransferSnapshot>)
        -> Result<OpenedSubscription<AttachmentTransferSnapshot>, OpenError>;

    /// A chat's attachments, the newest first, 1 to 100 places at once; rejected ones have a place too. Without the pictures
    /// of custom emoji, which belong in their messages, and without those of messages the account does not see: deleted for
    /// itself, or of somebody it blocked. A page left empty so is read past, 20 at most: an empty one is not the end while
    /// `hasMore`. Filter by category within a page. Nothing is downloaded.
    async fn attachment_history_page(core, scope_id: U64Text, group_id_hex: String, limit: u32, cursor: Option<U64Text>)
        -> Result<AttachmentPageRead, OpenError>;

    /// Whether a chat's attachments changed since a version. Compare with the one of the first page that is shown.
    async fn attachment_history_version(core, scope_id: U64Text, group_id_hex: String, since: Option<U64Text>)
        -> Result<AttachmentHistoryVersion, OpenError>;

    /// The picture of a reaction with a custom emoji, by the reaction's id. Null without one: show the shortcode. Nothing is
    /// downloaded.
    async fn reaction_attachment(core, scope_id: U64Text, group_id_hex: String, reaction_message_id_hex: String)
        -> Result<Option<AttachmentEntry>, OpenError>;

    /// Makes a plaintext copy of an attachment that is kept here, for something outside the app. `handoffId` is a name of its
    /// own, to cancel it. Release the lease when the copy is no longer needed.
    async fn open_attachment_handoff(core, scope_id: U64Text, group_id_hex: String, target: AttachmentLocalTarget,
        handoff_id: String) -> Result<AttachmentHandoffOpening, OpenError>;

    /// How much is copied. Null when no such copy is being made.
    async fn attachment_handoff_progress(core, scope_id: U64Text, handoff_id: String)
        -> Result<Option<AttachmentHandoffProgress>, OpenError>;

    /// Cancels a copy that is being made. One that is not is no error.
    async fn cancel_attachment_handoff(core, scope_id: U64Text, handoff_id: String) -> Result<(), OpenError>;

    /// Deletes a copy, and tries again for about 90 seconds when that fails. There is no need to wait for it. A lease that is
    /// unknown or released already is no error.
    async fn release_attachment_handoff(core, lease: String) -> Result<AttachmentHandoffReleaseOutcome, OpenError>;

    /// The account's limits.
    async fn attachment_download_policy(core, scope_id: U64Text) -> Result<AttachmentDownloadPolicy, OpenError>;

    /// Saves the account's limits. `automatic` stays on. It fails when another change of the network or of a preference came
    /// meanwhile, or while the account's setup is not finished: nothing is said to be saved that may not be.
    async fn set_attachment_download_policy(core, scope_id: U64Text, policy: AttachmentDownloadPolicy)
        -> Result<(), OpenError>;

    /// What the account's user lets the app download by itself.
    async fn media_auto_download(core, scope_id: U64Text) -> Result<MediaAutoDownloadLevels, OpenError>;

    /// Changes that for one kind of attachment.
    async fn set_media_auto_download(core, scope_id: U64Text, media_type: MediaAutoDownloadType,
        level: MediaAutoDownloadLevel) -> Result<MediaAutoDownloadLevels, OpenError>;

    /// Back to the defaults.
    async fn reset_media_auto_download(core, scope_id: U64Text) -> Result<MediaAutoDownloadLevels, OpenError>;

    /// The web view knows whether there is a connection. Until it says so, nothing is downloaded automatically.
    async fn set_media_connectivity(core, online: bool) -> Result<(), OpenError>;

    /// A GIF at GIPHY that a message names, fetched by the back end: the web view loads nothing from the network. See
    /// media/giphy.rs. Needs no key of GIPHY's.
    async fn remote_gif(core, url: String) -> Result<RemoteGifLoad, CommandError>;

    /// Whether an attached GIF that is kept here plays: it moves, and playing it is no more work than a GIF may make
    /// (pc-media's `gif`). False also for one that is not here, or no longer what `reference` names: it stays a picture.
    async fn attached_gif_plays(core, scope_id: U64Text, group_id_hex: String, target: AttachmentLocalTarget,
        reference: String) -> Result<bool, CommandError>;

    /// What is in a text file or a contact that is kept here, made safe to show (media/read/document.rs). Null when it is
    /// not here, is longer than the app reads (64 KiB of text, 256 KiB of a contact), or is not what it says it is.
    async fn document_preview(core, scope_id: U64Text, group_id_hex: String, target: AttachmentLocalTarget,
        reference: String, format: DocumentFormat) -> Result<Option<DocumentContent>, CommandError>;
}

/// The downloads of one attachment, through the commands below.
struct MdkDownloads<'a> {
    core: &'a Core,
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
}

/// A download followed: the first state, then each change.
struct Followed {
    first: Option<AttachmentTransferStatus>,
    source: TransferSource,
}

impl Follow for Followed {
    async fn next(&mut self) -> Result<Option<AttachmentTransferStatus>, OpenError> {
        if let Some(first) = self.first.take() {
            return Ok(Some(first));
        }
        loop {
            match self.source.recv().await {
                Received::Item(rows) => return Ok(rows.into_iter().next().map(Into::into)),
                // One read failed; the stream goes on.
                Received::Failed(_) => {}
                Received::Ended(None) => return Ok(None),
                Received::Ended(Some(error)) => return Err(error.into()),
            }
        }
    }
}

impl Downloads for MdkDownloads<'_> {
    type Follow = Followed;

    async fn kept(&self) -> Result<AttachmentLocalAsset, OpenError> {
        let assets = attachment_local_assets(
            self.core,
            self.scope_id,
            self.group_id_hex.clone(),
            vec![self.target.clone()],
        )
        .await?;
        Ok(assets.into_iter().next().unwrap_or(AttachmentLocalAsset {
            reference: None,
            byte_count: 0,
        }))
    }

    async fn ask(&self, demand: AttachmentDemand) -> Result<Asked, OpenError> {
        let (core, scope_id, group) = (self.core, self.scope_id, self.group_id_hex.clone());
        let target = self.target.clone();
        Ok(match demand {
            AttachmentDemand::Automatic => Asked::Status(
                request_automatic_attachment(core, scope_id, group, target)
                    .await?
                    .status,
            ),
            AttachmentDemand::Explicit => Asked::Requested(
                request_explicit_attachment(core, scope_id, group, target)
                    .await?
                    .is_some(),
            ),
            AttachmentDemand::Retry => Asked::Requested(
                download_attachment_again(core, scope_id, group, target)
                    .await?
                    .is_some(),
            ),
        })
    }

    async fn follow(&self) -> Result<Followed, OpenError> {
        let group = group_id_from_hex(&self.group_id_hex)?;
        let scope = self.core.session().scope(self.scope_id.into())?;
        let lease = self.core.runtime().lease()?;
        let native = lease
            .runtime
            .subscribe_attachment_transfers(
                &scope.account().account_ref,
                &group,
                vec![self.target.clone().into()],
            )
            .await?;
        let (source, rows) = TransferSource::start(native).await?;
        drop(lease);
        let first = rows.into_iter().next().map(Into::into);
        Ok(Followed { first, source })
    }
}

pub async fn acquire_attachment(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
    demand: Option<AttachmentDemand>,
    preview_byte_limit: Option<u32>,
) -> Result<AttachmentAcquisition, OpenError> {
    group_id_from_hex(&group_id_hex)?;
    let downloads = MdkDownloads {
        core,
        scope_id,
        group_id_hex,
        target,
    };
    acquire::acquire(&downloads, demand, preview_byte_limit.map(u64::from)).await
}

pub async fn attachment_local_assets(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    targets: Vec<AttachmentLocalTarget>,
) -> Result<Vec<AttachmentLocalAsset>, OpenError> {
    let targets = within_limit(targets, "asset lookups")?;
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let account = &scope.account().account_ref;
    let assets = lease
        .runtime
        .attachment_local_assets(account, &group, targets)
        .await?;
    Ok(assets.into_iter().map(Into::into).collect())
}

pub async fn request_automatic_attachment(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
) -> Result<AutomaticAttachmentRequest, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let account = &scope.account().account_ref;
    let requested = lease
        .runtime
        .request_automatic_attachment(account, &group, target.into());
    Ok(requested.await?.into())
}

pub async fn request_explicit_attachment(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
) -> Result<Option<String>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let requested = lease
        .runtime
        .request_explicit_attachment(account, &group, target.into());
    Ok(requested.await?.map(|reference| reference.to_opaque()))
}

pub async fn download_attachment_again(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
) -> Result<Option<String>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let requested = lease
        .runtime
        .download_attachment_again(account, &group, target.into());
    Ok(requested.await?.map(|reference| reference.to_opaque()))
}

pub async fn control_attachment(
    core: &Core,
    scope_id: U64Text,
    reference: String,
    control: AttachmentControl,
) -> Result<bool, OpenError> {
    let reference = AttachmentAssetRef::from_opaque(&reference).map_err(AppError::from)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let controlled = lease
        .runtime
        .control_attachment(account, reference, control.into());
    Ok(controlled.await?)
}

pub async fn attachment_transfer_snapshot(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    targets: Vec<AttachmentLocalTarget>,
) -> Result<AttachmentTransferSnapshot, OpenError> {
    let targets = within_limit(targets, "targets")?;
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let account = &scope.account().account_ref;
    let snapshot = lease
        .runtime
        .attachment_transfer_snapshot(account, &group, targets);
    Ok(snapshot.await?.into())
}

pub async fn open_attachment_transfers(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    targets: Vec<AttachmentLocalTarget>,
    channel: Sink<AttachmentTransferSnapshot>,
) -> Result<OpenedSubscription<AttachmentTransferSnapshot>, OpenError> {
    let targets = within_limit(targets, "targets")?;
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let lease = core.runtime().lease()?;
    let native = lease
        .runtime
        .subscribe_attachment_transfers(&scope.account().account_ref, &group, targets)
        .await?;
    let (source, snapshot) = TransferSource::start(native).await?;
    drop(lease);
    core.registry().open(
        ticket,
        Opening {
            source,
            snapshot,
            commands: (),
            convert: AttachmentTransferSnapshot::from,
            sink: channel,
        },
    )
}

/// Pages left empty that one read of the attachments reads past.
const MAX_EMPTY_PAGES: usize = 20;

pub async fn attachment_history_page(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    limit: u32,
    cursor: Option<U64Text>,
) -> Result<AttachmentPageRead, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let owner = scope.account().account_id_hex.clone();
    let folder = core.runtime().host().app_data().map(Path::to_path_buf);
    let withheld = local(core.runtime(), &scope, move |open, account| {
        Withheld::read(&open.runtime, account, folder.as_deref(), &owner)
    })
    .await?;
    let chat = hex::encode(group.as_slice());
    let lease = core.runtime().lease()?;
    let generation = core.runtime().state().generation;
    let history = &scope.attachments().history;
    let mut cursor = match cursor {
        None => None,
        Some(id) => match history.cursor(generation, id) {
            Some(cursor) => Some(cursor),
            None => return Ok(AttachmentPageRead::CursorMismatch),
        },
    };
    let account = &scope.account().account_ref;
    for hop in 0..=MAX_EMPTY_PAGES {
        let page = lease
            .runtime
            .attachment_history_page(account, &group, limit as usize, cursor);
        let mut read = history.page(generation, page.await?);
        let AttachmentPageRead::Page {
            entries,
            next_cursor,
            ..
        } = &mut read
        else {
            return Ok(read);
        };
        entries.retain(|entry| {
            entry.role == AttachmentRole::Shared
                && !withheld.hides(&chat, &entry.message_id_hex, &entry.sender)
        });
        let next = next_cursor.and_then(|id| history.cursor(generation, id));
        if !entries.is_empty() || next.is_none() || hop == MAX_EMPTY_PAGES {
            return Ok(read);
        }
        cursor = next;
    }
    unreachable!("the last hop answers")
}

pub async fn attachment_history_version(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    since: Option<U64Text>,
) -> Result<AttachmentHistoryVersion, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let generation = core.runtime().state().generation;
    let account = &scope.account().account_ref;
    let current = lease
        .runtime
        .attachment_history_version(account, &group)
        .await?;
    Ok(scope
        .attachments()
        .history
        .version(generation, current, since))
}

pub async fn reaction_attachment(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    reaction_message_id_hex: String,
) -> Result<Option<AttachmentEntry>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let account = &scope.account().account_ref;
    let entry = lease
        .runtime
        .reaction_attachment(account, &group, &reaction_message_id_hex);
    Ok(entry.await?.map(Into::into))
}

pub async fn open_attachment_handoff(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
    handoff_id: String,
) -> Result<AttachmentHandoffOpening, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let open = crate::runtime::OpenRuntime::clone(&lease);
    // A copy can take long, and MDK ends it by itself when the runtime closes: it does not keep suspension waiting.
    drop(lease);
    let system = core.clone();
    let protect = move |path: &std::path::Path| system.platform().protect_file(path);
    let runtime = core.runtime().clone();
    handoff::open(
        scope,
        runtime,
        open,
        group,
        target.into(),
        handoff_id,
        protect,
    )
    .await
}

pub async fn attachment_handoff_progress(
    core: &Core,
    scope_id: U64Text,
    handoff_id: String,
) -> Result<Option<AttachmentHandoffProgress>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    Ok(scope.attachments().handoffs.progress(&handoff_id))
}

pub async fn cancel_attachment_handoff(
    core: &Core,
    scope_id: U64Text,
    handoff_id: String,
) -> Result<(), OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    scope.attachments().handoffs.cancel(&handoff_id);
    Ok(())
}

pub async fn release_attachment_handoff(
    core: &Core,
    lease: String,
) -> Result<AttachmentHandoffReleaseOutcome, OpenError> {
    let handoffs = core
        .session()
        .active_scope()
        .map(|scope| scope.attachments().handoffs.clone());
    Ok(handoff::release(core.runtime().clone(), handoffs, lease).await)
}

pub async fn attachment_download_policy(
    core: &Core,
    scope_id: U64Text,
) -> Result<AttachmentDownloadPolicy, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
    let account = &scope.account().account_ref;
    let policy = lease.runtime.attachment_download_policy(account);
    Ok(policy.await?.into())
}

pub async fn set_attachment_download_policy(
    core: &Core,
    scope_id: U64Text,
    policy: AttachmentDownloadPolicy,
) -> Result<(), OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    drop(lease);
    let limits = Limits {
        account: scope.account().account_id_hex.clone(),
        policy,
    };
    Ok(core.attachments().bridge.synchronize(Some(limits)).await?)
}

pub async fn media_auto_download(
    core: &Core,
    scope_id: U64Text,
) -> Result<MediaAutoDownloadLevels, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_id_hex;
    Ok(core.attachments().auto_download.levels(account))
}

pub async fn set_media_auto_download(
    core: &Core,
    scope_id: U64Text,
    media_type: MediaAutoDownloadType,
    level: MediaAutoDownloadLevel,
) -> Result<MediaAutoDownloadLevels, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_id_hex;
    let levels = core
        .attachments()
        .auto_download
        .set_level(account, media_type, level);
    core.attachments().changed();
    Ok(levels)
}

pub async fn reset_media_auto_download(
    core: &Core,
    scope_id: U64Text,
) -> Result<MediaAutoDownloadLevels, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let levels = core
        .attachments()
        .auto_download
        .reset(&scope.account().account_id_hex);
    core.attachments().changed();
    Ok(levels)
}

pub async fn set_media_connectivity(core: &Core, online: bool) -> Result<(), OpenError> {
    // A system that says which network it is, is believed instead: Android (src-tauri/src/plugins/background).
    if core.network().told_by_system() {
        return Ok(());
    }
    let attachments = core.attachments();
    if attachments
        .auto_download
        .set_networks(MediaNetwork::unknown(online))
    {
        attachments.changed();
    }
    Ok(())
}

pub async fn remote_gif(core: &Core, url: String) -> Result<RemoteGifLoad, CommandError> {
    Ok(giphy::load(core.people().transport(), &url).await)
}

pub async fn attached_gif_plays(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
    reference: String,
) -> Result<bool, CommandError> {
    let bytes = serve::whole(
        core.runtime(),
        core.session(),
        scope_id,
        group_id_hex,
        target,
        reference,
        MAX_ATTACHED_GIF_BYTES,
    )
    .await;
    Ok(bytes.is_some_and(|bytes| pc_media::gif::attached_gif_plays(&bytes)))
}

pub async fn document_preview(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
    reference: String,
    format: DocumentFormat,
) -> Result<Option<DocumentContent>, CommandError> {
    let bytes = serve::whole(
        core.runtime(),
        core.session(),
        scope_id,
        group_id_hex,
        target,
        reference,
        format.max_bytes(),
    )
    .await;
    Ok(bytes.and_then(|bytes| document::read_document(&bytes, format)))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::{
        api::app::AppInfo,
        ports::{CoreEvent, Network},
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    /// Android once its callbacks run.
    struct SystemTells;

    impl Network for SystemTells {
        fn told_by_system(&self) -> bool {
            true
        }
    }

    /// A core that asks nothing of its runtime.
    fn builder() -> crate::CoreBuilder {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            about,
            Arc::new(|_: CoreEvent| {}),
        )
    }

    fn pictures_come(core: &Core) -> bool {
        let downloads = &core.attachments().auto_download;
        downloads.allows_now(&"aa".repeat(32), MediaAutoDownloadType::Image)
    }

    #[tokio::test]
    async fn the_pages_word_about_the_connection_counts_where_the_system_says_nothing() {
        let core = builder().build();
        assert!(!pictures_come(&core), "nothing is known yet");
        set_media_connectivity(&core, true).await.expect("told");
        assert!(pictures_come(&core));
        set_media_connectivity(&core, false).await.expect("told");
        assert!(!pictures_come(&core));
    }

    #[tokio::test]
    async fn a_system_that_tells_of_its_networks_is_believed_instead_of_the_page() {
        let core = builder().network(Arc::new(SystemTells)).build();
        set_media_connectivity(&core, true).await.expect("told");
        assert!(!pictures_come(&core), "the system has said nothing yet");
    }
}
