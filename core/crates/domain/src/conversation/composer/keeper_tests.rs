// SPDX-License-Identifier: AGPL-3.0-only
// The cases of the page's tests of createComposer (src/features/conversation/composer/model.test.ts) before it moved, after
// whitenoise-ios/whitenoise-iosTests/ComposerModelTests.swift and ConversationDraftStoreTests.swift.
//! A composer over a draft store and an outbox in memory, in paused time.

use std::collections::{HashSet, VecDeque};

use nostr::prelude::{Keys, ToBech32};

use super::{
    attach::PROGRESS_EVERY,
    voice::{VoiceOutcome, VoiceRecording, voice_file_name},
    *,
};
use crate::{
    chats::list::EpochMs,
    conversation::SelectedMessageDraftContent,
    media::write::{
        admission::{AttachmentCandidate, RejectionReason},
        kinds::MediaAttachmentKind,
        limits::LIMITS,
        prepare::{AttachmentRefusal, AttachmentSource},
        quality::MediaQuality,
    },
};

/// MDK's draft of the chat: its revision and what it holds.
#[derive(Default)]
struct Store {
    revision: u64,
    draft: Option<(String, Option<String>, Vec<String>)>,
    reads: u32,
    saves: Vec<(String, Option<String>)>,
    failing_reads: VecDeque<OpenError>,
    failing_saves: VecDeque<OpenError>,
    refusing_sends: VecDeque<OpenError>,
    sent: Vec<(String, Option<String>, Vec<String>)>,
    members: Vec<MentionMember>,
    /// How long a read takes.
    slow: Duration,
    /// How long a file takes to come into the draft, and the copies under way and cancelled.
    staging_takes: Duration,
    copying: HashSet<String>,
    cancelled: HashSet<String>,
    refusing_files: VecDeque<AttachmentRefusal>,
    removes: u32,
    /// What each staging asked for.
    requests: Vec<Requested>,
}

/// A staging's file name, whether it is a voice note, its length and its waveform.
type Requested = (Option<String>, bool, Option<f64>, Vec<f64>);

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<Store>>);

impl Fake {
    fn with(&self) -> MutexGuard<'_, Store> {
        self.0.lock().expect("store")
    }

    fn selected(store: &Store) -> SelectedMessageDraft {
        SelectedMessageDraft {
            revision: U64Text(store.revision),
            draft: store.draft.as_ref().map(|(content, reply, files)| {
                SelectedMessageDraftContent {
                    group_id_hex: "ab".to_owned(),
                    content: content.clone(),
                    reply_to_message_id_hex: reply.clone(),
                    media_attachments: files.iter().map(|id| attachment(id)).collect(),
                    created_at_ms: EpochMs(1),
                    updated_at_ms: EpochMs(1),
                }
            }),
        }
    }

    /// Another device changed the draft.
    fn changed_elsewhere(&self, content: &str) {
        let mut store = self.with();
        store.revision += 1;
        store.draft = Some((content.to_owned(), None, Vec::new()));
    }

    fn saved(&self) -> Option<(String, Option<String>)> {
        let store = self.with();
        store
            .draft
            .as_ref()
            .map(|(content, reply, _)| (content.clone(), reply.clone()))
    }
}

/// A picture, or sound when its id begins with "sound".
fn attachment(id: &str) -> SelectedMessageDraftAttachment {
    let sound = id.starts_with("sound");
    SelectedMessageDraftAttachment {
        id: id.to_owned(),
        file_name: if sound { "a.m4a" } else { "a.jpg" }.to_owned(),
        media_type: if sound { "audio/mp4" } else { "image/jpeg" }.to_owned(),
        plaintext_size: 1,
        dim: None,
        thumbhash: None,
        duration_seconds: None,
        waveform_samples: Vec::new(),
        file_backed: true,
        kind: if sound {
            pc_media::kinds::MediaAttachmentKind::Audio
        } else {
            pc_media::kinds::MediaAttachmentKind::Image
        },
    }
}

fn conflict() -> OpenError {
    OpenError::Command(CommandError::MessageDraftRevisionConflict)
}

fn unavailable() -> OpenError {
    OpenError::Runtime(RuntimeError {
        code: RuntimeErrorCode::RuntimeUnavailable,
    })
}

fn busy() -> OpenError {
    OpenError::Command(CommandError::AccountWorkerBusy)
}

impl Drafts for Fake {
    async fn read(&self) -> Result<SelectedMessageDraft, OpenError> {
        let slow = self.with().slow;
        tokio::time::sleep(slow).await;
        let mut store = self.with();
        store.reads += 1;
        match store.failing_reads.pop_front() {
            Some(error) => Err(error),
            None => Ok(Self::selected(&store)),
        }
    }

