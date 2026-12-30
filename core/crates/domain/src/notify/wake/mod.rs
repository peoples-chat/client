// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/NotificationServiceWakeCoordinator.swift (one wake's session:
// open, start, collect, read the policy, decide, close) and NotificationServiceProjection.swift
// (NotificationServiceStorageReader).
//! The wake collector: a short second runtime on the app's folder, with the transport cursor **Frozen**, that collects
//! what a push woke the phone for and decides what to show. The iOS notification extension calls it through the C
//! functions in `ffi.rs`. See docs/notifications.md.

use std::{
    collections::{BTreeSet, HashMap},
    path::PathBuf,
    time::{Duration, Instant},
};

use marmot_app::{BackgroundNotificationCollection, CursorPersistence, NotificationWakeSource};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{
    ipc::redact,
    notify::{
        NotificationPresentation, ServiceDecision,
        policy::{ServiceInputs, account_refs_requiring_archived_lookup, service_decision},
        preferences::{MdkMute, PreferencesSnapshot, PreferencesStore, effective_mode},
        projection::{UnreadTotals, application_badge_count},
        service::{
            MAX_WAKE_WAIT_MS, MINIMUM_BADGE_SCAN_REMAINING, PROACTIVE_EXPIRATION, WakeOutcome,
            archived_chat_key, archived_chat_keys, effective_collection_wait_ms,
            memoizing_local_notifications_enabled,
        },
    },
    people::nicknames::{NicknameSnapshot, Nicknames},
    runtime::{MarmotHost, OpenRuntime, RuntimeConfig, RuntimeErrorCode, RuntimeHost},
};

/// What woke the app.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WakeSource {
    ApnsNse,
    FcmDataMessage,
    AndroidForegroundService,
    ManualCatchUp,
}

impl From<WakeSource> for NotificationWakeSource {
    fn from(value: WakeSource) -> Self {
        match value {
            WakeSource::ApnsNse => Self::ApnsNse,
            WakeSource::FcmDataMessage => Self::FcmDataMessage,
            WakeSource::AndroidForegroundService => Self::AndroidForegroundService,
            WakeSource::ManualCatchUp => Self::ManualCatchUp,
        }
    }
}

/// One notification with its English words, for a caller that has no translation.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WakeNotification {
    pub presentation: NotificationPresentation,
    pub title: String,
    pub body: String,
}
redact!(WakeNotification);

impl From<NotificationPresentation> for WakeNotification {
    fn from(presentation: NotificationPresentation) -> Self {
        Self {
            title: presentation.title.english(),
            body: presentation.body.english(),
            presentation,
        }
    }
}

/// What a wake answers. With `primary` absent, the alert shows the generic words; with `quiet`, without sound.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WakeReport {
    pub outcome: WakeOutcome,
    /// The alert that woke the app becomes this.
    pub primary: Option<WakeNotification>,
    /// Added without sound.
    pub additional: Vec<WakeNotification>,
    /// Deliver the alert with the generic words and no sound: everything was held back.
    pub quiet: bool,
    /// The app icon's number, when there was time to count it.
    #[specta(type = Option<u32>)]
    pub application_badge_count: Option<u64>,
    /// The generic words, for the alert when `primary` is absent.
    pub fallback_title: String,
    pub fallback_body: String,
}
redact!(WakeReport);

impl WakeReport {
    pub fn new(outcome: WakeOutcome) -> Self {
        let (title, body) = crate::notify::projection::generic_content_text();
        Self {
            outcome,
            primary: None,
            additional: Vec::new(),
            quiet: false,
            application_badge_count: None,
            fallback_title: title.english(),
            fallback_body: body.english(),
        }
    }

    pub fn decided(decision: ServiceDecision, badge: Option<u64>) -> Self {
        let mut report = Self::new(WakeOutcome::from(&decision));
        report.application_badge_count = badge;
        match decision {
            ServiceDecision::Decorate {
                primary,
                additional,
            } => {
                report.primary = Some((*primary).into());
                report.additional = additional.into_iter().map(Into::into).collect();
            }
            ServiceDecision::DeliverQuietly => report.quiet = true,
            ServiceDecision::Fallback => {}
        }
        report
    }
}

