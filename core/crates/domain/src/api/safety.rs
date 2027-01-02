// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/user_blocks.rs, moderation.rs,
// history_notice.rs and product_analytics.rs (the consent). The live recovery status is
// whitenoise-mac/whitenoise-mac/Features/Safety/AccountRecoveryStatusViewModel.swift and HistoryNoticesViewModel.swift.
//! Blocking, reports, notices and the diagnostics consent. Commands about an account name the scope they are for, as those in
//! messages.rs do. See docs/safety.md.

use marmot_app::AppError;

use super::{
    chats::until_scope_closes,
    messages::{for_user, local, message_id},
};
use crate::{
    Core,
    conversation::timeline_record,
    error::CommandError,
    ids::{group_id_from_hex, optional_message_id_hex},
    runtime::{OpenRuntime, RuntimeLease},
    safety::recovery::RecoverySource,
    subscriptions::Opening,
};
pub use crate::{
    api::Sink,
    conversation::TimelineMessageRecord,
    ipc::U64Text,
    messages::SendSummary,
    safety::{
        AccountRecoveryStatus, BlockListSnapshot, BlockedUser, ContentReportPage, HistoryNotice,
        ModerationReportOrigin, ModerationReportOutcome, ReportDismissalPage, ReportReason,
        UsageDiagnosticsSettings, UsageDiagnosticsStatus,
    },
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ safety as safety_api;
    /// Blocks a person, with the account's published block list. Blocking oneself does nothing. `BlockPublicationUncertain`:
    /// a relay may have it; only the same change again can tell, and others are refused until then.
    async fn block_user(core, scope_id: U64Text, user_account_id_hex: String) -> Result<(), OpenError>;

    /// Takes a block back, with the same errors.
    async fn unblock_user(core, scope_id: U64Text, user_account_id_hex: String) -> Result<(), OpenError>;

    /// The people the account blocks.
    async fn get_blocked_users(core, scope_id: U64Text) -> Result<Vec<BlockedUser>, OpenError>;

    /// Whether the account blocks a person.
    async fn is_user_blocked(core, scope_id: U64Text, user_account_id_hex: String) -> Result<bool, OpenError>;

    /// Follows the block list. When it ends or fails, keep what was last shown: a person known to be blocked must not show
    /// because the list cannot be read.
    async fn open_blocked_users(core, scope_id: U64Text, channel: Sink<BlockListSnapshot>)
        -> Result<OpenedSubscription<BlockListSnapshot>, OpenError>;

    /// Reports a message inside its group, where the members can read it. Not for a direct chat: it would reach only the person
    /// it is about.
    async fn report_message(core, scope_id: U64Text, group_id_hex: String, message_id_hex: String, reason: ReportReason,
        explanation: String) -> Result<SendSummary, OpenError>;

    /// Dismisses reports, as an admin.
    async fn dismiss_reports(core, scope_id: U64Text, group_id_hex: String, report_ids_hex: Vec<String>,
        explanation: String) -> Result<SendSummary, OpenError>;

    /// The group's reports, or those of one message. `after` is `nextCursor` of the page before.
    async fn content_reports(core, scope_id: U64Text, group_id_hex: String, message_id_hex: Option<String>,
        after: Option<String>, limit: u32) -> Result<ContentReportPage, OpenError>;

    /// The message a report is about. None when it is not stored here.
    async fn reported_message(core, scope_id: U64Text, group_id_hex: String, message_id_hex: String)
        -> Result<Option<TimelineMessageRecord>, OpenError>;

    /// The dismissals of one report.
    async fn report_dismissals(core, scope_id: U64Text, group_id_hex: String, report_id_hex: String,
        after: Option<String>, limit: u32) -> Result<ReportDismissalPage, OpenError>;

    /// Reports a person privately to the moderation team: the person, the reason and the explanation, and nothing about a chat
    /// or a message. `ModerationReportingNotConfigured` when there is no team to report to, as `moderationReportingAvailable`
    /// says.
    async fn submit_moderation_report(core, scope_id: U64Text, reported_pubkey: String, reason: ReportReason,
        explanation: String, origin: ModerationReportOrigin) -> Result<ModerationReportOutcome, OpenError>;

    /// Whether there is a moderation team to report to. Blocking needs none.
    async fn moderation_reporting_available(core) -> Result<bool, OpenError>;

    /// The account's "history may be incomplete" notices, oldest first.
    async fn history_notices(core, scope_id: U64Text) -> Result<Vec<HistoryNotice>, OpenError>;

    /// Dismisses a notice: the user accepts that this history may be incomplete. False when its id is no longer current: read the
    /// notices again.
    async fn dismiss_history_notice(core, scope_id: U64Text, notice_id: String) -> Result<bool, OpenError>;

    /// What MDK is fetching at this moment. For a screen, follow `openRecoveryStatus`: this one flickers.
    async fn account_recovery_status(core, scope_id: U64Text) -> Result<AccountRecoveryStatus, OpenError>;

    /// Follows the notices, and what has been catching up for two seconds without a break.
    async fn open_recovery_status(core, scope_id: U64Text, channel: Sink<AccountRecoveryStatus>)
        -> Result<OpenedSubscription<AccountRecoveryStatus>, OpenError>;

    /// What was answered to sharing usage and diagnostics. For the device, not for an account.
    async fn usage_diagnostics_settings(core) -> Result<UsageDiagnosticsSettings, OpenError>;

    /// Answers it, and gives the answer as it was stored. Closing the question without an answer is a "no".
    async fn set_usage_diagnostics_consent(core, enabled: bool) -> Result<UsageDiagnosticsSettings, OpenError>;

    /// What the exporters do. This app has no destination for them, whatever was answered.
    async fn usage_diagnostics_status(core) -> Result<UsageDiagnosticsStatus, OpenError>;
}

