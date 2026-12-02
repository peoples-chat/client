// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/user_blocks.rs, moderation.rs,
// history_notice.rs and product_analytics.rs (the consent). The live recovery status is
// whitenoise-mac/whitenoise-mac/Features/Safety/AccountRecoveryStatusViewModel.swift and HistoryNoticesViewModel.swift.
//! Blocking, reports, notices and the diagnostics consent. Commands about an account name the scope they are for, as those in
//! messages.rs do. See docs/safety.md.

use marmot_app::AppError;
use tauri::State;

use super::{
    chats::until_scope_closes,
    messages::{for_user, local, message_id},
};
use crate::{
    conversation::{TimelineMessageRecord, timeline_record},
    error::CommandError,
    ids::{group_id_from_hex, optional_message_id_hex},
    ipc::U64Text,
    messages::SendSummary,
    runtime::{AppRuntime, OpenRuntime, RuntimeLease},
    safety::{
        AccountRecoveryStatus, BlockListSnapshot, BlockedUser, ContentReportPage, HistoryNotice,
        ModerationReportOrigin, ModerationReportOutcome, ReportDismissalPage, ReportReason,
        UsageDiagnosticsSettings, UsageDiagnosticsStatus,
        recovery::RecoverySource,
    },
    scope::SessionState,
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// Blocks a person, with the account's published block list. Blocking oneself does nothing. `BlockPublicationUncertain`:
/// a relay may have it; only the same change again can tell, and others are refused until then.
#[tauri::command]
#[specta::specta]
pub async fn block_user(
    scope_id: U64Text,
    user_account_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let blocked = lease.runtime.block_user(account, &user_account_id_hex);
    Ok(blocked.await?)
}

/// Takes a block back, with the same errors.
#[tauri::command]
#[specta::specta]
pub async fn unblock_user(
    scope_id: U64Text,
    user_account_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let unblocked = lease.runtime.unblock_user(account, &user_account_id_hex);
    Ok(unblocked.await?)
}

/// The people the account blocks.
#[tauri::command]
#[specta::specta]
pub async fn get_blocked_users(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<BlockedUser>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let users = local(&runtime, &scope, |open, account| {
        open.runtime.get_blocked_users(account)
    })
    .await?;
    Ok(users.into_iter().map(Into::into).collect())
}

/// Whether the account blocks a person.
#[tauri::command]
#[specta::specta]
pub async fn is_user_blocked(
    scope_id: U64Text,
    user_account_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let scope = session.scope(scope_id.into())?;
    local(&runtime, &scope, move |open, account| {
        open.runtime.is_user_blocked(account, &user_account_id_hex)
    })
    .await
}

/// Follows the block list. When it ends or fails, keep what was last shown: a person known to be blocked must not show
/// because the list cannot be read.
#[tauri::command]
#[specta::specta]
pub async fn open_blocked_users(
    scope_id: U64Text,
    channel: SubscriptionChannel<BlockListSnapshot>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<BlockListSnapshot>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let source = local(&runtime, &scope, |open, account| {
        open.runtime.subscribe_blocked_users(account)
    })
    .await?;
    registry.open(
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

/// Reports a message inside its group, where the members can read it. Not for a direct chat: it would reach only the person
/// it is about.
#[tauri::command]
#[specta::specta]
pub async fn report_message(
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
    reason: ReportReason,
    explanation: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(message_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let sent = lease.runtime.report_message(
        &scope.account().account_ref,
        &group,
        &target,
        reason.into(),
        &explanation,
    );
    Ok(sent.await?.into())
}

/// Dismisses reports, as an admin.
#[tauri::command]
#[specta::specta]
pub async fn dismiss_reports(
    scope_id: U64Text,
    group_id_hex: String,
    report_ids_hex: Vec<String>,
    explanation: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = lease
        .runtime
        .dismiss_reports(account, &group, report_ids_hex, &explanation);
    Ok(sent.await?.into())
}

/// The group's reports, or those of one message. `after` is `nextCursor` of the page before.
#[tauri::command]
#[specta::specta]
pub async fn content_reports(
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: Option<String>,
    after: Option<String>,
    limit: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ContentReportPage, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let message = optional_message_id_hex(message_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let page = local(&runtime, &scope, move |open, account| {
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

/// The message a report is about. None when it is not stored here.
#[tauri::command]
#[specta::specta]
pub async fn reported_message(
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<TimelineMessageRecord>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let id = message_id(message_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    local(&runtime, &scope, move |open, account| {
        let message = open.runtime.reported_message(account, &group, &id)?;
        // Parsing the Markdown is work for this thread too.
        Ok(message.as_ref().map(timeline_record))
    })
    .await
}

/// The dismissals of one report.
#[tauri::command]
#[specta::specta]
pub async fn report_dismissals(
    scope_id: U64Text,
    group_id_hex: String,
    report_id_hex: String,
    after: Option<String>,
    limit: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ReportDismissalPage, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let page = local(&runtime, &scope, move |open, account| {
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

/// Reports a person privately to the moderation team: the person, the reason and the explanation, and nothing about a chat
/// or a message. `ModerationReportingNotConfigured` when there is no team to report to, as `moderationReportingAvailable`
/// says.
#[tauri::command]
#[specta::specta]
pub async fn submit_moderation_report(
    scope_id: U64Text,
    reported_pubkey: String,
    reason: ReportReason,
    explanation: String,
    origin: ModerationReportOrigin,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ModerationReportOutcome, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let submitted = lease.runtime.submit_moderation_report(
        &scope.account().account_ref,
        &reported_pubkey,
        reason.into(),
        &explanation,
        origin.into(),
    );
    Ok(submitted.await?.into())
}

/// Whether there is a moderation team to report to. Blocking needs none.
#[tauri::command]
#[specta::specta]
pub async fn moderation_reporting_available(
    runtime: State<'_, AppRuntime>,
) -> Result<bool, OpenError> {
    device(runtime.lease()?, |open| {
        Ok(open.runtime.moderation_reporting_available())
    })
    .await
}

/// The account's "history may be incomplete" notices, oldest first.
#[tauri::command]
#[specta::specta]
pub async fn history_notices(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<HistoryNotice>, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let notices = lease.runtime.history_notices(account).await?;
    Ok(notices.into_iter().map(Into::into).collect())
}

/// Dismisses a notice: the user accepts that this history may be incomplete. False when its id is no longer current: read the
/// notices again.
#[tauri::command]
#[specta::specta]
pub async fn dismiss_history_notice(
    scope_id: U64Text,
    notice_id: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let dismissed = lease.runtime.dismiss_history_notice(account, &notice_id);
    Ok(dismissed.await?)
}

/// What MDK is fetching at this moment. For a screen, follow `openRecoveryStatus`: this one flickers.
#[tauri::command]
#[specta::specta]
pub async fn account_recovery_status(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AccountRecoveryStatus, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let status = lease.runtime.account_recovery_status(account);
    Ok(status.await?.into())
}

/// Follows the notices, and what has been catching up for two seconds without a break.
#[tauri::command]
#[specta::specta]
pub async fn open_recovery_status(
    scope_id: U64Text,
    channel: SubscriptionChannel<AccountRecoveryStatus>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<AccountRecoveryStatus>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let lease = runtime.lease()?;
    let opening = RecoverySource::open(lease.runtime.clone(), scope.account().clone());
    let (source, snapshot) = Box::pin(until_scope_closes(&scope, opening)).await??;
    drop(lease);
    registry.open(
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

/// What was answered to sharing usage and diagnostics. For the device, not for an account.
#[tauri::command]
#[specta::specta]
pub async fn usage_diagnostics_settings(
    runtime: State<'_, AppRuntime>,
) -> Result<UsageDiagnosticsSettings, OpenError> {
    let settings = device(runtime.lease()?, |open| {
        open.runtime.usage_diagnostics_settings()
    })
    .await?;
    Ok(settings.into())
}

/// Answers it, and gives the answer as it was stored. Closing the question without an answer is a "no".
#[tauri::command]
#[specta::specta]
pub async fn set_usage_diagnostics_consent(
    enabled: bool,
    runtime: State<'_, AppRuntime>,
) -> Result<UsageDiagnosticsSettings, OpenError> {
    let settings = device(runtime.lease_for_user().await?, move |open| {
        open.runtime.set_usage_diagnostics_consent(enabled)
    })
    .await?;
    Ok(settings.into())
}

/// What the exporters do. This app has no destination for them, whatever was answered.
#[tauri::command]
#[specta::specta]
pub async fn usage_diagnostics_status(
    runtime: State<'_, AppRuntime>,
) -> Result<UsageDiagnosticsStatus, OpenError> {
    let status = device(runtime.lease()?, |open| {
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

area_commands!($ safety [
    block_user,
    unblock_user,
    get_blocked_users,
    is_user_blocked,
    open_blocked_users,
    report_message,
    dismiss_reports,
    content_reports,
    reported_message,
    report_dismissals,
    submit_moderation_report,
    moderation_reporting_available,
    history_notices,
    dismiss_history_notice,
    account_recovery_status,
    open_recovery_status,
    usage_diagnostics_settings,
    set_usage_diagnostics_consent,
    usage_diagnostics_status,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../safety/command_tests.rs"]
mod command_tests;