    async fn save(
        &self,
        revision: U64Text,
        content: String,
        reply_to: Option<String>,
    ) -> Result<SelectedMessageDraft, OpenError> {
        let mut store = self.with();
        if let Some(error) = store.failing_saves.pop_front() {
            return Err(error);
        }
        if revision.0 != store.revision {
            return Err(conflict());
        }
        store.revision += 1;
        let files = store
            .draft
            .take()
            .map(|(_, _, files)| files)
            .unwrap_or_default();
        store.saves.push((content.clone(), reply_to.clone()));
        store.draft = Some((content, reply_to, files));
        Ok(Self::selected(&store))
    }

    async fn clear(&self, revision: U64Text) -> Result<SelectedMessageDraft, OpenError> {
        let mut store = self.with();
        if revision.0 != store.revision {
            return Err(conflict());
        }
        store.revision += 1;
        store.draft = None;
        Ok(Self::selected(&store))
    }

    async fn members(&self) -> Result<Vec<MentionMember>, OpenError> {
        Ok(self.with().members.clone())
    }

    async fn send_text(&self, text: String, reply_to: Option<String>) -> Result<(), OpenError> {
        let slow = self.with().slow;
        tokio::time::sleep(slow).await;
        let mut store = self.with();
        if let Some(error) = store.refusing_sends.pop_front() {
            return Err(error);
        }
        store.sent.push((text, reply_to, Vec::new()));
        Ok(())
    }

    async fn send_media(&self, revision: U64Text, ids: Vec<String>) -> Result<(), OpenError> {
        let mut store = self.with();
        if let Some(error) = store.refusing_sends.pop_front() {
            return Err(error);
        }
        if revision.0 != store.revision {
            return Err(conflict());
        }
        let (text, reply, files) = store.draft.take().unwrap_or_default();
        store.revision += 1;
        let kept: Vec<String> = files.into_iter().filter(|id| !ids.contains(id)).collect();
        store.draft = (!kept.is_empty()).then(|| (String::new(), None, kept));
        store.sent.push((text, reply, ids));
        Ok(())
    }

    fn limits(&self) -> MediaUploadLimits {
        LIMITS
    }

    async fn stage(
        &self,
        revision: U64Text,
        request: DraftAttachmentRequest,
        transfer_id: String,
    ) -> Result<DraftAttachmentStaging, OpenError> {
        let takes = {
            let mut store = self.with();
            store.copying.insert(transfer_id.clone());
            store.staging_takes
        };
        tokio::time::sleep(takes).await;
        let mut store = self.with();
        store.copying.remove(&transfer_id);
        store.requests.push((
            request.file_name.clone(),
            request.voice,
            request.duration_seconds,
            request.waveform_samples.clone(),
        ));
        if store.cancelled.contains(&transfer_id) {
            return Ok(DraftAttachmentStaging::Cancelled);
        }
        if let Some(refusal) = store.refusing_files.pop_front() {
            return Ok(DraftAttachmentStaging::Refused { refusal });
        }
        if revision.0 != store.revision {
            return Err(conflict());
        }
        let sound = request
            .media_type
            .is_some_and(|media_type| media_type.starts_with("audio/"));
        let id = if sound {
            format!("sound-{}", request.attachment_id)
        } else {
            request.attachment_id
        };
        store.revision += 1;
        let (content, reply, mut files) = store.draft.take().unwrap_or_default();
        files.push(id);
        store.draft = Some((content, reply, files));
        Ok(DraftAttachmentStaging::Staged {
            draft: Self::selected(&store),
        })
    }

    async fn progress(&self, transfer_id: String) -> Option<TransferProgress> {
        self.with()
            .copying
            .contains(&transfer_id)
            .then_some(TransferProgress {
                processed_bytes: 1,
                fraction: Some(0.5),
            })
    }

    async fn cancel(&self, transfer_id: String) {
        self.with().cancelled.insert(transfer_id);
    }

    async fn remove(
        &self,
        revision: U64Text,
        content: String,
        reply_to: Option<String>,
        ids: Vec<String>,
    ) -> Result<SelectedMessageDraft, OpenError> {
        let mut store = self.with();
        if revision.0 != store.revision {
            return Err(conflict());
        }
        store.revision += 1;
        store.removes += 1;
        let files: Vec<String> = store
            .draft
            .take()
            .map(|(_, _, files)| files)
            .unwrap_or_default()
            .into_iter()
            .filter(|id| !ids.contains(id))
            .collect();
        store.draft = (!content.is_empty() || reply_to.is_some() || !files.is_empty())
            .then_some((content, reply_to, files));
        Ok(Self::selected(&store))
    }
}

/// Lets the composer's tasks run, and the timers that are due.
async fn pass(time: Duration) {
    tokio::time::sleep(time).await;
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
}

