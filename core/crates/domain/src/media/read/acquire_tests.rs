// SPDX-License-Identifier: AGPL-3.0-only
// The cases of the page's tests of acquireAttachment and fetchAttachment (src/backend/attachments.test.ts) before they
// moved, after whitenoise-mac's AttachmentViewModel (needsRearmToDownload).
//! An attachment over downloads in memory.

use std::{collections::VecDeque, sync::Mutex};

use super::*;

#[derive(Default)]
struct Fake {
    /// What `kept` answers, one after the other; then nothing.
    kept: Mutex<VecDeque<AttachmentLocalAsset>>,
    /// What an automatic ask answers.
    automatic: Option<AttachmentTransferStatus>,
    /// Whether a tap or a retry can ask for it.
    requested: bool,
    /// What the download goes through.
    statuses: Mutex<VecDeque<AttachmentTransferStatus>>,
    demands: Mutex<Vec<AttachmentDemand>>,
    followed: Mutex<bool>,
}

struct Followed(VecDeque<AttachmentTransferStatus>);

impl Follow for Followed {
    async fn next(&mut self) -> Result<Option<AttachmentTransferStatus>, OpenError> {
        Ok(self.0.pop_front())
    }
}

impl Downloads for Fake {
    type Follow = Followed;

    async fn kept(&self) -> Result<AttachmentLocalAsset, OpenError> {
        Ok(self
            .kept
            .lock()
            .expect("kept")
            .pop_front()
            .unwrap_or_else(nothing))
    }

    async fn ask(&self, demand: AttachmentDemand) -> Result<Asked, OpenError> {
        self.demands.lock().expect("demands").push(demand);
        Ok(match demand {
            AttachmentDemand::Automatic => {
                Asked::Status(self.automatic.clone().expect("an automatic answer"))
            }
            AttachmentDemand::Explicit | AttachmentDemand::Retry => {
                Asked::Requested(self.requested)
            }
        })
    }

    async fn follow(&self) -> Result<Followed, OpenError> {
        *self.followed.lock().expect("followed") = true;
        Ok(Followed(std::mem::take(
            &mut *self.statuses.lock().expect("statuses"),
        )))
    }
}

fn nothing() -> AttachmentLocalAsset {
    AttachmentLocalAsset {
        reference: None,
        byte_count: 0,
    }
}

fn asset(byte_count: u64) -> AttachmentLocalAsset {
    AttachmentLocalAsset {
        reference: Some("1:a:b".to_owned()),
        byte_count,
    }
}

fn status(state: AttachmentTransferState) -> AttachmentTransferStatus {
    AttachmentTransferStatus {
        reference: None,
        state,
        attempt: 1,
        received: 0,
        total: None,
        retry_at: None,
        key_unavailable: false,
    }
}

fn no_key(state: AttachmentTransferState) -> AttachmentTransferStatus {
    AttachmentTransferStatus {
        attempt: 0,
        key_unavailable: true,
        ..status(state)
    }
}

fn downloading(fake: &Fake, end: AttachmentTransferStatus) {
    use AttachmentTransferState as State;
    *fake.statuses.lock().expect("statuses") =
        VecDeque::from([status(State::Queued), status(State::Downloading), end]);
}

fn kept(byte_count: u64, was_local: bool) -> AttachmentAcquisition {
    AttachmentAcquisition::Kept {
        reference: "1:a:b".to_owned(),
        byte_count,
        was_local,
    }
}

#[tokio::test]
async fn one_kept_here_is_answered_without_asking_for_it() {
    let fake = Fake {
        kept: Mutex::new(VecDeque::from([asset(48_000)])),
        ..Fake::default()
    };
    let got = acquire(&fake, Some(AttachmentDemand::Automatic), None).await;
    assert!(got.expect("acquired") == kept(48_000, true));
    assert!(fake.demands.lock().expect("demands").is_empty());
}

#[tokio::test]
async fn one_not_kept_and_not_asked_for_is_not_kept() {
    let fake = Fake::default();
    let got = acquire(&fake, None, None).await.expect("acquired");
    assert!(got == AttachmentAcquisition::NotKept);
    assert!(!*fake.followed.lock().expect("followed"));
}

#[tokio::test]
async fn it_is_downloaded_when_it_is_asked_for_and_then_kept() {
    let fake = Fake {
        kept: Mutex::new(VecDeque::from([nothing(), asset(48_000)])),
        requested: true,
        ..Fake::default()
    };
    downloading(&fake, status(AttachmentTransferState::Ready));
    let got = acquire(&fake, Some(AttachmentDemand::Explicit), None).await;
    assert!(got.expect("acquired") == kept(48_000, false));
    assert_eq!(
        *fake.demands.lock().expect("demands"),
        vec![AttachmentDemand::Explicit]
    );
}

