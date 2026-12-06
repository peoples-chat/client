// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/AttachmentHandoff.swift and
// whitenoise-mac/whitenoise-mac/Core/AttachmentHandoff.swift
//! Copies of attachments lent to what needs a file: a share sheet, another app, a place the user chose. MDK writes the copy
//! and deletes it when its lease is released. The copy is plaintext, so a lease is always released: by the front end, or
//! when the account's scope ends.

use std::{
    collections::HashMap,
    future::Future,
    path::Path,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use cgka_traits::GroupId;
use marmot_app::{self as app, MediaFileTransferControl};
use serde::Serialize;
use specta::Type;

use crate::{
    error::CommandError,
    ipc::redact,
    runtime::{AppRuntime, OpenRuntime},
    scope::AccountScope,
    subscriptions::OpenError,
};

/// A copy of an attachment for something outside the app.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentHandoff {
    /// For `releaseAttachmentHandoff`, and for `shareOut` and `saveToPhotos`, which find the copy by it.
    pub lease: String,
    /// Where the copy is. It stays in the back end: the page names the copy by its lease.
    #[serde(skip)]
    pub path: String,
    #[specta(type = u32)]
    pub byte_count: u64,
    pub media_type: String,
    /// The attachment's name made safe.
    pub file_name: String,
}
redact!(AttachmentHandoff);