pub async fn block_user(
    core: &Core,
    scope_id: U64Text,
    user_account_id_hex: String,
) -> Result<(), OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let blocked = lease.runtime.block_user(account, &user_account_id_hex);
    Ok(blocked.await?)
}

pub async fn unblock_user(
    core: &Core,
    scope_id: U64Text,
    user_account_id_hex: String,
) -> Result<(), OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let unblocked = lease.runtime.unblock_user(account, &user_account_id_hex);
    Ok(unblocked.await?)
}

pub async fn get_blocked_users(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<BlockedUser>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let users = local(core.runtime(), &scope, |open, account| {
        open.runtime.get_blocked_users(account)
    })
    .await?;
    Ok(users.into_iter().map(Into::into).collect())
}

pub async fn is_user_blocked(
    core: &Core,
    scope_id: U64Text,
    user_account_id_hex: String,
) -> Result<bool, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    local(core.runtime(), &scope, move |open, account| {
        open.runtime.is_user_blocked(account, &user_account_id_hex)
    })
    .await
}

pub async fn open_blocked_users(
    core: &Core,
    scope_id: U64Text,
    channel: Sink<BlockListSnapshot>,
) -> Result<OpenedSubscription<BlockListSnapshot>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let source = local(core.runtime(), &scope, |open, account| {
        open.runtime.subscribe_blocked_users(account)
    })
    .await?;
    core.registry().open(
        ticket,
        Opening {
            snapshot: source.snapshot.clone(),
            commands: (),
            source,
            convert: BlockListSnapshot::from,
            sink: channel,
        },
    )
}

pub async fn report_message(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
    reason: ReportReason,
    explanation: String,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(message_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let sent = lease.runtime.report_message(
        &scope.account().account_ref,
        &group,
        &target,
        reason.into(),
        &explanation,
    );
    Ok(sent.await?.into())
}

pub async fn dismiss_reports(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    report_ids_hex: Vec<String>,
    explanation: String,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = lease
        .runtime
        .dismiss_reports(account, &group, report_ids_hex, &explanation);
    Ok(sent.await?.into())
}

pub async fn content_reports(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: Option<String>,
    after: Option<String>,
    limit: u32,
) -> Result<ContentReportPage, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let message = optional_message_id_hex(message_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let page = local(core.runtime(), &scope, move |open, account| {
        open.runtime.content_reports(
            account,
            &group,
            message.as_deref(),
            after.as_deref(),
            limit as usize,
        )
    })
    .await?;
    Ok(page.into())
}

pub async fn reported_message(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
) -> Result<Option<TimelineMessageRecord>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let id = message_id(message_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let owner = scope.account().account_id_hex.clone();
    local(core.runtime(), &scope, move |open, account| {
        let message = open.runtime.reported_message(account, &group, &id)?;
        // Parsing the Markdown is work for this thread too.
        Ok(message
            .as_ref()
            .map(|row| timeline_record(row, Some(&owner))))
    })
    .await
}

pub async fn report_dismissals(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    report_id_hex: String,
    after: Option<String>,
    limit: u32,
) -> Result<ReportDismissalPage, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let page = local(core.runtime(), &scope, move |open, account| {
        open.runtime.report_dismissals(
            account,
            &group,
            &report_id_hex,
            after.as_deref(),
            limit as usize,
        )
    })
    .await?;
    Ok(page.into())
}