#[tokio::test]
async fn it_is_not_shown_larger_than_a_preview_or_than_is_ever_read() {
    let preview = Fake {
        kept: Mutex::new(VecDeque::from([asset(48_000)])),
        ..Fake::default()
    };
    let got = acquire(&preview, None, Some(1000)).await.expect("acquired");
    assert!(got == AttachmentAcquisition::PreviewLimitExceeded { byte_count: 48_000 });
    let huge = Fake {
        kept: Mutex::new(VecDeque::from([asset(MAX_BYTES + 1)])),
        ..Fake::default()
    };
    let got = acquire(&huge, None, None).await.expect("acquired");
    assert!(
        got == AttachmentAcquisition::TooLarge {
            byte_count: MAX_BYTES + 1
        }
    );
}

#[tokio::test]
async fn one_that_went_while_it_was_downloaded_is_stale() {
    let fake = Fake {
        requested: true,
        ..Fake::default()
    };
    downloading(&fake, status(AttachmentTransferState::Ready));
    let got = acquire(&fake, Some(AttachmentDemand::Explicit), None).await;
    assert!(got.expect("acquired") == AttachmentAcquisition::Stale);
}

#[tokio::test]
async fn waiting_ends_with_the_state_that_ends_its_download() {
    use AttachmentTransferState as State;
    for (end, expected) in [
        (
            status(State::StorageBlocked),
            AttachmentAcquisition::StorageBlocked,
        ),
        (status(State::Failed), AttachmentAcquisition::Failed),
        (status(State::RetryExhausted), AttachmentAcquisition::Failed),
        (status(State::Paused), AttachmentAcquisition::Unavailable),
        // #466: put off, or failed, before it ever started: there is no key here.
        (no_key(State::RetryScheduled), AttachmentAcquisition::NoKey),
        (no_key(State::Failed), AttachmentAcquisition::NoKey),
    ] {
        let fake = Fake {
            requested: true,
            ..Fake::default()
        };
        downloading(&fake, end);
        let got = acquire(&fake, Some(AttachmentDemand::Explicit), None).await;
        assert!(got.expect("acquired") == expected);
    }
}

#[tokio::test]
async fn an_automatic_ask_says_at_once_when_there_is_no_key_it_failed_before_or_it_is_not_allowed()
{
    use AttachmentTransferState as State;
    for (answer, expected) in [
        (no_key(State::RetryScheduled), AttachmentAcquisition::NoKey),
        (status(State::Failed), AttachmentAcquisition::Failed),
        (
            status(State::NotRequested),
            AttachmentAcquisition::Unavailable,
        ),
    ] {
        let fake = Fake {
            automatic: Some(answer),
            ..Fake::default()
        };
        let got = acquire(&fake, Some(AttachmentDemand::Automatic), None).await;
        assert!(got.expect("acquired") == expected);
        assert!(!*fake.followed.lock().expect("followed"));
    }
}

#[tokio::test]
async fn a_tap_that_cannot_ask_for_it_and_a_download_no_longer_followed_are_unavailable() {
    let refused = Fake::default();
    let got = acquire(&refused, Some(AttachmentDemand::Retry), None).await;
    assert!(got.expect("acquired") == AttachmentAcquisition::Unavailable);
    let ended = Fake {
        requested: true,
        ..Fake::default()
    };
    *ended.statuses.lock().expect("statuses") =
        VecDeque::from([status(AttachmentTransferState::Downloading)]);
    let got = acquire(&ended, Some(AttachmentDemand::Explicit), None).await;
    assert!(got.expect("acquired") == AttachmentAcquisition::Unavailable);
}

#[test]
fn each_state_says_whether_it_can_still_come_and_whether_only_a_retry_downloads_it() {
    use AttachmentTransferState as State;
    for (state, awaitable, needs_retry) in [
        (State::Unavailable, false, false),
        (State::NotRequested, false, false),
        (State::Queued, true, false),
        (State::Downloading, true, false),
        (State::VerifyingCiphertext, true, false),
        (State::Decrypting, true, false),
        (State::VerifyingPlaintext, true, false),
        (State::Ready, true, false),
        (State::RetryScheduled, true, false),
        (State::Failed, false, true),
        (State::Cancelled, false, true),
        (State::Paused, false, false),
        (State::Removed, false, true),
        (State::PolicyBlocked, false, true),
        (State::PreviouslyAcquiredUnavailable, false, true),
        (State::CompletedUnretained, false, true),
        (State::RetryExhausted, false, true),
        (State::StorageBlocked, false, false),
        (State::CleanedBySetting, false, true),
    ] {
        assert_eq!(
            (state.awaitable(), state.needs_retry()),
            (awaitable, needs_retry),
            "{state:?}"
        );
    }
}