async fn open(fake: &Fake) -> Arc<Composer<Fake>> {
    let composer = Composer::new(fake.clone());
    pass(Duration::ZERO).await;
    composer
}

/// The page's changes, numbered as it numbers them.
struct Page(u64);

impl Page {
    fn text(&mut self, composer: &Composer<Fake>, text: &str) {
        self.0 += 1;
        composer.edit(
            self.0,
            ComposerEdit::Text {
                text: text.to_owned(),
            },
        );
    }

    fn reply(&mut self, composer: &Composer<Fake>, id: Option<&str>) {
        self.0 += 1;
        composer.edit(
            self.0,
            ComposerEdit::Reply {
                message_id_hex: id.map(str::to_owned),
            },
        );
    }

    fn pick(&mut self, composer: &Composer<Fake>, account: &str) {
        self.0 += 1;
        composer.edit(
            self.0,
            ComposerEdit::Mention {
                account_id_hex: account.to_owned(),
            },
        );
    }
}

fn ana() -> MentionMember {
    MentionMember {
        account_id_hex: "aa".repeat(32),
        npub: Keys::generate().public_key().to_bech32().expect("npub"),
        display_name: "Ana".to_owned(),
    }
}

#[tokio::test(start_paused = true)]
async fn the_draft_is_in_the_composer_when_it_opens() {
    let fake = Fake::default();
    fake.with().draft = Some((
        "where are you".to_owned(),
        Some("cd".to_owned()),
        Vec::new(),
    ));
    let composer = open(&fake).await;
    let state = composer.state();
    assert_eq!(state.draft, DraftLoad::Ready);
    assert_eq!(state.text, "where are you");
    assert_eq!(state.reply_to_message_id_hex.as_deref(), Some("cd"));
    assert_eq!(state.text_revision, 1, "the page puts it in its field");
}

#[tokio::test(start_paused = true)]
async fn it_is_saved_once_the_typing_stops_and_cleared_when_nothing_is_left() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.text(&composer, "h");
    pass(Duration::from_millis(200)).await;
    page.text(&composer, "hi");
    pass(SAVE_DELAY - Duration::from_millis(1)).await;
    assert_eq!(fake.saved(), None);
    pass(Duration::from_millis(1)).await;
    assert_eq!(fake.saved(), Some(("hi".to_owned(), None)));
    assert_eq!(fake.with().saves.len(), 1);
    assert_eq!(
        composer.state().text_revision,
        0,
        "what the page typed is not put back"
    );
    page.text(&composer, "  ");
    pass(SAVE_DELAY).await;
    assert_eq!(fake.saved(), None);
}

#[tokio::test(start_paused = true)]
async fn it_keeps_the_reply_also_alone() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.reply(&composer, Some("CD"));
    pass(SAVE_DELAY).await;
    assert_eq!(fake.saved(), Some((String::new(), Some("cd".to_owned()))));
}

#[tokio::test(start_paused = true)]
async fn it_holds_the_keys_of_who_is_mentioned_and_shows_names() {
    let fake = Fake::default();
    let ana = ana();
    fake.with().members = vec![ana.clone()];
    fake.with().draft = Some((format!("@{} look", ana.npub), None, Vec::new()));
    let composer = open(&fake).await;
    assert_eq!(composer.state().text, "@Ana look");
    let mut page = Page(0);
    page.text(&composer, "@Ana look, @A");
    page.pick(&composer, &ana.account_id_hex);
    let state = composer.state();
    assert_eq!(state.text, "@Ana look, @Ana ");
    assert_eq!(state.text_revision, 2);
    assert_eq!(state.sequence, U64Text(2));
    pass(SAVE_DELAY).await;
    let key = format!("@{}", ana.npub);
    assert_eq!(fake.saved(), Some((format!("{key} look, {key} "), None)));
}

#[tokio::test(start_paused = true)]
async fn a_change_older_than_one_it_has_is_not_taken() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    composer.edit(
        5,
        ComposerEdit::Text {
            text: "abc".to_owned(),
        },
    );
    composer.edit(
        4,
        ComposerEdit::Text {
            text: "ab".to_owned(),
        },
    );
    assert_eq!(composer.state().text, "abc");
    assert_eq!(composer.state().sequence, U64Text(5));
}

#[tokio::test(start_paused = true)]
async fn what_was_typed_while_it_was_read_stays() {
    let fake = Fake::default();
    fake.with().draft = Some(("saved".to_owned(), None, Vec::new()));
    fake.with().slow = Duration::from_millis(100);
    let composer = Composer::new(fake.clone());
    Page(0).text(&composer, "typed");
    pass(Duration::from_millis(100)).await;
    let state = composer.state();
    assert_eq!(
        (state.text.as_str(), state.draft),
        ("typed", DraftLoad::Ready)
    );
    pass(SAVE_DELAY).await;
    assert_eq!(fake.saved(), Some(("typed".to_owned(), None)));
}