pub async fn submit_moderation_report(
    core: &Core,
    scope_id: U64Text,
    reported_pubkey: String,
    reason: ReportReason,
    explanation: String,
    origin: ModerationReportOrigin,
) -> Result<ModerationReportOutcome, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let submitted = lease.runtime.submit_moderation_report(
        &scope.account().account_ref,
        &reported_pubkey,
        reason.into(),
        &explanation,
        origin.into(),
    );
    Ok(submitted.await?.into())
}

pub async fn moderation_reporting_available(core: &Core) -> Result<bool, OpenError> {
    device(core.runtime().lease()?, |open| {
        Ok(open.runtime.moderation_reporting_available())
    })
    .await
}

pub async fn history_notices(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<HistoryNotice>, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let notices = lease.runtime.history_notices(account).await?;
    Ok(notices.into_iter().map(Into::into).collect())
}

pub async fn dismiss_history_notice(
    core: &Core,
    scope_id: U64Text,
    notice_id: String,
) -> Result<bool, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let dismissed = lease.runtime.dismiss_history_notice(account, &notice_id);
    Ok(dismissed.await?)
}

pub async fn account_recovery_status(
    core: &Core,
    scope_id: U64Text,
) -> Result<AccountRecoveryStatus, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let status = lease.runtime.account_recovery_status(account);
    Ok(status.await?.into())
}

pub async fn open_recovery_status(
    core: &Core,
    scope_id: U64Text,
    channel: Sink<AccountRecoveryStatus>,
) -> Result<OpenedSubscription<AccountRecoveryStatus>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let lease = core.runtime().lease()?;
    let opening = RecoverySource::open(lease.runtime.clone(), scope.account().clone());
    let (source, snapshot) = Box::pin(until_scope_closes(&scope, opening)).await??;
    drop(lease);
    core.registry().open(
        ticket,
        Opening {
            snapshot,
            commands: (),
            source,
            convert: AccountRecoveryStatus::from,
            sink: channel,
        },
    )
}

pub async fn usage_diagnostics_settings(
    core: &Core,
) -> Result<UsageDiagnosticsSettings, OpenError> {
    let settings = device(core.runtime().lease()?, |open| {
        open.runtime.usage_diagnostics_settings()
    })
    .await?;
    Ok(settings.into())
}

pub async fn set_usage_diagnostics_consent(
    core: &Core,
    enabled: bool,
) -> Result<UsageDiagnosticsSettings, OpenError> {
    let settings = device(core.runtime().lease_for_user().await?, move |open| {
        open.runtime.set_usage_diagnostics_consent(enabled)
    })
    .await?;
    Ok(settings.into())
}

pub async fn usage_diagnostics_status(core: &Core) -> Result<UsageDiagnosticsStatus, OpenError> {
    let status = device(core.runtime().lease()?, |open| {
        Ok(open.runtime.usage_diagnostics_status())
    })
    .await?;
    Ok(status.into())
}

/// A call about the device, off the async threads.
async fn device<T: Send + 'static>(
    lease: RuntimeLease<OpenRuntime>,
    call: impl FnOnce(&OpenRuntime) -> Result<T, AppError> + Send + 'static,
) -> Result<T, OpenError> {
    let open = OpenRuntime::clone(&lease);
    let answer = tokio::task::spawn_blocking(move || call(&open))
        .await
        .map_err(|_| CommandError::Runtime {
            details: "a call about the device stopped".to_owned(),
        })?;
    drop(lease);
    Ok(answer?)
}

#[cfg(test)]
#[path = "safety_tests.rs"]
mod command_tests;