impl From<app::AttachmentHandoff> for AttachmentHandoff {
    fn from(value: app::AttachmentHandoff) -> Self {
        Self {
            lease: value.lease,
            path: value.path.to_string_lossy().into_owned(),
            byte_count: value.byte_count,
            media_type: value.media_type,
            file_name: value.file_name,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AttachmentHandoffOpening {
    Opened {
        handoff: AttachmentHandoff,
    },
    /// The attachment is not kept here: download it first.
    NotHeld,
    Cancelled,
}
redact!(AttachmentHandoffOpening);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentHandoffProgress {
    #[specta(type = u32)]
    pub copied_bytes: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentHandoffReleaseOutcome {
    Released,
    /// It is no lease, which no retry fixes.
    Rejected,
    /// The copy could not be deleted in every attempt. MDK deletes it in the next start of the app.
    Abandoned,
}

/// An account's copies: those being made, by the name the front end gave them, and the leases that were not released.
#[derive(Clone, Default)]
pub(crate) struct Handoffs(Arc<Mutex<State>>);

#[derive(Default)]
struct State {
    ended: bool,
    /// Whether the scope's end is asked to end these.
    bound: bool,
    copying: HashMap<String, Arc<MediaFileTransferControl>>,
    /// The copies lent, by their lease: only these go to the share sheet.
    leases: HashMap<String, AttachmentHandoff>,
}

impl Handoffs {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn progress(&self, handoff_id: &str) -> Option<AttachmentHandoffProgress> {
        let control = self.state().copying.get(handoff_id).cloned()?;
        Some(AttachmentHandoffProgress {
            copied_bytes: control.processed_bytes(),
        })
    }

    pub(crate) fn cancel(&self, handoff_id: &str) {
        if let Some(control) = self.state().copying.get(handoff_id) {
            control.cancel();
        }
    }

    fn forget(&self, lease: &str) {
        self.state().leases.remove(lease);
    }

    /// Lends a copy as `open` does once MDK made it.
    #[cfg(test)]
    pub(crate) fn lend(&self, handoff: AttachmentHandoff) {
        self.state().leases.insert(handoff.lease.clone(), handoff);
    }

    /// The copy a lease lent, while it is lent; none for anything the back end did not give, or took back.
    pub(crate) fn lent(&self, lease: &str) -> Option<AttachmentHandoff> {
        self.state().leases.get(lease).cloned()
    }

    /// The copy is being made until what is answered is dropped.
    fn start(&self, handoff_id: String) -> Result<Copying, CommandError> {
        let mut state = self.state();
        if handoff_id.is_empty() || state.copying.contains_key(&handoff_id) {
            return Err(CommandError::Runtime {
                details: "a handoff needs a name of its own".to_owned(),
            });
        }
        let control = Arc::new(MediaFileTransferControl::default());
        if state.ended {
            control.cancel();
        }
        state.copying.insert(handoff_id.clone(), control.clone());
        drop(state);
        Ok(Copying {
            handoffs: self.clone(),
            handoff_id,
            control,
        })
    }

    /// Takes a lease that arrived. False when nobody wants it any more.
    fn keep(&self, control: &MediaFileTransferControl, handoff: &AttachmentHandoff) -> bool {
        let mut state = self.state();
        let wanted = !state.ended && !control.is_cancelled();
        if wanted {
            state.leases.insert(handoff.lease.clone(), handoff.clone());
        }
        wanted
    }

    /// Cancels the copies being made, and gives the leases to release.
    fn end(&self) -> Vec<String> {
        let mut state = self.state();
        state.ended = true;
        for control in state.copying.values() {
            control.cancel();
        }
        state.leases.drain().map(|(lease, _)| lease).collect()
    }

    /// The scope's end releases what is left.
    fn bind(&self, scope: &AccountScope, runtime: &AppRuntime) {
        if std::mem::replace(&mut self.state().bound, true) {
            return;
        }
        let (handoffs, runtime) = (self.clone(), runtime.clone());
        scope.add_cancellation(move || {
            for lease in handoffs.end() {
                tauri::async_runtime::spawn(release_with(runtime.clone(), lease));
            }
        });
    }
}

struct Copying {
    handoffs: Handoffs,
    handoff_id: String,
    control: Arc<MediaFileTransferControl>,
}

impl Drop for Copying {
    fn drop(&mut self) {
        self.handoffs.state().copying.remove(&self.handoff_id);
    }
}

/// Makes a copy. Nobody can drop the call that makes it, which would lose a finished lease: it is cancelled through its
/// control only, by `cancel` or when the scope ends.
pub(crate) async fn open(
    scope: Arc<AccountScope>,
    runtime: AppRuntime,
    open: OpenRuntime,
    group: GroupId,
    target: app::AttachmentLocalTarget,
    handoff_id: String,
) -> Result<AttachmentHandoffOpening, OpenError> {
    let handoffs = scope.attachments().handoffs.clone();
    handoffs.bind(&scope, &runtime);
    let copying = handoffs.start(handoff_id)?;
    let account_ref = scope.account().account_ref.clone();
    drop(scope);
    let copy = tauri::async_runtime::spawn(async move {
        let control = copying.control.clone();
        let copied = open
            .runtime
            .open_attachment_handoff(&account_ref, &group, target, control.clone())
            .await;
        let handoff = match copied {
            Ok(Some(handoff)) => handoff,
            Ok(None) => return Ok(AttachmentHandoffOpening::NotHeld),
            // A cancelled copy says that the media is invalid.
            Err(_) if control.is_cancelled() => return Ok(AttachmentHandoffOpening::Cancelled),
            Err(error) => return Err(OpenError::from(error)),
        };
        let shown = AttachmentHandoff::from(handoff);
        if !copying.handoffs.keep(&control, &shown) {
            release_with(runtime, shown.lease).await;
            return Ok(AttachmentHandoffOpening::Cancelled);
        }
        if !protect(Path::new(&shown.path)) {
            copying.handoffs.forget(&shown.lease);
            release_with(runtime, shown.lease).await;
            return Err(CommandError::Io {
                details: "the attachment's copy could not be protected".to_owned(),
            }
            .into());
        }
        Ok(AttachmentHandoffOpening::Opened { handoff: shown })
    });
    copy.await.map_err(|_| CommandError::Runtime {
        details: "a handoff stopped".to_owned(),
    })?
}

/// Deletes a copy. It goes on when nobody waits any more.
pub(crate) async fn release(
    runtime: AppRuntime,
    handoffs: Option<Handoffs>,
    lease: String,
) -> AttachmentHandoffReleaseOutcome {
    let released = tauri::async_runtime::spawn(async move {
        let outcome = release_with(runtime, lease.clone()).await;
        // One that was given up stays with the scope, which tries again when it ends.
        if outcome != AttachmentHandoffReleaseOutcome::Abandoned
            && let Some(handoffs) = handoffs
        {
            handoffs.forget(&lease);
        }
        outcome
    });
    released
        .await
        .unwrap_or(AttachmentHandoffReleaseOutcome::Abandoned)
}

const MAX_ATTEMPTS: u32 = 10;

/// Through whichever runtime is open then: leases are the process's, but the runtime that gave one can be closed by now.
async fn release_with(runtime: AppRuntime, lease: String) -> AttachmentHandoffReleaseOutcome {
    attempts(
        || async {
            let open = runtime.lease()?;
            Ok(open.runtime.release_attachment_handoff(&lease).await?)
        },
        tokio::time::sleep,
    )
    .await
}

async fn attempts<R, S>(
    release: impl Fn() -> R,
    sleep: impl Fn(Duration) -> S,
) -> AttachmentHandoffReleaseOutcome
where
    R: Future<Output = Result<(), OpenError>>,
    S: Future<Output = ()>,
{
    for attempt in 1..=MAX_ATTEMPTS {
        match release().await {
            Ok(()) => return AttachmentHandoffReleaseOutcome::Released,
            Err(error) if !is_retryable(&error) => {
                return AttachmentHandoffReleaseOutcome::Rejected;
            }
            Err(_) if attempt < MAX_ATTEMPTS => sleep(retry_delay(attempt)).await,
            Err(_) => {}
        }
    }
    AttachmentHandoffReleaseOutcome::Abandoned
}

/// MDK keeps the lease of a copy it could not delete. A runtime that closed, or is not open yet, is tried again.
fn is_retryable(error: &OpenError) -> bool {
    matches!(
        error,
        OpenError::Runtime(_)
            | OpenError::Command(CommandError::Io { .. } | CommandError::StorageClosed { .. })
    )
}

/// Doubles from 250 ms up to 30 s, about 90 s in all.
fn retry_delay(attempt: u32) -> Duration {
    let doubled = Duration::from_millis(250 << attempt.saturating_sub(1).min(7));
    doubled.min(Duration::from_secs(30))
}

/// MDK's copy stays readable on an iPhone that is locked. Before anything sees it, it is made unreadable then.
#[cfg(target_vendor = "apple")]
fn protect(path: &Path) -> bool {
    use objc2_foundation::{
        NSDictionary, NSFileManager, NSFileProtectionComplete, NSFileProtectionKey, NSString,
    };

    if !cfg!(target_os = "ios") {
        return true;
    }
    let Some(path) = path.to_str() else {
        return false;
    };
    let path = NSString::from_str(path);
    let files = NSFileManager::defaultManager();
    // SAFETY: the key and its value are constants of Foundation, which documents that they belong together.
    let set = unsafe {
        let attributes = NSDictionary::from_slices::<NSString>(
            &[NSFileProtectionKey],
            &[NSFileProtectionComplete.as_ref()],
        );
        files.setAttributes_ofItemAtPath_error(&attributes, &path)
    };
    if set.is_err() {
        return false;
    }
    let Ok(attributes) = files.attributesOfItemAtPath_error(&path) else {
        return false;
    };
    // SAFETY: as above.
    let (key, complete) = unsafe { (NSFileProtectionKey, NSFileProtectionComplete) };
    match attributes.objectForKey(key) {
        Some(applied) => applied
            .downcast_ref::<NSString>()
            .is_some_and(|applied| applied == complete),
        // The simulator protects nothing and says nothing.
        None => cfg!(target_abi = "sim"),
    }
}

#[cfg(not(target_vendor = "apple"))]
fn protect(_path: &Path) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use super::*;
    use crate::runtime::{RuntimeError, RuntimeErrorCode};

    fn io() -> OpenError {
        CommandError::Io {
            details: String::new(),
        }
        .into()
    }

    /// What became of a release whose attempts answer with these, and how long it waited between them.
    async fn released(
        answers: Vec<Result<(), OpenError>>,
    ) -> (AttachmentHandoffReleaseOutcome, Vec<Duration>) {
        let answers = RefCell::new(answers.into_iter());
        let waits = RefCell::new(Vec::new());
        let outcome = attempts(
            || {
                let answer = answers.borrow_mut().next().expect("an attempt");
                async move { answer }
            },
            |delay| {
                waits.borrow_mut().push(delay);
                async {}
            },
        )
        .await;
        assert!(
            answers.borrow_mut().next().is_none(),
            "every attempt was made"
        );
        (outcome, waits.into_inner())
    }

    #[tokio::test]
    async fn a_release_is_tried_again_while_that_can_help() {
        use AttachmentHandoffReleaseOutcome::*;
        assert_eq!(released(vec![Ok(())]).await, (Released, vec![]));
        let closed = CommandError::StorageClosed {
            details: String::new(),
        };
        let unavailable = RuntimeError::new(RuntimeErrorCode::RuntimeUnavailable);
        let (outcome, waits) = released(vec![
            Err(io()),
            Err(closed.into()),
            Err(unavailable.into()),
            Ok(()),
        ])
        .await;
        assert_eq!(outcome, Released);
        assert_eq!(waits, [250, 500, 1_000].map(Duration::from_millis));
        let malformed = CommandError::InvalidMediaReference {
            details: String::new(),
        };
        assert_eq!(
            released(vec![Err(malformed.into())]).await,
            (Rejected, vec![])
        );
    }

    #[tokio::test]
    async fn a_release_is_given_up_after_about_90_seconds() {
        let calls = Cell::new(0);
        let waited = Cell::new(Duration::ZERO);
        let outcome = attempts(
            || {
                calls.set(calls.get() + 1);
                async { Err(io()) }
            },
            |delay| {
                waited.set(waited.get() + delay);
                assert!(delay <= Duration::from_secs(30));
                async {}
            },
        )
        .await;
        assert_eq!(outcome, AttachmentHandoffReleaseOutcome::Abandoned);
        assert_eq!(calls.get(), 10);
        assert!((90..95).contains(&waited.get().as_secs()), "{waited:?}");
    }

    #[test]
    fn a_copy_is_known_by_its_name_until_it_ends() {
        let handoffs = Handoffs::default();
        let first = handoffs.start("a".into()).expect("started");
        for taken in ["a", ""] {
            let refused = handoffs.start(taken.into()).err().expect("refused");
            assert_eq!(refused.code(), "Runtime");
        }
        let none = AttachmentHandoffProgress { copied_bytes: 0 };
        assert_eq!(handoffs.progress("a"), Some(none));
        handoffs.cancel("unknown");
        handoffs.cancel("a");
        assert!(first.control.is_cancelled());
        assert!(
            !handoffs.keep(&first.control, &lent("late")),
            "nobody wants it"
        );
        assert_eq!(handoffs.lent("late"), None);
        drop(first);
        assert_eq!(handoffs.progress("a"), None);
    }

    #[test]
    fn the_scopes_end_cancels_what_is_copied_and_releases_what_is_lent() {
        let handoffs = Handoffs::default();
        let done = handoffs.start("done".into()).expect("started");
        assert!(handoffs.keep(&done.control, &lent("lease")));
        assert!(handoffs.keep(&done.control, &lent("returned")));
        handoffs.forget("returned");
        let under_way = handoffs.start("under way".into()).expect("started");
        assert_eq!(handoffs.end(), ["lease"]);
        assert!(under_way.control.is_cancelled());
        assert!(!handoffs.keep(&under_way.control, &lent("late")));
        assert_eq!(handoffs.lent("lease"), None, "the scope's end took it back");
        let next = handoffs.start("next".into()).expect("started");
        assert!(next.control.is_cancelled(), "too late");
        assert!(handoffs.end().is_empty());
    }

    #[test]
    fn only_a_lease_that_is_lent_names_a_copy() {
        let handoffs = Handoffs::default();
        let copying = handoffs.start("copy".into()).expect("started");
        let handoff = lent("lease");
        assert!(handoffs.keep(&copying.control, &handoff));
        assert_eq!(handoffs.lent("lease"), Some(handoff.clone()));
        // A path is no lease, not even the copy's own.
        assert_eq!(handoffs.lent(&handoff.path), None);
        assert_eq!(handoffs.lent("/etc/passwd"), None);
        assert_eq!(handoffs.lent(""), None);
        handoffs.forget("lease");
        assert_eq!(handoffs.lent("lease"), None, "released");
    }

    #[test]
    fn the_page_is_not_told_where_a_copy_is() {
        let shown = serde_json::to_value(lent("lease")).expect("serialise");
        assert_eq!(shown["lease"], "lease");
        assert_eq!(shown["fileName"], "Report.pdf");
        assert!(shown.get("path").is_none(), "{shown}");
    }

    fn lent(lease: &str) -> AttachmentHandoff {
        AttachmentHandoff {
            lease: lease.into(),
            path: format!("/handoffs/{lease}/Report.pdf"),
            byte_count: 4,
            media_type: "application/pdf".into(),
            file_name: "Report.pdf".into(),
        }
    }

    #[test]
    fn a_copy_names_nothing_in_debug_output() {
        let handoff = AttachmentHandoff {
            lease: "PRIVATE".into(),
            path: "PRIVATE".into(),
            byte_count: 1,
            media_type: "PRIVATE".into(),
            file_name: "PRIVATE".into(),
        };
        let opening = AttachmentHandoffOpening::Opened {
            handoff: handoff.clone(),
        };
        assert!(!format!("{handoff:?} {opening:?}").contains("PRIVATE"));
        assert_eq!(
            serde_json::to_value(opening).expect("serialise")["handoff"]["fileName"],
            "PRIVATE"
        );
    }
}