#[tokio::test(start_paused = true)]
async fn it_is_read_again_while_the_runtime_does_not_run_and_only_then() {
    let fake = Fake::default();
    fake.with().failing_reads = VecDeque::from([unavailable(), unavailable()]);
    fake.with().draft = Some(("later".to_owned(), None, Vec::new()));
    let composer = open(&fake).await;
    assert_eq!(composer.state().draft, DraftLoad::Loading);
    pass(LOAD_DELAYS[0] + LOAD_DELAYS[1]).await;
    assert_eq!(composer.state().text, "later");
    assert_eq!(fake.with().reads, 3);

    let fake = Fake::default();
    fake.with().failing_reads = VecDeque::from([busy()]);
    let composer = open(&fake).await;
    let state = composer.state();
    assert_eq!(state.draft, DraftLoad::Failed);
    assert!(matches!(
        state.load_error,
        Some(OpenError::Command(CommandError::AccountWorkerBusy))
    ));
    // One that cannot be read does not hold up sending.
    Page(0).text(&composer, "all the same");
    assert!(composer.send(0).await.expect("sent"));
    // Shown again, it reads again.
    composer.opened();
    assert_eq!(composer.state().draft, DraftLoad::Loading);
    pass(Duration::ZERO).await;
    assert_eq!(composer.state().draft, DraftLoad::Ready);
}

#[tokio::test(start_paused = true)]
async fn what_could_not_be_saved_is_saved_when_the_runtime_is_back() {
    let fake = Fake::default();
    fake.with().failing_saves = VecDeque::from([unavailable()]);
    let composer = open(&fake).await;
    Page(0).text(&composer, "hold on");
    pass(SAVE_DELAY).await;
    assert_eq!(fake.saved(), None);
    composer.runtime_running().await;
    assert_eq!(fake.saved(), Some(("hold on".to_owned(), None)));
}

#[tokio::test(start_paused = true)]
async fn a_draft_that_changed_elsewhere_is_a_conflict_the_user_ends() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let mut page = Page(0);
    fake.changed_elsewhere("theirs");
    page.text(&composer, "mine");
    pass(SAVE_DELAY).await;
    assert!(composer.state().conflicted);
    assert_eq!(fake.saved(), Some(("theirs".to_owned(), None)));
    // Their one is shown.
    composer.resolve_conflict(false).await.expect("ended");
    let state = composer.state();
    assert_eq!((state.text.as_str(), state.conflicted), ("theirs", false));
    pass(SAVE_DELAY).await;
    assert_eq!(fake.with().saves.len(), 0);

    // The own one is saved over it, also when the back end was busy at first.
    fake.changed_elsewhere("theirs again");
    page.text(&composer, "mine again");
    pass(SAVE_DELAY).await;
    assert!(composer.state().conflicted);
    fake.with().failing_saves = VecDeque::from([busy()]);
    composer.resolve_conflict(true).await.expect("ended");
    pass(SAVE_DELAY).await;
    assert_eq!(fake.saved(), Some(("theirs again".to_owned(), None)));
    composer.flush().await;
    assert_eq!(fake.saved(), Some(("mine again".to_owned(), None)));
}

#[tokio::test(start_paused = true)]
async fn a_send_hands_the_text_over_and_empties_the_composer_at_once() {
    let fake = Fake::default();
    let ana = ana();
    fake.with().members = vec![ana.clone()];
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.reply(&composer, Some("cd"));
    page.text(&composer, "  hi @Ana  ");
    assert!(composer.send(0).await.expect("sent"));
    let state = composer.state();
    assert_eq!(
        (state.text.as_str(), state.reply_to_message_id_hex),
        ("", None)
    );
    assert_eq!(state.text_revision, 1, "the page empties its field");
    let sent = fake.with().sent.clone();
    assert_eq!(
        sent,
        [(
            format!("hi @{}", ana.npub),
            Some("cd".to_owned()),
            Vec::new()
        )]
    );
    pass(SAVE_DELAY).await;
    assert_eq!(fake.saved(), None, "the draft lets go of it");
}