/// How one wake runs.
#[derive(Clone)]
pub struct WakeOptions {
    /// The folder that holds MDK's folder and the notification preferences.
    pub app_data: PathBuf,
    pub config: RuntimeConfig,
    pub source: WakeSource,
    pub max_wait_ms: u32,
    /// After this the wake stops waiting, closes and answers what it has.
    pub budget: Duration,
}

impl WakeOptions {
    /// The app's own configuration, with the cursor frozen: a wake that had a fraction of a second must never move
    /// MDK's durable cursor past events it did not receive.
    pub fn new(app_data: PathBuf, config: RuntimeConfig, source: WakeSource) -> Self {
        Self {
            app_data,
            config: RuntimeConfig {
                cursor: CursorPersistence::Frozen,
                ..config
            },
            source,
            max_wait_ms: MAX_WAKE_WAIT_MS,
            budget: PROACTIVE_EXPIRATION,
        }
    }
}

/// Opens a runtime, collects, decides, and closes the runtime again whatever happened. Only ids, counts and the
/// outcome would be fit for a log: nothing here logs.
pub async fn collect(options: WakeOptions) -> WakeReport {
    let started = Instant::now();
    let host = MarmotHost::new(Some(options.app_data.clone()), options.config.clone());
    let open = match host.open().await {
        Ok(open) => open,
        Err(error) => {
            return WakeReport::new(match error.code {
                RuntimeErrorCode::RuntimeBusy | RuntimeErrorCode::RuntimeOwnershipContention => {
                    WakeOutcome::RuntimeOwnershipContention
                }
                _ => WakeOutcome::Failed,
            });
        }
    };
    let remaining = options.budget.saturating_sub(started.elapsed());
    let report = match tokio::time::timeout(remaining, run(&host, &open, &options, started)).await {
        Ok(report) => report,
        Err(_) => WakeReport::new(WakeOutcome::Expired),
    };
    host.close(open).await;
    report
}

async fn run(
    host: &MarmotHost,
    open: &OpenRuntime,
    options: &WakeOptions,
    started: Instant,
) -> WakeReport {
    if host.start(open).await.is_err() {
        return WakeReport::new(WakeOutcome::Failed);
    }
    let wait = effective_collection_wait_ms(options.max_wait_ms, options.budget, started.elapsed());
    let collection = open
        .runtime
        .collect_notifications_after_wake(wait, options.source.into())
        .await;
    let preferences = PreferencesStore::in_folder(&options.app_data).snapshot();
    // The names the user gave to others, which a wake reads as the app wrote them.
    let names = Nicknames::in_folder(&options.app_data).snapshot();
    let reads = StorageReads::new(open).named(names);
    let decision = decide(&collection, &preferences, &reads);
    let badge = (collection.status != marmot_app::NotificationCollectionStatus::Failed
        && options.budget.saturating_sub(started.elapsed()) >= MINIMUM_BADGE_SCAN_REMAINING)
        .then(|| reads.badge())
        .flatten();
    WakeReport::decided(decision, badge)
}

/// What a wake reads from MDK's storage, behind a trait so the decision can be tested without one.
pub trait WakeReads {
    /// The account's switch. None when it cannot be read.
    fn local_notifications_enabled(&self, account_ref: &str) -> Option<bool>;
    fn chat_mute(&self, account_ref: &str, group_id_hex: &str) -> Option<MdkMute>;
    /// Every chat of the account with whether it is archived. None when the list cannot be read.
    fn chats(&self, account_ref: &str) -> Option<Vec<(String, bool)>>;
    /// What the account (`receiver_id_hex`) calls somebody on this device (`people/nicknames.rs`). It goes before
    /// their own name.
    fn nickname(&self, _receiver_id_hex: &str, _person_id_hex: &str) -> Option<String> {
        None
    }
}

/// MDK's reads over an open runtime. The local notifications of the running app read the same.
pub struct StorageReads<'a> {
    open: &'a OpenRuntime,
    names: NicknameSnapshot,
}