#[tokio::test(start_paused = true)]
async fn nothing_blank_or_too_long_is_sent() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.text(&composer, "   ");
    assert!(!composer.send(0).await.expect("an answer"));
    page.reply(&composer, Some("cd"));
    assert!(
        !composer.send(0).await.expect("an answer"),
        "an answer alone is not sent"
    );
    let long = "a".repeat(MAX_MESSAGE_LENGTH + 2);
    page.text(&composer, &long);
    assert_eq!(composer.state().overage, Some(2));
    let refused = composer.send(0).await;
    assert!(matches!(
        refused,
        Err(OpenError::Command(CommandError::MessageTooLong { .. }))
    ));
    assert_eq!(composer.state().text, long, "it stays, to be shortened");
    assert!(fake.with().sent.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_send_carries_the_page_s_sequence_whether_it_sends_or_not() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.text(&composer, "hi");
    let mut changes = composer.follow();
    changes.borrow_and_update();
    assert!(composer.send(5).await.expect("sent"));
    let state = changes.borrow_and_update().clone();
    assert_eq!((state.sequence, state.text.as_str()), (U64Text(5), ""));
    // Nothing to send: the state is told all the same, with the sequence.
    assert!(!composer.send(6).await.expect("an answer"));
    assert!(changes.has_changed().expect("open"));
    assert_eq!(changes.borrow_and_update().sequence, U64Text(6));
    assert!(
        !composer
            .send_prepared(7, " ".to_owned())
            .await
            .expect("an answer")
    );
    assert_eq!(changes.borrow_and_update().sequence, U64Text(7));
    // An older one does not take the sequence back.
    Page(7).text(&composer, "late");
    assert!(composer.send(1).await.expect("sent"));
    assert_eq!(composer.state().sequence, U64Text(8));
}

#[tokio::test(start_paused = true)]
async fn the_length_is_counted_with_the_keys_of_who_is_mentioned() {
    let fake = Fake::default();
    let ana = ana();
    fake.with().members = vec![ana.clone()];
    let composer = open(&fake).await;
    let text = format!("{} @Ana", "a".repeat(MAX_MESSAGE_LENGTH - 10));
    Page(0).text(&composer, &text);
    assert_eq!(
        composer.state().overage,
        Some(55),
        "the key has 63 characters, the name 3"
    );
}

#[tokio::test(start_paused = true)]
async fn a_refused_send_is_in_the_composer_again_unless_something_was_typed_since() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.reply(&composer, Some("cd"));
    page.text(&composer, "again");
    fake.with().refusing_sends = VecDeque::from([busy()]);
    assert!(composer.send(0).await.is_err());
    let state = composer.state();
    assert_eq!(
        (
            state.text.as_str(),
            state.reply_to_message_id_hex.as_deref()
        ),
        ("again", Some("cd"))
    );
    assert_eq!(state.text_revision, 2);

    // A send that is refused after something was typed leaves that.
    let fake = Fake::default();
    fake.with().slow = Duration::from_millis(10);
    let composer = open(&fake).await;
    pass(Duration::from_millis(10)).await;
    page.text(&composer, "first");
    fake.with().refusing_sends = VecDeque::from([busy()]);
    let sending = composer.send(0);
    // The page types once the field is empty.
    let (answer, ()) = tokio::join!(sending, async { page.text(&composer, "second") });
    assert!(answer.is_err());
    assert_eq!(composer.state().text, "second");
}

#[tokio::test(start_paused = true)]
async fn a_prepared_text_goes_out_as_an_answer_and_leaves_what_is_typed() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.reply(&composer, Some("cd"));
    page.text(&composer, "typed");
    assert!(
        composer
            .send_prepared(0, "geo:1,2".to_owned())
            .await
            .expect("sent")
    );
    let state = composer.state();
    assert_eq!(
        (state.text.as_str(), state.reply_to_message_id_hex),
        ("typed", None)
    );
    assert_eq!(
        fake.with().sent.clone(),
        [("geo:1,2".to_owned(), Some("cd".to_owned()), Vec::new())]
    );
    assert!(
        !composer
            .send_prepared(0, " ".to_owned())
            .await
            .expect("an answer")
    );
    let long = "a".repeat(MAX_MESSAGE_LENGTH + 1);
    assert!(composer.send_prepared(0, long).await.is_err());
    fake.with().refusing_sends = VecDeque::from([busy()]);
    assert!(
        composer
            .send_prepared(0, "geo:3,4".to_owned())
            .await
            .is_err()
    );
    assert_eq!(
        composer.state().text,
        "typed",
        "nothing is put in the composer"
    );
}

#[tokio::test(start_paused = true)]
async fn a_media_message_takes_the_text_and_the_attachments_at_its_send() {
    let fake = Fake::default();
    fake.with().draft = Some((
        String::new(),
        None,
        vec!["one".to_owned(), "two".to_owned()],
    ));
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.text(&composer, "look");
    assert_eq!(composer.state().attachments.len(), 2);
    assert!(composer.send(0).await.expect("sent"));
    let state = composer.state();
    assert!(state.attachments.is_empty());
    assert_eq!(state.text, "");
    let sent = fake.with().sent.clone();
    assert_eq!(
        sent,
        [(
            "look".to_owned(),
            None,
            vec!["one".to_owned(), "two".to_owned()]
        )]
    );
    assert_eq!(fake.saved(), None);

    // Refused, they are in the composer again with the text.
    fake.with().draft = Some((String::new(), None, vec!["three".to_owned()]));
    composer.opened();
    pass(Duration::ZERO).await;
    page.text(&composer, "again");
    fake.with().refusing_sends = VecDeque::from([busy()]);
    assert!(composer.send(0).await.is_err());
    let state = composer.state();
    assert_eq!(state.text, "again");
    assert_eq!(state.attachments.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_change_of_the_draft_has_what_was_typed_and_nothing_else_changes_it_meanwhile() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.text(&composer, "with a picture");
    let (lease, current) = composer.begin_change().await.expect("begun");
    assert_eq!(fake.saved(), Some(("with a picture".to_owned(), None)));
    assert_eq!(current.revision, U64Text(fake.with().revision));
    // The page stages a picture into it, meanwhile the user types.
    {
        let mut store = fake.with();
        store.revision += 1;
        store
            .draft
            .as_mut()
            .expect("a draft")
            .2
            .push("picture".to_owned());
    }
    page.text(&composer, "with a picture!");
    pass(SAVE_DELAY * 2).await;
    assert_eq!(fake.with().saves.len(), 1, "it waits for the change");
    composer.end_change(lease).await;
    assert_eq!(composer.state().attachments.len(), 1);
    pass(SAVE_DELAY).await;
    assert_eq!(fake.saved(), Some(("with a picture!".to_owned(), None)));
    assert!(!composer.state().conflicted);
    // A lease that is not known ends nothing.
    composer.end_change(lease).await;
}

fn picture(size: u64) -> AttachmentCandidate {
    AttachmentCandidate {
        name: Some("cat.jpg".to_owned()),
        media_type: "image/jpeg".to_owned(),
        size,
    }
}

fn sound() -> AttachmentCandidate {
    AttachmentCandidate {
        name: Some("song.m4a".to_owned()),
        media_type: "audio/mp4".to_owned(),
        size: 1000,
    }
}

fn bytes() -> AttachmentSource {
    AttachmentSource::Bytes {
        base64: "AA==".to_owned(),
    }
}

fn draft_files(fake: &Fake) -> Vec<String> {
    fake.with()
        .draft
        .as_ref()
        .map(|(_, _, files)| files.clone())
        .unwrap_or_default()
}

#[tokio::test(start_paused = true)]
async fn a_file_that_fits_gets_a_tile_and_one_too_large_is_refused_before_it_is_read() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let answers = composer.add(
        &[picture(1000), picture(LIMITS.max_image_source_bytes + 1)],
        false,
        &[],
    );
    assert!(answers[0].is_some());
    assert_eq!(answers[1], None);
    let state = composer.state();
    assert_eq!(state.staging.len(), 1);
    assert_eq!(state.staging[0].id, answers[0].clone().expect("tile"));
    assert_eq!(state.staging[0].name.as_deref(), Some("cat.jpg"));
    assert_eq!(state.rejections.len(), 1);
    assert_eq!(
        state.rejections[0].reason,
        RejectionReason::TooLarge {
            limit_bytes: LIMITS.max_image_source_bytes
        }
    );
    assert_eq!(state.room, LIMITS.max_attachment_count - 1);

    composer.add(&[picture(1000)], false, &[]);
    assert!(composer.state().rejections.is_empty(), "files added again");
}

#[tokio::test(start_paused = true)]
async fn a_staged_file_takes_its_tile_s_place_in_the_draft() {
    let fake = Fake::default();
    fake.with().staging_takes = Duration::from_secs(1);
    let composer = open(&fake).await;
    let mut page = Page(0);
    page.text(&composer, "look");
    let id = composer.add(&[picture(1000)], false, &[])[0]
        .clone()
        .expect("tile");
    let staging = {
        let composer = composer.clone();
        let id = id.clone();
        tokio::spawn(async move { composer.stage(&id, bytes(), MediaQuality::Standard).await })
    };
    pass(PROGRESS_EVERY).await;
    assert_eq!(composer.state().staging[0].progress, Some(0.5));
    assert_eq!(
        fake.saved(),
        Some(("look".to_owned(), None)),
        "what is typed is saved first"
    );
    pass(Duration::from_secs(1)).await;
    staging.await.expect("staged");
    let state = composer.state();
    assert!(state.staging.is_empty());
    assert_eq!(state.attachments.len(), 1);
    assert_eq!(draft_files(&fake), vec![state.attachments[0].id.clone()]);
    let name = &state.attachments[0].id;
    assert_eq!(
        (name.len(), name.as_bytes()[14], name.matches('-').count()),
        (36, b'4', 4),
        "a UUID, as White Noise names them"
    );
    assert_eq!(state.text, "look");
}