impl<'a> StorageReads<'a> {
    pub fn new(open: &'a OpenRuntime) -> Self {
        Self {
            open,
            names: NicknameSnapshot::default(),
        }
    }

    /// With the names the user gave to others, as they were read.
    #[must_use]
    pub fn named(mut self, names: NicknameSnapshot) -> Self {
        self.names = names;
        self
    }

    pub fn badge(&self) -> Option<u64> {
        let summaries = self.open.app.account_unread_summary().ok()?;
        Some(application_badge_count(summaries.iter().map(|summary| {
            UnreadTotals {
                unread_count: summary.unread_count,
                attention_only_conversations: summary.attention_only_conversations,
                has_unread: summary.has_unread,
            }
        })))
    }
}

impl WakeReads for StorageReads<'_> {
    fn nickname(&self, receiver_id_hex: &str, person_id_hex: &str) -> Option<String> {
        self.names.of(receiver_id_hex, person_id_hex)
    }

    fn local_notifications_enabled(&self, account_ref: &str) -> Option<bool> {
        self.open
            .runtime
            .notification_settings(account_ref)
            .map(|settings| settings.local_notifications_enabled)
            .ok()
    }

    fn chat_mute(&self, account_ref: &str, group_id_hex: &str) -> Option<MdkMute> {
        let settings = self
            .open
            .runtime
            .chat_notification_settings(account_ref, group_id_hex)
            .ok()?;
        Some(MdkMute {
            muted: settings.muted,
            muted_until_ms: settings.muted_until_ms,
        })
    }

    fn chats(&self, account_ref: &str) -> Option<Vec<(String, bool)>> {
        let rows = self.open.runtime.chat_list(account_ref, true).ok()?;
        Some(
            rows.into_iter()
                .map(|row| (row.group_id_hex, row.archived))
                .collect(),
        )
    }
}

/// The decision of one wake, from what it collected and what it read.
pub fn decide(
    collection: &BackgroundNotificationCollection,
    preferences: &PreferencesSnapshot,
    reads: &dyn WakeReads,
) -> ServiceDecision {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        });
    // The chat's mode needs its account reference for MDK's mute, but the mode is asked by account id.
    let account_refs: HashMap<&str, &str> = collection
        .notifications
        .iter()
        .map(|update| (update.account_id_hex.as_str(), update.account_ref.as_str()))
        .collect();
    let mutes = std::cell::RefCell::new(HashMap::<(String, String), Option<MdkMute>>::new());
    let notify_mode = |account_id_hex: &str, group_id_hex: &str| {
        let mute = *mutes
            .borrow_mut()
            .entry((account_id_hex.to_owned(), group_id_hex.to_owned()))
            .or_insert_with(|| {
                account_refs
                    .get(account_id_hex)
                    .and_then(|account_ref| reads.chat_mute(account_ref, group_id_hex))
            });
        // A mute that cannot be read is a mute: it fails safe, as the preferences do.
        let mute = mute.unwrap_or(MdkMute {
            muted: true,
            muted_until_ms: None,
        });
        effective_mode(preferences, account_id_hex, group_id_hex, mute, now_ms)
    };
    let enabled = memoizing_local_notifications_enabled(|account_ref| {
        reads.local_notifications_enabled(account_ref).ok_or(())
    });
    let nickname = |receiver: &str, person: &str| reads.nickname(receiver, person);
    let mut inputs = ServiceInputs {
        local_notifications_enabled: &enabled,
        notify_mode: &notify_mode,
        mentions_break_through_mute: preferences.mentions_break_through_mute(),
        preview_mode: preferences.preview_mode(),
        nickname: &nickname,
        ..Default::default()
    };
    let needs_archive: BTreeSet<String> =
        account_refs_requiring_archived_lookup(collection, &inputs);
    let archived = archived_chat_keys(
        needs_archive
            .iter()
            .filter_map(|account| Some((account.as_str(), reads.chats(account)?))),
    );
    let is_archived = |account_ref: &str, group_id_hex: &str| {
        archived.contains(&archived_chat_key(account_ref, group_id_hex))
    };
    inputs.is_archived = &is_archived;
    service_decision(collection, &inputs)
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