#[tokio::test(start_paused = true)]
async fn a_refused_file_stays_beside_the_others_until_it_is_dismissed() {
    let fake = Fake::default();
    fake.with()
        .refusing_files
        .push_back(AttachmentRefusal::UnsupportedImage);
    let composer = open(&fake).await;
    let id = composer.add(&[picture(1000)], false, &[])[0]
        .clone()
        .expect("tile");
    composer.stage(&id, bytes(), MediaQuality::Standard).await;
    let state = composer.state();
    assert!(state.staging.is_empty());
    assert!(state.attachments.is_empty());
    assert_eq!(
        state.rejections[0].reason,
        RejectionReason::Refused {
            refusal: AttachmentRefusal::UnsupportedImage
        }
    );
    composer.dismiss(&state.rejections[0].id);
    assert!(composer.state().rejections.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_file_taken_out_on_its_way_in_is_cancelled_and_not_added() {
    let fake = Fake::default();
    fake.with().staging_takes = Duration::from_secs(1);
    let composer = open(&fake).await;
    let id = composer.add(&[picture(1000)], false, &[])[0]
        .clone()
        .expect("tile");
    let staging = {
        let composer = composer.clone();
        let id = id.clone();
        tokio::spawn(async move { composer.stage(&id, bytes(), MediaQuality::Standard).await })
    };
    pass(Duration::from_millis(100)).await;
    composer.remove_attachment(&id).await.expect("removed");
    pass(Duration::from_secs(1)).await;
    staging.await.expect("staged");
    let state = composer.state();
    assert!(state.staging.is_empty());
    assert!(state.attachments.is_empty());
    assert!(state.rejections.is_empty(), "a cancel is not a refusal");
    assert!(draft_files(&fake).is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_attachment_of_the_draft_is_taken_out_and_the_text_stays() {
    let fake = Fake::default();
    fake.with().draft = Some((
        "hi".to_owned(),
        None,
        vec!["one".to_owned(), "two".to_owned()],
    ));
    let composer = open(&fake).await;
    composer.remove_attachment("one").await.expect("removed");
    pass(Duration::ZERO).await;
    assert_eq!(draft_files(&fake), vec!["two".to_owned()]);
    let state = composer.state();
    assert_eq!(state.attachments.len(), 1);
    assert_eq!(state.text, "hi");
    assert_eq!(state.room, LIMITS.max_attachment_count - 1);
}

#[tokio::test(start_paused = true)]
async fn new_sound_takes_the_place_of_the_text_and_of_the_earlier_sound() {
    let fake = Fake::default();
    fake.with().draft = Some((
        "words".to_owned(),
        Some("cd".to_owned()),
        vec!["sound-old".to_owned(), "picture".to_owned()],
    ));
    let composer = open(&fake).await;
    let revision = composer.state().text_revision;
    let id = composer.add(&[sound()], false, &[])[0]
        .clone()
        .expect("tile");
    let state = composer.state();
    assert_eq!(state.text, "", "the page empties its field");
    assert_eq!(state.text_revision, revision + 1);
    composer.stage(&id, bytes(), MediaQuality::Standard).await;
    pass(SAVE_DELAY).await;
    let files = draft_files(&fake);
    assert_eq!(files.len(), 2);
    assert_eq!(files[0], "picture");
    assert!(files[1].starts_with("sound-") && files[1] != "sound-old");
    let (content, reply, _) = fake.with().draft.clone().expect("draft");
    assert_eq!(content, "");
    assert_eq!(reply.as_deref(), Some("cd"), "the answer stays");
}

#[tokio::test(start_paused = true)]
async fn the_picker_s_tiles_show_at_once_and_the_files_take_their_place() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let reserved = composer.reserve(&[MediaAttachmentKind::Video, MediaAttachmentKind::Image]);
    let state = composer.state();
    assert_eq!(state.staging.len(), 2);
    assert!(
        state
            .staging
            .iter()
            .all(|tile| tile.copying && tile.name.is_none())
    );
    assert_eq!(state.staging[0].kind, MediaAttachmentKind::Video);

    composer
        .remove_attachment(&reserved[1])
        .await
        .expect("removed");
    let answers = composer.add(&[picture(10), picture(20)], false, &reserved);
    assert!(answers[0].is_some());
    assert_eq!(answers[1], None, "its tile was taken out meanwhile");
    let state = composer.state();
    assert_eq!(state.staging.len(), 1);
    assert!(!state.staging[0].copying);
    assert!(state.rejections.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_media_message_s_send_ends_the_refusals() {
    let fake = Fake::default();
    fake.with().draft = Some((String::new(), None, vec!["one".to_owned()]));
    let composer = open(&fake).await;
    composer.add(&[picture(LIMITS.max_image_source_bytes + 1)], false, &[]);
    assert_eq!(composer.state().rejections.len(), 1);
    assert!(composer.send(1).await.expect("sent"));
    assert!(composer.state().rejections.is_empty());
}

fn recording(seconds: f64) -> VoiceRecording {
    VoiceRecording {
        source: bytes(),
        media_type: "audio/mp4".to_owned(),
        duration_seconds: seconds,
        // One loud moment in each of 36 parts of 360 levels.
        levels: (0..360)
            .map(|index| if index % 10 == 0 { 0.9 } else { 0.1 })
            .collect(),
    }
}

async fn record(composer: &Composer<Fake>, sends_when_ready: bool, editing: bool) -> VoiceOutcome {
    composer
        .add_voice(
            recording(3.0),
            sends_when_ready,
            editing,
            MediaQuality::Standard,
        )
        .await
        .expect("added")
}

#[tokio::test(start_paused = true)]
async fn a_recording_goes_in_place_of_the_text_and_of_the_earlier_sound() {
    let fake = Fake::default();
    fake.with().draft = Some((
        "words".to_owned(),
        Some("cd".to_owned()),
        vec!["sound-old".to_owned(), "picture".to_owned()],
    ));
    let composer = open(&fake).await;
    let VoiceOutcome::Added {
        attachment_id,
        sends,
    } = record(&composer, false, false).await
    else {
        panic!("added");
    };
    assert!(!sends, "nothing is sent without being asked to");
    pass(SAVE_DELAY).await;
    assert_eq!(
        draft_files(&fake),
        vec!["picture".to_owned(), format!("sound-{attachment_id}")]
    );
    let state = composer.state();
    assert_eq!(state.text, "");
    assert_eq!(state.attachments.len(), 2);
    let (content, reply, _) = fake.with().draft.clone().expect("draft");
    assert_eq!((content.as_str(), reply.as_deref()), ("", Some("cd")));
    let (name, voice, length, waveform) = fake.with().requests[0].clone();
    let name = name.expect("a name");
    assert!(name.starts_with("voice-") && name.ends_with(".m4a"));
    assert!(voice);
    assert_eq!(length, Some(3.0));
    assert_eq!(waveform, vec![0.9; 36], "the loudest level of each part");
}

#[tokio::test(start_paused = true)]
async fn a_hold_sends_at_its_end_only_when_the_composer_is_as_it_was_and_nothing_is_edited() {
    let fake = Fake::default();
    let composer = open(&fake).await;
    let sends = |outcome: VoiceOutcome| match outcome {
        VoiceOutcome::Added { sends, .. } => sends,
        _ => panic!("added"),
    };
    composer.hold_began();
    assert!(sends(record(&composer, true, false).await));

    composer.hold_began();
    assert!(!sends(record(&composer, false, false).await), "a tap");
    composer.hold_began();
    assert!(!sends(record(&composer, true, true).await), "an edit");
    assert!(!sends(record(&composer, true, false).await), "no hold");

    let mut page = Page(0);
    composer.hold_began();
    page.text(&composer, "Hi");
    assert!(!sends(record(&composer, true, false).await), "typed");
    composer.hold_began();
    page.reply(&composer, Some("ab"));
    assert!(!sends(record(&composer, true, false).await), "answers");
}

#[tokio::test(start_paused = true)]
async fn a_recording_is_refused_when_the_message_has_as_many_as_it_may_but_the_sound_it_replaces() {
    let fake = Fake::default();
    let most = LIMITS.max_attachment_count as usize;
    let pictures: Vec<String> = (0..most).map(|index| format!("p{index}")).collect();
    fake.with().draft = Some((String::new(), None, pictures.clone()));
    let composer = open(&fake).await;
    assert!(
        record(&composer, false, false).await
            == VoiceOutcome::LimitReached {
                max_count: LIMITS.max_attachment_count
            }
    );
    assert!(fake.with().requests.is_empty());

    let mut fewer = pictures[1..].to_vec();
    fewer.push("sound-old".to_owned());
    fake.changed_elsewhere("");
    fake.with().draft = Some((String::new(), None, fewer));
    let composer = open(&fake).await;
    assert!(matches!(
        record(&composer, false, false).await,
        VoiceOutcome::Added { .. }
    ));
    assert_eq!(draft_files(&fake).len(), most);
}

#[test]
fn a_recording_is_named_voice_and_its_seconds_as_the_recorder_does() {
    assert_eq!(
        voice_file_name("audio/mp4", 1_772_443_800),
        "voice-1772443800.m4a"
    );
    assert_eq!(voice_file_name("audio/webm;codecs=opus", 7), "voice-7.webm");
    assert_eq!(voice_file_name("audio/x-m4a", 7), "voice-7.m4a");
    assert_eq!(voice_file_name("", 7), "voice-7.m4a");
}
