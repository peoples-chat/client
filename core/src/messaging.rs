//! Internet messaging: Marmot over Nostr relays, through MDK's multi-account app runtime.
//!
//! This is the link to MDK (#59): open the runtime, create, list and delete accounts, and wait
//! until an account's relay lists, profile and KeyPackage are on the relays. Direct chats (#19):
//! start one with another account, follow the account's chats and invitations, and accept an
//! invitation. Text (#20): send it, read a chat's history and follow new messages and their
//! delivery. Relays (#43): follow whether the account's connections to its relays are open.
//! [`crate::Core`] builds the interface's commands and events on it (#16).
//!
//! Account keys stay inside MDK (#17). It keeps them in the platform's key store and signs with
//! them itself, and an external signer can take their place. Nothing here reads them. Details:
//! `docs/mdk.md`, "The account key".

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use cgka_traits::engine::GroupEvent;
use cgka_traits::{GroupId, TransportEndpoint};
use marmot_account::AccountSecretStore;
use marmot_app::{
    AccountRelayListBootstrap, AccountSetupReadiness, AccountSetupRequest, AppError,
    AppGroupLifecycleState, AppGroupMlsState, AppGroupRecord, MarmotApp, MarmotAppConfig,
    MarmotAppEvent, MarmotAppRuntime, MarmotDeployment, PendingWelcomeDelivery, RelayLiveness,
    RelayLivenessStatus, RetentionSweepStatus, RuntimeChatsSubscription, RuntimeEventsSubscription,
    RuntimeRelayLivenessSubscription, RuntimeTimelineMessageUpdate,
    RuntimeTimelineMessagesSubscription, SelfMembership, TimelineMessageChange,
    TimelineMessageQuery, TimelineMessageRecord, TimelinePagination, TimelineRemoveReason,
    UserProfileMetadata,
};
use nostr::types::RelayUrl;

use crate::photo::MAX_PHOTO_BYTES;
use zeroize::Zeroizing;

/// How often [`Messaging::wait_until_published`] checks the account's setup state.
const READINESS_POLL: Duration = Duration::from_millis(50);
/// How long [`Messaging::contact_name`] waits for a profile from the relays.
const PROFILE_TIMEOUT: Duration = Duration::from_secs(10);
/// How long [`Messaging::accept_direct_chat`] retries while the account is busy, as `wn` does.
const ACCEPT_RETRY_FOR: Duration = Duration::from_secs(30);
const ACCEPT_RETRY_POLL: Duration = Duration::from_millis(50);
/// How many of a chat's latest messages [`Messaging::chat_messages`] reads: MDK's largest page.
const HISTORY_LIMIT: usize = 200;
/// The surface that MDK's audit log records for a key export: a fixed label, never a person or a
/// key.
const EXPORT_CALLER: &str = "peoples_chat_core::Core::export_account_key";
/// How often [`Messaging::chat_membership`] tries while the chat is changing, and how long it
/// waits in between.
const MEMBERSHIP_ATTEMPTS: usize = 5;
const MEMBERSHIP_RETRY: Duration = Duration::from_millis(100);
/// MDK's kind for chat messages (NIP-C7).
const CHAT_KIND: u64 = 9;
/// The app's own kind for an invitation's token (#95), which the invited person's app sends
/// once, right after it starts the chat. MDK refuses the kinds it acts on itself; this isn't one.
/// White Noise shows a kind it doesn't know, for Android as a bubble of its raw content and for
/// iOS as an "Unsupported event" card (#123). That does no harm here: only the inviter's app,
/// which is peoples.chat, receives the token.
pub const INVITE_TOKEN_KIND: u64 = 9_910;
/// The app event that carried a version 0 radio address record (#34), in builds before the
/// records moved into the chat's state (#128). Still read, never sent.
pub const RADIO_ADDRESS_KIND: u64 = 9_911;
/// The mark MDK puts on a message of ours that no relay would take.
const LOCAL_PUBLISH_FAILED: &str = "local_publish_failed";
/// Makes each send's client token unique within this process.
static SENDS: AtomicU64 = AtomicU64::new(0);

/// Relays for new accounts unless the app is built with others (#18): their account relays
/// (kind 10002). New accounts publish their relay lists, profile and KeyPackage here, and the
/// chats this app starts go through them.
///
/// The project's own relay (#90, `relay/`), then the five White Noise for Android gives a new
/// account (#175). White Noise looks a contact's relay lists up only on its own relays (#22), so
/// it finds accounts made here because these include them.
pub const DEFAULT_RELAYS: &[&str] = &[
    PEOPLES_CHAT_RELAY,
    "wss://relay.us.whitenoise.chat",
    "wss://relay.eu.whitenoise.chat",
    "wss://nos.lol",
    "wss://relay.primal.net",
    "wss://whitenoise.nostrdev.com",
];

/// The inbox relays (kind 10050) of accounts on the [`DEFAULT_RELAYS`] (#175): White Noise's two
/// and the project's own, as White Noise for Android has them with ours added. Invitations to
/// chats arrive here.
pub const DEFAULT_INBOX_RELAYS: &[&str] = &[
    PEOPLES_CHAT_RELAY,
    "wss://relay.us.whitenoise.chat",
    "wss://relay.eu.whitenoise.chat",
];

/// Every set of defaults before #175, each for both relay lists: the one with the project's relay
/// (#90), and the three relays before it. Accounts made with any of them get the new lists once
/// (see [`Messaging::renew_relay_lists`]).
pub const PREVIOUS_DEFAULT_RELAYS: &[&[&str]] = &[
    &[
        PEOPLES_CHAT_RELAY,
        "wss://relay.damus.io",
        "wss://nos.lol",
        "wss://relay.primal.net",
    ],
    &[
        "wss://relay.damus.io",
        "wss://nos.lol",
        "wss://relay.primal.net",
    ],
];

/// Where profile photos are uploaded (#94): White Noise's server for profile photos, the proof of
/// concept's choice on 22 November 2026. The project's own media server comes with #11.
pub const DEFAULT_MEDIA_SERVER: &str = "https://blossom.primal.net";

/// White Noise's relays (#113). White Noise reads its users' contacts' profiles from these. It
/// keeps a copy there of what it found when it first looked the person up. So each profile change
/// is copied here too, or White Noise users keep seeing the old name and photo.
pub const WHITE_NOISE_RELAYS: &[&str] = &[
    "wss://relay.us.whitenoise.chat",
    "wss://relay.eu.whitenoise.chat",
    "wss://whitenoise.nostrdev.com",
];

/// Media servers signed into each chat the core starts (#120): the two White Noise founds its
/// chats with, provisionally. Each takes opaque `application/octet-stream` uploads, which is
/// what encrypted media looks like. Who runs the project's own is decided later (#11).
pub const CHAT_MEDIA_SERVERS: &[&str] =
    &["https://blossom.divine.video", "https://blossom.ditto.pub"];

/// The name our KeyPackages carry in their NIP-89 `client` tag (#120), as White Noise's carry
/// its own. Display metadata only.
pub const CLIENT_NAME: &str = "peoples.chat";

/// Whether `relays` are the public [`DEFAULT_RELAYS`], in any order and however spelled.
fn on_default_relays(relays: &[String]) -> bool {
    same_relays(relays, DEFAULT_RELAYS)
}

/// Whether `relays` are `set`, in any order and however spelled.
fn same_relays(relays: &[String], set: &[&str]) -> bool {
    let relays: std::collections::BTreeSet<String> =
        relays.iter().map(|relay| canonical_relay(relay)).collect();
    let set: std::collections::BTreeSet<String> =
        set.iter().map(|relay| canonical_relay(relay)).collect();
    relays == set
}

/// The inbox relays (kind 10050) for accounts on `relays` (#175): [`DEFAULT_INBOX_RELAYS`] on the
/// public [`DEFAULT_RELAYS`], else `relays` themselves.
pub fn inbox_relays(relays: &[String]) -> Vec<String> {
    if on_default_relays(relays) {
        DEFAULT_INBOX_RELAYS
            .iter()
            .map(|relay| (*relay).to_owned())
            .collect()
    } else {
        relays.to_vec()
    }
}

/// The sets of relays accounts on `relays` may have from before #175: [`PREVIOUS_DEFAULT_RELAYS`]
/// on the public [`DEFAULT_RELAYS`], else none, so a build with relays of its own renews no
/// account.
pub fn previous_relays(relays: &[String]) -> Vec<Vec<String>> {
    PREVIOUS_DEFAULT_RELAYS
        .iter()
        .map(|set| only_on_defaults(relays, set))
        .filter(|set| !set.is_empty())
        .collect()
}

/// `values` when the app is on the public [`DEFAULT_RELAYS`], else nothing: a build with relays
/// of its own, such as a test relay, stays off public servers.
fn only_on_defaults(relays: &[String], values: &[&str]) -> Vec<String> {
    if on_default_relays(relays) {
        values.iter().map(|value| (*value).to_owned()).collect()
    } else {
        Vec::new()
    }
}

/// The relays that get a copy of each profile change (#113). An app on the public
/// [`DEFAULT_RELAYS`] gets White Noise's. A build with relays of its own, such as a test relay,
/// gets none, so that it stays off public relays.
pub fn profile_copy_relays(relays: &[String]) -> Vec<String> {
    only_on_defaults(relays, WHITE_NOISE_RELAYS)
}

/// The media servers new chats get (#120): [`CHAT_MEDIA_SERVERS`] on the public
/// [`DEFAULT_RELAYS`], none for a build with relays of its own. A chat started without any can
/// never carry photos or files.
pub fn chat_media_servers(relays: &[String]) -> Vec<String> {
    only_on_defaults(relays, CHAT_MEDIA_SERVERS)
}

/// The relays people are also looked up on, besides the app's own (#120): White Noise's, on the
/// public [`DEFAULT_RELAYS`]. White Noise users publish their relay lists and KeyPackages there,
/// and may never have published anywhere else. A build with relays of its own gets none.
pub fn lookup_relays(relays: &[String]) -> Vec<String> {
    only_on_defaults(relays, WHITE_NOISE_RELAYS)
}

/// The relay the project runs and pays for (#90). Its configuration is in `relay/`.
pub const PEOPLES_CHAT_RELAY: &str = "wss://relay.peoples.chat";

/// Relays the project runs, which the interface shows as run by peoples.chat (#88).
pub const PROJECT_RELAYS: &[&str] = &[PEOPLES_CHAT_RELAY];

/// Where the core keeps its messaging data and which relays it starts with.
#[derive(Clone, Debug)]
pub struct MessagingOptions {
    /// Folder for MDK's encrypted databases. One installation of the app uses one folder, and
    /// only one runtime at a time may open it.
    pub data_dir: PathBuf,
    /// Relays for new accounts: their account relays (kind 10002). Their relay lists, profile
    /// and KeyPackage are published here, and the chats this core starts go through them.
    pub relays: Vec<String>,
    /// The inbox relays (kind 10050) new accounts name, where invitations to them go: usually
    /// [`inbox_relays`] (#175). Empty names [`Self::relays`].
    pub inbox_relays: Vec<String>,
    /// Keychain service under which account keys are stored, one entry per account.
    pub keychain_service: String,
    /// Keeps account keys in a file in the data folder instead of the platform's key store. This
    /// is for development builds on computers (#115). A key moves between the two at the first
    /// start of a build that keeps keys somewhere other than the build before did.
    pub keys_in_file: bool,
    /// Allows relays (`ws://`) and media servers (`http://`) on the loopback interface, for tests
    /// and local development.
    pub allow_loopback: bool,
    /// The media server profile photos go to; `None` for [`DEFAULT_MEDIA_SERVER`] (#94).
    pub media_server: Option<String>,
    /// Relays that also get a copy of each profile change, usually [`profile_copy_relays`]
    /// (#113). MDK copies in the background, so a failed copy never fails the change. It copies
    /// nothing for an account on loopback relays.
    pub profile_copies: Vec<String>,
    /// Media servers signed into each chat this core starts, usually [`chat_media_servers`]
    /// (#120). MDK writes them into the chat's state when it founds the chat. With none, the chat
    /// carries no photos or files for anyone in it, for good: nothing can add them later.
    pub chat_media_servers: Vec<String>,
    /// Relays people are looked up on besides [`Self::relays`], usually [`lookup_relays`]
    /// (#120): their relay lists, and their KeyPackages when their lists name no relays.
    pub lookup_relays: Vec<String>,
    /// The sets of relays accounts made before #175 have, usually [`previous_relays`]. An account
    /// that still has any of them as either list gets [`Self::relays`] and
    /// [`Self::inbox_relays`] once, when the core starts. Empty renews no account.
    pub previous_relays: Vec<Vec<String>>,
}

/// What another account's profile says about it, as the relays have it now.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ContactProfile {
    pub name: Option<String>,
    /// The address of the account's photo.
    pub picture: Option<String>,
}

/// An account's two relay lists, each as relay addresses.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RelayLists {
    /// Account relays (kind 10002, NIP-65): where its KeyPackage and profile are.
    pub account: Vec<String>,
    /// Inbox relays (kind 10050): where invitations to it go.
    pub inbox: Vec<String>,
}

/// An account created on this device.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewAccount {
    /// The account's public key, in hex. MDK also uses it as the account's label.
    pub public_key_hex: String,
}

/// An account on this device that can sign.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExistingAccount {
    /// The account's public key, in hex.
    pub public_key_hex: String,
    /// The profile name, when MDK knows it.
    pub name: Option<String>,
}

/// What a chat is now, by its state in MDK (#125).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatForm {
    /// No name and two accounts: the account and the contact.
    Direct,
    /// Only the account is left: the contact left, or deleted their account.
    Alone,
    /// The chat has a name, or more than two accounts. MDK no longer counts it as direct.
    Group,
}

/// A chat as MDK holds it. The core shows direct chats, and keeps following one by its id once
/// it stops being direct (#125).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DirectChat {
    /// The MLS group id, in hex. It stays the same for the chat's life.
    pub id: String,
    /// The other person's public key, in hex, while the chat has exactly two accounts. Empty
    /// otherwise: the core knows whom a chat that was direct is with.
    pub peer_hex: String,
    pub form: ChatForm,
    /// The other person invited the account, and it has not accepted yet.
    pub invitation: bool,
    /// The account is still in the chat: the chat is not archived, left or removed.
    pub active: bool,
    /// The relays the chat's messages go through, as [`canonical_relay`] spells them. Empty when
    /// the core made this value itself rather than reading it from MDK.
    pub relays: Vec<String>,
    /// After how many seconds new messages disappear, when someone in the chat turned
    /// disappearing messages on (#124). `None` when they are off, or when the core made this
    /// value itself.
    pub disappear_after: Option<u64>,
}

/// The account's chats as they were when following began, then each one that changes. Groups
/// come too: the core decides by id which of them it shows (#125).
pub struct DirectChats {
    account_hex: String,
    subscription: RuntimeChatsSubscription,
}

impl DirectChats {
    /// The chats when following began, invitations included.
    pub fn current(&self) -> Vec<DirectChat> {
        self.subscription
            .snapshot
            .iter()
            .map(|record| direct_chat(&self.account_hex, record))
            .collect()
    }

    /// The next chat that was added or changed. `None` once messaging has stopped.
    pub async fn next(&mut self) -> Option<DirectChat> {
        let record = self.subscription.recv().await?;
        Some(direct_chat(&self.account_hex, &record))
    }
}

/// A message in a direct chat, as MDK holds it (#20). Most are text. Others the core can't show
/// yet carry a [`Placeholder`] saying what they are, so that nothing arrives unnoticed (#123).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TextMessage {
    /// The id of the chat it belongs to.
    pub chat_id: String,
    /// MDK's id for the message: the id of its signed inner event. Both phones know the message by
    /// it, from sending through every restart.
    pub id: String,
    /// The account sent it, rather than received it.
    pub outgoing: bool,
    /// Who sent it: their public key, in hex (#125).
    pub sender_hex: String,
    /// The text; for a photo or file its caption, for a poll its question, for a chat event what
    /// happened. Empty when there is none.
    pub text: String,
    /// When the sender sent it, by the sender's clock, in milliseconds since the Unix epoch. MDK
    /// keeps whole seconds.
    pub sent_at: u64,
    /// Outgoing only: a relay has acknowledged it.
    pub acknowledged: bool,
    /// The sender changed its text since sending it (#122). `text` is the latest.
    pub edited: bool,
    /// The sender deleted it for everyone (#122). MDK has emptied `text`.
    pub deleted: bool,
    /// It lost a race between two versions of the chat's state, so it never reached the chat
    /// (#122).
    pub withdrawn: bool,
    /// When it disappears, in milliseconds since the Unix epoch (whole seconds), if it was sent
    /// while the chat's messages disappear (#124). MDK pins it to the message: the sender's
    /// clock when it was sent, plus the chat's timer then.
    pub expires_at: Option<u64>,
    /// What the message is when it isn't plain text (#123).
    pub placeholder: Option<Placeholder>,
    /// The message it answers, for a reply or a thread message (#123).
    pub reply_to: Option<Quote>,
    /// The reactions to it, most frequent first (#123).
    pub reactions: Vec<Reaction>,
}

/// What a message is, when the core can't show it as text (#123).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Placeholder {
    Photo,
    Video,
    Audio,
    /// Any other attachment, or attachments of different sorts.
    File,
    Sticker,
    Poll,
    /// A change to the chat itself, such as someone leaving it.
    ChatEvent,
    /// A kind of message the core doesn't know.
    Unsupported,
}

/// The message a reply answers, as MDK previews it (#123).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Quote {
    pub message_id: String,
    /// The account sent the quoted message. `None` when the quoted message isn't available.
    pub outgoing: Option<bool>,
    /// Its text, as for [`TextMessage::text`].
    pub text: String,
    pub placeholder: Option<Placeholder>,
}

/// One emoji that people reacted with, and how many did (#123).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reaction {
    pub emoji: String,
    pub count: u32,
    /// The account is among them.
    pub mine: bool,
}

/// MDK's kinds that the timeline has rows for and the core knows (NIP-88 polls, NIP-22 thread
/// messages, group system rows).
const POLL_KIND: u64 = 1_068;
const THREAD_KIND: u64 = 1_111;
const GROUP_SYSTEM_KIND: u64 = 1_210;

/// The message in `record` as the account `account_hex` sees it, unless it is one of the core's
/// own app events: an invitation's token or a radio address record. Anything else shows, as text
/// or as a [`Placeholder`] (#123). A deleted message shows as deleted, without its text, its
/// quote or what it was: MDK no longer tells (#122).
fn text_message(account_hex: &str, record: &TimelineMessageRecord) -> Option<TextMessage> {
    let outgoing = match record.direction.as_str() {
        "sent" => true,
        "received" => false,
        _ => return None,
    };
    if matches!(record.kind, INVITE_TOKEN_KIND | RADIO_ADDRESS_KIND) {
        return None;
    }
    if record.deleted {
        return Some(TextMessage {
            chat_id: record.group_id_hex.clone(),
            id: record.message_id_hex.clone(),
            outgoing,
            sender_hex: record.sender.clone(),
            sent_at: record.timeline_at.saturating_mul(1000),
            acknowledged: outgoing
                && (record.source_message_id_hex.is_some() || record.recipient_confirmed),
            deleted: true,
            withdrawn: is_withdrawn(record),
            expires_at: record
                .retention_expires_at
                .map(|seconds| seconds.saturating_mul(1000)),
            ..TextMessage::default()
        });
    }
    let placeholder = placeholder(
        record.kind,
        &record.tags,
        record.media.as_ref(),
        record.source_epoch,
    );
    let text = match (&record.poll, &record.group_system) {
        (Some(poll), _) => poll.question.clone(),
        (_, Some(system)) => system.text.clone(),
        // MDK has nothing to show for a message it doesn't know, or a chat event it can't read.
        // Their content may be anything.
        _ if matches!(
            placeholder,
            Some(Placeholder::Unsupported | Placeholder::ChatEvent)
        ) =>
        {
            String::new()
        }
        _ => record.plaintext.clone(),
    };
    Some(TextMessage {
        chat_id: record.group_id_hex.clone(),
        id: record.message_id_hex.clone(),
        outgoing,
        sender_hex: record.sender.clone(),
        text: text.trim().to_owned(),
        sent_at: record.timeline_at.saturating_mul(1000),
        acknowledged: outgoing
            && (record.source_message_id_hex.is_some() || record.recipient_confirmed),
        edited: !record.deleted && record.edit.is_some(),
        deleted: record.deleted,
        withdrawn: is_withdrawn(record),
        expires_at: record
            .retention_expires_at
            .map(|seconds| seconds.saturating_mul(1000)),
        placeholder,
        reply_to: quote(account_hex, record),
        reactions: reactions(account_hex, &record.reactions),
    })
}

/// What a message of `kind` with `tags` and `media` is, when it isn't plain text.
fn placeholder(
    kind: u64,
    tags: &[Vec<String>],
    media: Option<&serde_json::Value>,
    source_epoch: Option<u64>,
) -> Option<Placeholder> {
    match kind {
        // Since MDK 0.19 an agent's reply is an ordinary chat message: its live preview, which
        // was another kind, is gone (#121).
        CHAT_KIND | THREAD_KIND => {
            if tags
                .iter()
                .any(|tag| tag.first().is_some_and(|name| name == "sticker"))
            {
                Some(Placeholder::Sticker)
            } else {
                media.and_then(|media| attachments(media, source_epoch))
            }
        }
        POLL_KIND => Some(Placeholder::Poll),
        GROUP_SYSTEM_KIND => Some(Placeholder::ChatEvent),
        _ => Some(Placeholder::Unsupported),
    }
}

/// What a message's attachments are, from MDK's `imeta` media: photos, videos or audio when all
/// are of that sort, else files. `None` without attachments. One MDK can't read is a file.
fn attachments(media: &serde_json::Value, source_epoch: Option<u64>) -> Option<Placeholder> {
    // Only the attachments' types matter here, not where they can be downloaded from.
    let outcomes =
        marmot_app::media_attachment_outcomes_from_media_json(Some(media), source_epoch, true);
    let mut sorts = outcomes.iter().map(|outcome| match outcome {
        marmot_app::MediaAttachmentOutcome::Accepted { reference, .. } => {
            match reference.media_type.split('/').next() {
                Some("image") => Placeholder::Photo,
                Some("video") => Placeholder::Video,
                Some("audio") => Placeholder::Audio,
                _ => Placeholder::File,
            }
        }
        marmot_app::MediaAttachmentOutcome::Rejected { .. } => Placeholder::File,
    });
    let first = sorts.next()?;
    Some(if sorts.all(|sort| sort == first) {
        first
    } else {
        Placeholder::File
    })
}

/// The message `record` answers: a reply's quote, or a thread message's parent, which MDK both
/// links by `reply_to_message_id_hex` (#123).
fn quote(account_hex: &str, record: &TimelineMessageRecord) -> Option<Quote> {
    let message_id = record.reply_to_message_id_hex.clone()?;
    let Some(preview) = record
        .reply_preview
        .as_ref()
        .filter(|preview| !preview.deleted)
    else {
        // The quoted message is gone, or never reached this device.
        return Some(Quote {
            message_id,
            outgoing: None,
            text: String::new(),
            placeholder: None,
        });
    };
    let placeholder = placeholder(
        preview.kind,
        &preview.tags,
        preview.media.as_ref(),
        preview.source_epoch,
    );
    let text = match placeholder {
        Some(Placeholder::Unsupported) => String::new(),
        Some(Placeholder::ChatEvent) => {
            marmot_app::group_system_event_from_message(preview.kind, &preview.plaintext)
                .map(|system| system.text)
                .unwrap_or_default()
        }
        _ => preview.plaintext.clone(),
    };
    Some(Quote {
        message_id,
        outgoing: Some(preview.sender == account_hex),
        text: text.trim().to_owned(),
        placeholder,
    })
}

/// The reactions in `summary`, one per emoji, most frequent first, then in the order MDK keeps
/// them. NIP-25's `+` and `-` are a like and a dislike.
fn reactions(account_hex: &str, summary: &marmot_app::TimelineReactionSummary) -> Vec<Reaction> {
    let mut reactions: Vec<Reaction> = Vec::new();
    for (emoji, senders) in &summary.by_emoji {
        let emoji = match emoji.trim() {
            "" | "+" => "👍",
            "-" => "👎",
            emoji => emoji,
        };
        let count = u32::try_from(senders.len()).unwrap_or(u32::MAX);
        let mine = senders.iter().any(|sender| sender == account_hex);
        // `+` and an empty reaction are both a like.
        if let Some(known) = reactions.iter_mut().find(|known| known.emoji == emoji) {
            known.count = known.count.saturating_add(count);
            known.mine |= mine;
        } else {
            reactions.push(Reaction {
                emoji: emoji.to_owned(),
                count,
                mine,
            });
        }
    }
    reactions.sort_by_key(|reaction| std::cmp::Reverse(reaction.count));
    reactions
}

/// Whether MDK withdrew `record` when the chat's state was settled: it was on the losing side
/// of two versions of the chat's state. A message no relay would take isn't: MDK keeps it, and
/// it shows as not sent yet.
fn is_withdrawn(record: &TimelineMessageRecord) -> bool {
    record
        .invalidation_status
        .as_deref()
        .is_some_and(|status| status != LOCAL_PUBLISH_FAILED)
}

/// An invitation's token that the other person sent in a chat (#95).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InviteToken {
    pub chat_id: String,
    pub token: String,
}

/// The invitation's token in `record`, if it is one the other person sent.
fn invite_token(record: &TimelineMessageRecord) -> Option<InviteToken> {
    (record.kind == INVITE_TOKEN_KIND && record.direction == "received" && !record.deleted).then(
        || InviteToken {
            chat_id: record.group_id_hex.clone(),
            token: record.plaintext.trim().to_owned(),
        },
    )
}

/// A radio address record that the other person sent in a chat (#34), as it came: the core
/// reads it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RadioAddressItem {
    pub chat_id: String,
    pub record: String,
}

/// The radio address record in `record`, if it is one the other person sent.
fn radio_address(record: &TimelineMessageRecord) -> Option<RadioAddressItem> {
    (record.kind == RADIO_ADDRESS_KIND && record.direction == "received" && !record.deleted).then(
        || RadioAddressItem {
            chat_id: record.group_id_hex.clone(),
            record: record.plaintext.clone(),
        },
    )
}

/// What can come in a chat, as the core follows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChatItem {
    Text(TextMessage),
    InviteToken(InviteToken),
    RadioAddress(RadioAddressItem),
    /// MDK took a message out of the chat's timeline, other than for its time being up (#122).
    Removed(RemovedMessage),
    /// A chat message MDK has that isn't a text message, such as media or a sticker. The core
    /// drops any copy of its own (#127).
    Unshown {
        message_id: String,
    },
    /// MDK deleted the message `message_id` because its time was up (#124).
    Expired {
        message_id: String,
    },
}

/// A message MDK took out of a chat's timeline, and why.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemovedMessage {
    pub chat_id: String,
    pub id: String,
    pub removal: Removal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Removal {
    /// It lost a race between two versions of the chat's state: it never reached the chat.
    Withdrawn,
    /// It is gone from this device: the user discarded an own message that reached no one.
    Gone,
}

/// The removal in `change`, unless it is something else. `NoLongerMatchesQuery` is about the
/// subscription's query, which asks for every message, not about the message. `Pruned` is an
/// expired message, which [`ChatItem::Expired`] takes (#124).
fn removed_message(chat_id: &str, change: &TimelineMessageChange) -> Option<RemovedMessage> {
    let TimelineMessageChange::Remove {
        message_id_hex,
        reason,
    } = change
    else {
        return None;
    };
    let removal = match reason {
        TimelineRemoveReason::Invalidated => Removal::Withdrawn,
        TimelineRemoveReason::Cleared => Removal::Gone,
        TimelineRemoveReason::Pruned | TimelineRemoveReason::NoLongerMatchesQuery => return None,
    };
    Some(RemovedMessage {
        chat_id: chat_id.to_owned(),
        id: message_id_hex.clone(),
        removal,
    })
}

fn chat_item(account_hex: &str, record: &TimelineMessageRecord) -> Option<ChatItem> {
    text_message(account_hex, record)
        .map(ChatItem::Text)
        .or_else(|| invite_token(record).map(ChatItem::InviteToken))
        .or_else(|| radio_address(record).map(ChatItem::RadioAddress))
        .or_else(|| {
            (record.kind == CHAT_KIND).then(|| ChatItem::Unshown {
                message_id: record.message_id_hex.clone(),
            })
        })
}

/// What comes in the account's chats as it is added or changes: messages, for example when a
/// relay acknowledges one of ours or someone reacts to one, and invitations' tokens.
pub struct ChatItems {
    account_hex: String,
    subscription: RuntimeTimelineMessagesSubscription,
    ready: VecDeque<ChatItem>,
}

impl ChatItems {
    /// The next item that was added or changed. `None` once messaging has stopped.
    pub async fn next(&mut self) -> Option<ChatItem> {
        loop {
            if let Some(item) = self.ready.pop_front() {
                return Some(item);
            }
            match self.subscription.recv().await? {
                // MDK fell behind and sends its latest messages again.
                RuntimeTimelineMessageUpdate::Page { page } => {
                    self.ready.extend(
                        page.messages
                            .iter()
                            .filter_map(|m| chat_item(&self.account_hex, m)),
                    );
                }
                RuntimeTimelineMessageUpdate::Projection(projection) => {
                    let chat_id = &projection.update.group_id_hex;
                    for change in &projection.update.timeline_changes {
                        match change {
                            TimelineMessageChange::Upsert { message, .. } => {
                                self.ready.extend(chat_item(&self.account_hex, message));
                            }
                            // The retention sweep deleted it (#124).
                            TimelineMessageChange::Remove {
                                message_id_hex,
                                reason: TimelineRemoveReason::Pruned,
                            } => self.ready.push_back(ChatItem::Expired {
                                message_id: message_id_hex.clone(),
                            }),
                            // Withdrawn, or gone from this device otherwise (#122).
                            TimelineMessageChange::Remove { .. } => {
                                self.ready.extend(
                                    removed_message(chat_id, change).map(ChatItem::Removed),
                                );
                            }
                        }
                    }
                }
            }
        }
    }
}

/// The chat in `record`, and what it is now (#125). The account's own device group, of one
/// account, reads as [`ChatForm::Alone`]; the core never showed it, so it ignores it.
fn direct_chat(account_hex: &str, record: &AppGroupRecord) -> DirectChat {
    // The other account of a two-account roster, named or not.
    let peer = |members: &Option<Vec<String>>| {
        let members = members.as_ref()?;
        if members.len() != 2 || !members.iter().any(|member| member == account_hex) {
            return None;
        }
        members
            .iter()
            .find(|member| *member != account_hex)
            .cloned()
    };
    let (form, peer_hex) = if let Some(peer_hex) = peer(&record.direct_member_ids_hex) {
        (ChatForm::Direct, peer_hex)
    } else if record.member_count == Some(1) {
        (ChatForm::Alone, String::new())
    } else {
        (
            ChatForm::Group,
            peer(&record.presentation_member_ids_hex).unwrap_or_default(),
        )
    };
    DirectChat {
        id: record.group_id_hex.clone(),
        peer_hex,
        form,
        invitation: record.pending_confirmation,
        active: !record.archived && matches!(record.self_membership, SelfMembership::Member),
        relays: record
            .nostr_routing
            .relays
            .iter()
            .map(|relay| canonical_relay(relay))
            .collect(),
        // Marmot: 0 means off (message-retention-v1).
        disappear_after: Some(record.message_retention.disappearing_message_secs)
            .filter(|secs| *secs > 0),
    }
}

/// An invitation to a chat, an MLS Welcome, that MDK could not deliver to the other person's
/// inbox relays yet (#126). MDK keeps it and can send it again; it lists it until a relay has
/// taken it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UndeliveredInvitation {
    /// The chat it invites to.
    pub chat_id: String,
    /// MDK's handle for sending it again.
    pub message_id: String,
    /// When MDK recorded that it couldn't deliver it, in milliseconds since the Unix epoch.
    pub since: u64,
    /// A relay refused it as too large. MDK says nothing more specific about a failure.
    pub too_large: bool,
}

fn undelivered_invitation(pending: PendingWelcomeDelivery) -> UndeliveredInvitation {
    UndeliveredInvitation {
        chat_id: pending.group_id_hex,
        message_id: pending.message_id_hex,
        // MDK records seconds.
        since: pending.recorded_at.saturating_mul(1000),
        too_large: pending.size_class.is_some(),
    }
}

/// MDK's notices that an invitation the account sent could not be delivered (#126). MDK sends
/// each notice once per run of the app, and drops notices a slow listener missed, so they say
/// when to read [`Messaging::undelivered_invitations`] again rather than standing on their own.
pub struct InvitationFailures {
    account_hex: String,
    subscription: RuntimeEventsSubscription,
}

impl InvitationFailures {
    /// The chat of the next invitation that could not be delivered. `None` once messaging has
    /// stopped.
    pub async fn next(&mut self) -> Option<String> {
        loop {
            if let MarmotAppEvent::WelcomeDeliveryPending {
                account_id_hex,
                group_id,
                ..
            } = self.subscription.recv().await?
                && account_id_hex == self.account_hex
            {
                return Some(group_id.to_string());
            }
        }
    }
}

/// The chats that move to new MLS epochs, from when following began.
pub struct EpochChanges {
    events: tokio::sync::broadcast::Receiver<MarmotAppEvent>,
}

/// What [`EpochChanges::next`] saw.
#[derive(Debug, PartialEq, Eq)]
pub enum EpochChange {
    /// The chat with this id is in a new epoch.
    Chat(String),
    /// Some changes were missed: any chat may be in a new epoch.
    Missed,
}

impl EpochChanges {
    /// The next change. `None` once messaging has stopped.
    pub async fn next(&mut self) -> Option<EpochChange> {
        use tokio::sync::broadcast::error::RecvError;
        loop {
            match self.events.recv().await {
                Ok(MarmotAppEvent::GroupEvent(group)) => {
                    if let GroupEvent::EpochChanged { group_id, .. } = &group.event {
                        return Some(EpochChange::Chat(group_id.to_string()));
                    }
                }
                Ok(_) => {}
                Err(RecvError::Lagged(_)) => return Some(EpochChange::Missed),
                Err(RecvError::Closed) => return None,
            }
        }
    }
}

/// One of the account's relays, and whether the account's connection to it is open.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelayLink {
    /// As [`canonical_relay`] spells it.
    pub url: String,
    pub connected: bool,
}

fn relay_links(rows: &[RelayLiveness]) -> Vec<RelayLink> {
    rows.iter()
        .map(|row| RelayLink {
            url: canonical_relay(&row.url),
            // Connecting and not yet tried count as not connected: what matters is whether
            // messages can go out now.
            connected: row.status == RelayLivenessStatus::Connected,
        })
        .collect()
}

/// The account's relays and their connections as they were when following began, then each
/// change. MDK reports a connection as it opens and closes, and tries a closed one again every
/// 5 seconds. A connection that stops answering without closing counts as closed once MDK's
/// keep-alive ping goes unanswered.
pub struct RelayLinks {
    subscription: RuntimeRelayLivenessSubscription,
}

impl RelayLinks {
    /// The relays when following began.
    pub fn current(&self) -> Vec<RelayLink> {
        relay_links(&self.subscription.snapshot)
    }

    /// All the relays again, after one of them changed. `None` once messaging has stopped.
    pub async fn next(&self) -> Option<Vec<RelayLink>> {
        match self.subscription.recv().await {
            Ok(rows) => rows.map(|rows| relay_links(&rows)),
            Err(error) => {
                log::warn!("stopped following the relays: {error}");
                None
            }
        }
    }
}

/// One spelling per relay, so that a chat's relays and the account's can be compared: the
/// parsed URL without a bare trailing slash, as MDK spells them. Text that doesn't parse stays as
/// it is, trimmed.
pub fn canonical_relay(relay: &str) -> String {
    let relay = relay.trim();
    let mut spelled =
        RelayUrl::parse(relay).map_or_else(|_| relay.to_owned(), |url| url.to_string());
    let authority = spelled.find("://").map_or(0, |index| index + 3);
    if spelled[authority..]
        .find('/')
        .is_some_and(|slash| authority + slash + 1 == spelled.len())
    {
        spelled.pop();
    }
    spelled
}

#[derive(Debug, thiserror::Error)]
pub enum MessagingError {
    #[error(transparent)]
    Mdk(#[from] AppError),
    #[error("the account was not published to its relays within {0:?}")]
    PublicationTimeout(Duration),
    #[error("setting up the account stopped and needs recovery")]
    RecoveryRequired,
    #[error("{0:?} is not a chat id")]
    InvalidChatId(String),
    #[error("the chat is changing: a change to it waits for the relays")]
    EpochUnsettled,
    #[error("could not download the photo: {0}")]
    PhotoDownload(String),
}

/// Who is in a chat in one MLS epoch (#128).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatMembership {
    pub epoch: u64,
    /// Each member account's public key, in hex, and how many of its devices are in the chat.
    /// Sorted by key.
    pub members: Vec<(String, u32)>,
}

impl MessagingError {
    /// The other person's relay lists or KeyPackage could not be found, so they can't be invited.
    pub fn is_contact_unreachable(&self) -> bool {
        matches!(
            self,
            Self::Mdk(
                AppError::MissingKeyPackage { .. }
                    | AppError::MissingMemberInboxRoute(_)
                    | AppError::MissingRelayLists(_)
                    | AppError::DirectoryLookupIncomplete(_)
            )
        )
    }
}

/// The messaging side of the core: MDK's runtime over the stores in one data folder.
pub struct Messaging {
    app: MarmotApp,
    runtime: MarmotAppRuntime,
    relays: Vec<String>,
    /// The inbox relays new accounts name (#175); never empty when [`Self::relays`] isn't.
    inbox_relays: Vec<String>,
    media_server: String,
    allow_loopback: bool,
    profile_copies: Vec<String>,
    /// [`MessagingOptions::previous_relays`] (#175).
    previous_relays: Vec<Vec<String>>,
    /// Where account keys are, and the core's data key (#127).
    secrets: Arc<dyn AccountSecretStore>,
}

impl Messaging {
    /// Opens the stores in the data folder and starts the runtime. Account keys live in the
    /// platform's key store. Must run inside a Tokio runtime, which MDK's relay tasks use.
    pub async fn open(options: MessagingOptions) -> Result<Self, MessagingError> {
        let (home, secrets) = crate::keys::open_account_home(
            &options.data_dir,
            &options.keychain_service,
            options.keys_in_file,
        )
        .map_err(AppError::from)?;
        let config = MarmotAppConfig::default()
            .with_deployment(MarmotDeployment {
                new_group_media_endpoints: options.chat_media_servers.clone(),
                ..MarmotDeployment::neutral()
            })
            .with_key_package_client_name(Some(CLIENT_NAME.to_owned()))
            .with_directory_relay_urls(directory_relays(&options.relays, &options.lookup_relays))
            .with_allow_loopback_relay_endpoints(options.allow_loopback)
            .with_allow_loopback_blob_endpoints(options.allow_loopback);
        let app = MarmotApp::try_with_relays_and_account_home_and_config(
            &options.data_dir,
            options.relays.clone(),
            home,
            config,
        )?;
        let runtime = app.runtime();
        runtime.start().await?;
        let inbox_relays = if options.inbox_relays.is_empty() {
            options.relays.clone()
        } else {
            options.inbox_relays
        };
        Ok(Self {
            app,
            runtime,
            relays: options.relays,
            inbox_relays,
            media_server: options
                .media_server
                .unwrap_or_else(|| DEFAULT_MEDIA_SERVER.to_owned()),
            allow_loopback: options.allow_loopback,
            profile_copies: options.profile_copies,
            previous_relays: options.previous_relays,
            secrets,
        })
    }

    /// Whether servers on the loopback interface are allowed ([`MessagingOptions::allow_loopback`]).
    pub(crate) fn allows_loopback(&self) -> bool {
        self.allow_loopback
    }

    /// The store account keys are in.
    pub(crate) fn secret_store(&self) -> Arc<dyn AccountSecretStore> {
        self.secrets.clone()
    }

    /// Whether MDK has the message `message_id`, in any state: also deleted or withdrawn.
    pub(crate) fn has_message(&self, account_hex: &str, chat_id: &str, message_id: &str) -> bool {
        matches!(
            self.runtime
                .timeline_message(account_hex, chat_id, message_id),
            Ok(Some(_))
        )
    }

    /// The relays new accounts publish to. Invite links name them as hints.
    pub fn relays(&self) -> &[String] {
        &self.relays
    }

    /// The inbox relays new accounts name (#175).
    pub fn inbox_relays(&self) -> &[String] {
        &self.inbox_relays
    }

    /// The sets of relays accounts made before #175 have ([`MessagingOptions::previous_relays`]).
    pub fn previous_relays(&self) -> &[Vec<String>] {
        &self.previous_relays
    }

    /// Creates an account with a new key and `name` as its profile name.
    ///
    /// Returns once the account exists on this device. Publishing its relay lists, profile and
    /// KeyPackage continues in the background; [`Self::wait_until_published`] waits for it.
    pub async fn create_account(&self, name: &str) -> Result<NewAccount, MessagingError> {
        let relays = endpoints(&self.relays);
        let request = AccountSetupRequest {
            default_relays: relays.clone(),
            bootstrap_relays: relays,
            inbox_relays: endpoints(&self.inbox_relays),
            publish_missing_relay_lists: true,
            publish_initial_key_package: true,
            ..Default::default()
        };
        let profile = UserProfileMetadata {
            name: Some(name.to_owned()),
            display_name: Some(name.to_owned()),
            ..Default::default()
        };
        let created = self
            .runtime
            .create_identity_local_ready_with_initial_profile(request, profile)
            .await?;
        Ok(NewAccount {
            public_key_hex: created.account.account_id_hex,
        })
    }

    /// The account's relay lists as this device last published or found them: its account
    /// relays (kind 10002) and its inbox relays (kind 10050).
    pub fn relay_lists(&self, account_hex: &str) -> Result<RelayLists, MessagingError> {
        Ok(RelayLists {
            account: self.app.account_nip65_relays(account_hex)?,
            inbox: self.app.account_inbox_relays(account_hex)?,
        })
    }

    /// Publishes the lists new accounts get, [`Self::relays`] and [`Self::inbox_relays`], for an
    /// account that still has any set in `previous` as either list, its account relays or its
    /// inbox relays (#175). Returns whether it published. An account with other lists keeps them,
    /// so this happens once. With `previous` empty it publishes nothing.
    ///
    /// MDK's worker for the account doesn't hear of the new lists from this: after `true`, call
    /// [`Self::use_renewed_relay_lists`], so that the account listens on its new inbox relays
    /// straight away and not only after a restart.
    pub async fn renew_relay_lists(
        &self,
        account_hex: &str,
        previous: &[Vec<String>],
    ) -> Result<bool, MessagingError> {
        let lists = self.relay_lists(account_hex)?;
        let outdated = previous.iter().any(|set| {
            let set: Vec<&str> = set.iter().map(String::as_str).collect();
            same_relays(&lists.account, &set) || same_relays(&lists.inbox, &set)
        });
        if !outdated {
            return Ok(false);
        }
        let relays = endpoints(&self.relays);
        let bootstrap = AccountRelayListBootstrap::new(relays.clone(), relays)
            .with_inbox_relays(endpoints(&self.inbox_relays));
        self.app
            .publish_account_relay_lists(account_hex, bootstrap)
            .await?;
        log::info!("the account's relay lists are the new defaults (#175)");
        Ok(true)
    }

    /// Makes the running account use the lists [`Self::renew_relay_lists`] published: it listens
    /// on its new inbox relays, and its KeyPackage goes to its new account relays. Can be called
    /// again after an error.
    ///
    /// MDK has no call that only does the first. Before it publishes a KeyPackage it reads the
    /// account's lists again and subscribes on the inbox relays, so a publish that fails leaves
    /// the account listening. Usually it sends the KeyPackage the account already has.
    pub async fn use_renewed_relay_lists(&self, account_hex: &str) -> Result<(), MessagingError> {
        self.runtime.publish_key_package(account_hex).await?;
        Ok(())
    }

    /// The accounts on this device that can sign, with their profile names when known.
    pub fn accounts(&self) -> Result<Vec<ExistingAccount>, MessagingError> {
        let accounts = self.runtime.accounts().managed_accounts()?;
        Ok(accounts
            .into_iter()
            .filter(|account| !account.signed_out && !account.unlinked)
            .map(|account| ExistingAccount {
                name: self
                    .runtime
                    .display_name_for_account_id(&account.account_id_hex),
                public_key_hex: account.account_id_hex,
            })
            .collect())
    }

    /// Signs the account out and removes it from this device: its databases and its key, from the
    /// keychain or its file (#115). Telling relays and groups is best effort and does not block the
    /// local wipe.
    pub async fn delete_account(&self, public_key_hex: &str) -> Result<(), MessagingError> {
        self.runtime.sign_out_and_wipe(public_key_hex).await?;
        Ok(())
    }

    /// Waits until the relays have acknowledged the account's relay lists, profile and
    /// KeyPackage, so that others can invite it.
    pub async fn wait_until_published(
        &self,
        account: &NewAccount,
        timeout: Duration,
    ) -> Result<(), MessagingError> {
        let deadline = Instant::now() + timeout;
        loop {
            match self
                .runtime
                .account_setup_readiness(&account.public_key_hex)?
            {
                AccountSetupReadiness::NetworkReady => return Ok(()),
                AccountSetupReadiness::RecoveryRequired => {
                    return Err(MessagingError::RecoveryRequired);
                }
                _ if Instant::now() >= deadline => {
                    return Err(MessagingError::PublicationTimeout(timeout));
                }
                _ => tokio::time::sleep(READINESS_POLL).await,
            }
        }
    }

    /// Starts a direct chat between the account and `peer_hex`, or finds the one they already
    /// have. Returns the chat's id.
    ///
    /// MDK looks up the other person's relay lists and KeyPackage, on our relays and on the
    /// relays their list names, and then sends them an encrypted invitation in the background.
    /// `relay_hints`, from their invite link, are searched first.
    pub async fn start_direct_chat(
        &self,
        account_hex: &str,
        peer_hex: &str,
        relay_hints: &[String],
    ) -> Result<String, MessagingError> {
        if !relay_hints.is_empty() {
            // MDK keeps the relay lists it finds here, and the lookup below uses them too. If the
            // hints lead nowhere, that lookup still searches our relays.
            if let Err(error) = self
                .app
                .directory()
                .fetch_account_relay_list_status_for_account_id(peer_hex, endpoints(relay_hints))
                .await
            {
                log::info!("the invite link's relay hints gave no relay lists: {error}");
            }
        }
        let group_id = self
            .runtime
            .start_direct_conversation(account_hex, peer_hex)
            .await?;
        Ok(group_id.to_string())
    }

    /// Accepts the invitation to the direct chat `chat_id`. Nothing goes back to the person who
    /// sent it: they are in the chat already.
    pub async fn accept_direct_chat(
        &self,
        account_hex: &str,
        chat_id: &str,
    ) -> Result<(), MessagingError> {
        let group_id = group_id(chat_id)?;
        let deadline = Instant::now() + ACCEPT_RETRY_FOR;
        loop {
            match self
                .runtime
                .accept_group_invite(account_hex, &group_id)
                .await
            {
                Ok(_) => return Ok(()),
                // The account is still catching up after a start, or has not stored the
                // invitation yet.
                Err(AppError::AccountWorkerBusy | AppError::UnknownGroup(_))
                    if Instant::now() < deadline =>
                {
                    tokio::time::sleep(ACCEPT_RETRY_POLL).await;
                }
                Err(error) => return Err(error.into()),
            }
        }
    }

    /// The media servers signed into the chat's state (#120), where photos and files in it go.
    /// Empty when the chat has no encrypted-media component, so it can never carry them.
    pub async fn media_servers_in_chat(
        &self,
        account_hex: &str,
        chat_id: &str,
    ) -> Result<Vec<String>, MessagingError> {
        let snapshot = self
            .runtime
            .group_conversation_snapshot(account_hex, &group_id(chat_id)?)
            .await?;
        let media = snapshot.group.encrypted_media;
        if !media.required {
            return Ok(Vec::new());
        }
        Ok(media
            .default_blob_endpoints
            .into_iter()
            .map(|endpoint| endpoint.base_url)
            .collect())
    }

    /// Follows the account's direct chats, invitations included.
    pub async fn follow_direct_chats(
        &self,
        account_hex: &str,
    ) -> Result<DirectChats, MessagingError> {
        let subscription = self.runtime.subscribe_chats(account_hex, false).await?;
        Ok(DirectChats {
            account_hex: account_hex.to_owned(),
            subscription,
        })
    }

    /// The name another account goes by, if this device has seen its profile.
    pub fn known_name(&self, account_hex: &str) -> Option<String> {
        self.runtime
            .display_name_for_account_id(account_hex)
            .map(|name| name.trim().to_owned())
            .filter(|name| !name.is_empty())
    }

    /// The name another account goes by. Fetches its profile from `relay_hints` and our relays
    /// when this device hasn't seen it; MDK keeps what it finds. Without a profile, the name is
    /// the pseudonym MDK derives from the key, which White Noise shows too.
    pub async fn contact_name(&self, account_hex: &str, relay_hints: &[String]) -> String {
        if let Some(name) = self.known_name(account_hex) {
            return name;
        }
        match self
            .fetch_profile(account_hex, relay_hints)
            .await
            .and_then(|profile| profile.name)
        {
            Some(name) => name,
            None => marmot_app::default_profile_pseudonym(account_hex),
        }
    }

    /// Another account's profile as the relays have it now, from `relay_hints` and our relays.
    /// MDK keeps what it finds. `None` when there is no profile, or the relays didn't answer in
    /// time.
    pub async fn fetch_profile(
        &self,
        account_hex: &str,
        relay_hints: &[String],
    ) -> Option<ContactProfile> {
        let relays: Vec<String> = relay_hints
            .iter()
            .chain(&self.relays)
            .cloned()
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        let fetched = tokio::time::timeout(
            PROFILE_TIMEOUT,
            self.runtime
                .fetch_current_user_profile_for_account_id(account_hex, endpoints(&relays)),
        )
        .await;
        match fetched {
            Ok(Ok(Some(profile))) => {
                return Some(ContactProfile {
                    name: profile_name(&profile),
                    picture: profile_picture(&profile),
                });
            }
            Ok(Ok(None)) => log::info!("the contact has no profile on the relays"),
            Ok(Err(error)) => log::info!("could not fetch the contact's profile: {error}"),
            Err(_) => log::info!("fetching the contact's profile timed out"),
        }
        None
    }

    /// What the account's own profile says about it, as this device last saw it (#93).
    pub fn own_about(&self, account_hex: &str) -> String {
        self.cached_profile(account_hex)
            .and_then(|profile| profile.about)
            .unwrap_or_default()
    }

    /// The address of an account's photo, as this device last saw its profile (#94).
    pub fn known_picture(&self, account_hex: &str) -> Option<String> {
        self.cached_profile(account_hex)
            .and_then(|profile| profile_picture(&profile))
    }

    /// Publishes the account's profile with a new name and about (#93).
    pub async fn update_profile(
        &self,
        account_hex: &str,
        name: &str,
        about: &str,
    ) -> Result<(), MessagingError> {
        self.publish_profile(account_hex, |profile| {
            profile.name = Some(name.to_owned());
            profile.display_name = Some(name.to_owned());
            profile.about = (!about.is_empty()).then(|| about.to_owned());
        })
        .await
    }

    /// Publishes the account's profile with `picture` as its photo's address, or without a photo
    /// (#94).
    pub async fn set_picture(
        &self,
        account_hex: &str,
        picture: Option<&str>,
    ) -> Result<(), MessagingError> {
        self.publish_profile(account_hex, |profile| {
            profile.picture = picture.map(str::to_owned);
        })
        .await
    }

    /// Publishes the account's profile with `change` made to it. Everything else in the profile
    /// stays as it was, including what other apps put there: MDK replaces name, about, picture,
    /// NIP-05 and lightning address with whatever it is given, so they come from the profile as
    /// this device has it.
    ///
    /// It goes to the account's relays, and a copy goes to the profile copy relays (#113). The
    /// change counts once an account relay has it. MDK sends the copies afterwards, in the
    /// background.
    async fn publish_profile(
        &self,
        account_hex: &str,
        change: impl FnOnce(&mut UserProfileMetadata),
    ) -> Result<(), MessagingError> {
        let mut profile = self.cached_profile(account_hex).unwrap_or_default();
        change(&mut profile);
        self.runtime
            .publish_user_profile_using_account_relays_and_indexers(
                account_hex,
                profile,
                endpoints(&self.profile_copies),
            )
            .await?;
        Ok(())
    }

    /// Uploads a profile photo to the media server and returns its address (#94). The photo is a
    /// JPEG the core made, without metadata: MDK uploads what it is given.
    pub async fn upload_photo(
        &self,
        account_hex: &str,
        jpeg: Vec<u8>,
    ) -> Result<String, MessagingError> {
        Ok(self
            .runtime
            .upload_profile_image(account_hex, jpeg, "image/jpeg", Some(&self.media_server))
            .await?)
    }

    /// Downloads the photo at `url`, up to [`MAX_PHOTO_BYTES`] (#94). MDK's download takes public
    /// HTTPS addresses only. With loopback allowed, a media server on this machine is fetched
    /// directly, for tests and local development.
    pub async fn download_photo(&self, url: &str) -> Result<Vec<u8>, MessagingError> {
        if self.allow_loopback && is_loopback_http(url) {
            return fetch_loopback(url).await;
        }
        Ok(marmot_app::download_profile_image(url.to_owned(), MAX_PHOTO_BYTES as u64).await?)
    }

    /// An account's profile as this device last saw it.
    fn cached_profile(&self, account_hex: &str) -> Option<UserProfileMetadata> {
        match self
            .app
            .directory()
            .directory_entry_for_account_id(account_hex)
        {
            Ok(entry) => entry.and_then(|entry| entry.profile),
            Err(error) => {
                log::warn!("could not read a profile from this device: {error}");
                None
            }
        }
    }

    /// Sends `text` in the chat `chat_id` and returns the message's id.
    ///
    /// MDK stores the message before this returns, and publishes it in the background. While no
    /// relay can be reached it keeps the message and tries again; [`Self::follow_messages`] tells
    /// when a relay has acknowledged it.
    pub async fn send_text(
        &self,
        account_hex: &str,
        chat_id: &str,
        text: &str,
    ) -> Result<String, MessagingError> {
        let group_id = group_id(chat_id)?;
        let mut collided = false;
        loop {
            match self
                .runtime
                .submit_text(account_hex, &group_id, text.to_owned(), client_token())
                .await
            {
                Ok(accepted) => return Ok(accepted.message_id_hex),
                // A message's id covers its text and the second it was sent, so the same text
                // twice within a second would be one message. Send it in the next second.
                Err(AppError::InvalidAppMessagePayload(reason))
                    if !collided && reason.starts_with("message identity collision") =>
                {
                    collided = true;
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                Err(error) => return Err(error.into()),
            }
        }
    }

    /// The latest messages of the chat `chat_id`, up to 200, oldest first.
    pub fn chat_messages(
        &self,
        account_hex: &str,
        chat_id: &str,
    ) -> Result<Vec<TextMessage>, MessagingError> {
        let page = self.runtime.timeline_messages_with_query(
            account_hex,
            TimelineMessageQuery {
                group_id_hex: Some(chat_id.to_owned()),
                pagination: TimelinePagination {
                    limit: Some(HISTORY_LIMIT),
                    ..TimelinePagination::default()
                },
                ..TimelineMessageQuery::default()
            },
        )?;
        Ok(page
            .messages
            .iter()
            .filter_map(|record| text_message(account_hex, record))
            .collect())
    }

    /// The invitations' tokens the other person sent in the chat `chat_id` (#95).
    pub fn invite_tokens(
        &self,
        account_hex: &str,
        chat_id: &str,
    ) -> Result<Vec<InviteToken>, MessagingError> {
        let page = self.runtime.timeline_messages_with_query(
            account_hex,
            TimelineMessageQuery {
                group_id_hex: Some(chat_id.to_owned()),
                pagination: TimelinePagination {
                    limit: Some(HISTORY_LIMIT),
                    ..TimelinePagination::default()
                },
                ..TimelineMessageQuery::default()
            },
        )?;
        Ok(page.messages.iter().filter_map(invite_token).collect())
    }

    /// The radio address records the other person sent in the chat `chat_id` (#34), oldest
    /// first.
    pub fn radio_addresses(
        &self,
        account_hex: &str,
        chat_id: &str,
    ) -> Result<Vec<RadioAddressItem>, MessagingError> {
        let page = self.runtime.timeline_messages_with_query(
            account_hex,
            TimelineMessageQuery {
                group_id_hex: Some(chat_id.to_owned()),
                pagination: TimelinePagination {
                    limit: Some(HISTORY_LIMIT),
                    ..TimelinePagination::default()
                },
                ..TimelineMessageQuery::default()
            },
        )?;
        Ok(page.messages.iter().filter_map(radio_address).collect())
    }

    /// Sends an invitation's token in the chat `chat_id`, so that the inviter's app opens the
    /// chat without a request (#95).
    ///
    /// Like [`Self::send_text`], MDK stores it before this returns and publishes it in the
    /// background (#121).
    pub async fn send_invite_token(
        &self,
        account_hex: &str,
        chat_id: &str,
        token: &str,
    ) -> Result<(), MessagingError> {
        self.runtime
            .submit_custom_event(
                account_hex,
                &group_id(chat_id)?,
                INVITE_TOKEN_KIND,
                Vec::new(),
                token.to_owned(),
                client_token(),
            )
            .await?;
        Ok(())
    }

    /// The message `message_id` in the chat `chat_id`, if MDK has it as one the chat shows.
    pub fn chat_message(
        &self,
        account_hex: &str,
        chat_id: &str,
        message_id: &str,
    ) -> Option<TextMessage> {
        let record = self
            .runtime
            .timeline_message(account_hex, chat_id, message_id)
            .ok()??;
        text_message(account_hex, &record)
    }

    /// Marks everything in the chat `chat_id` as read, up to its newest message (#124). MDK's
    /// read cursor stays on this device: nothing is sent. The retention sweep deletes only
    /// expired messages that are read.
    pub fn mark_chat_read(&self, account_hex: &str, chat_id: &str) -> Result<(), MessagingError> {
        let page = self.runtime.timeline_messages_with_query(
            account_hex,
            TimelineMessageQuery {
                group_id_hex: Some(chat_id.to_owned()),
                pagination: TimelinePagination {
                    limit: Some(HISTORY_LIMIT),
                    ..TimelinePagination::default()
                },
                ..TimelineMessageQuery::default()
            },
        )?;
        // The newest one received: the user's own message, sent in the same second, may come
        // after it or before it, and MDK's read mark counts from the one it is given.
        let newest = page
            .messages
            .iter()
            .rev()
            .find(|record| record.direction == "received");
        if let Some(newest) = newest {
            self.runtime.mark_timeline_message_read(
                account_hex,
                chat_id,
                &newest.message_id_hex,
            )?;
        }
        Ok(())
    }

    /// Whether the chat `chat_id` has messages the user hasn't seen, by MDK's read mark (#124).
    pub fn has_unread(&self, account_hex: &str, chat_id: &str) -> Result<bool, MessagingError> {
        Ok(self
            .runtime
            .chat_list_row(account_hex, chat_id)?
            .is_some_and(|row| row.has_unread))
    }

    /// Has MDK delete the plaintext of expired disappearing messages in all the account's
    /// chats, as of `now_ms` (#124). MDK holds back a chat while an expired message in it is
    /// unread, or while one expired less than 5 seconds ago. Returns how many it deleted; each
    /// also comes as [`ChatItem::Expired`].
    pub async fn sweep_expired(
        &self,
        account_hex: &str,
        now_ms: u64,
    ) -> Result<u64, MessagingError> {
        let report = self
            .runtime
            .sweep_expired_retention(account_hex, now_ms)
            .await?;
        for group in &report.groups {
            if group.status == RetentionSweepStatus::Failed {
                log::warn!(
                    "deleting a chat's expired messages failed: {}",
                    group.failure_kind.as_deref().unwrap_or("unknown")
                );
            }
        }
        Ok(report
            .groups
            .iter()
            .map(|group| group.pruned_messages)
            .sum())
    }

    /// Follows the account's messages in all its chats, from now on.
    pub async fn follow_messages(&self, account_hex: &str) -> Result<ChatItems, MessagingError> {
        let subscription = self
            .runtime
            .subscribe_timeline_messages(account_hex, TimelineMessageQuery::default())
            .await?;
        Ok(ChatItems {
            account_hex: account_hex.to_owned(),
            subscription,
            ready: VecDeque::new(),
        })
    }

    /// The invitations the account sent that haven't reached the other person's inbox relays yet,
    /// oldest first (#126). Right after a chat starts, this waits for the invitation's first
    /// attempt.
    pub async fn undelivered_invitations(
        &self,
        account_hex: &str,
    ) -> Result<Vec<UndeliveredInvitation>, MessagingError> {
        Ok(self
            .runtime
            .pending_welcome_deliveries(account_hex)
            .await?
            .into_iter()
            .map(undelivered_invitation)
            .collect())
    }

    /// Sends an invitation that couldn't be delivered again, the same one: nothing in the chat
    /// changes (#126). Fails if no relay takes it this time either; MDK then keeps it listed.
    pub async fn redeliver_invitation(
        &self,
        account_hex: &str,
        message_id: &str,
    ) -> Result<(), MessagingError> {
        self.runtime
            .redeliver_welcome(account_hex, message_id)
            .await?;
        Ok(())
    }

    /// Follows MDK's notices about the account's invitations that couldn't be delivered (#126).
    pub fn follow_invitation_failures(&self, account_hex: &str) -> InvitationFailures {
        InvitationFailures {
            account_hex: account_hex.to_owned(),
            subscription: self.runtime.subscribe_events(),
        }
    }

    /// Follows the account's connections to its relays: the relays its relay lists name and the
    /// ones it was set up with. Relays that only a chat names aren't among them.
    pub async fn follow_relays(&self, account_hex: &str) -> Result<RelayLinks, MessagingError> {
        let subscription = self.runtime.subscribe_relay_liveness(account_hex).await?;
        Ok(RelayLinks { subscription })
    }

    /// Tells MDK that relays are back after an outage, so that messages waiting to go out are
    /// sent now rather than at their next retry.
    pub async fn connectivity_restored(&self) {
        if let Err(error) = self.runtime.notify_connectivity_restored().await {
            log::info!("could not hurry the messages waiting to go out: {error}");
        }
    }

    /// Who is in the chat `chat_id` in its current MLS epoch (#128).
    ///
    /// This reads only while the chat is settled: while the account has a change to the chat that
    /// the relays haven't confirmed yet, the change isn't the chat's yet. It fails if the chat
    /// doesn't settle within half a second.
    pub async fn chat_membership(
        &self,
        account_hex: &str,
        chat_id: &str,
    ) -> Result<ChatMembership, MessagingError> {
        let group_id = group_id(chat_id)?;
        let settled =
            |state: &AppGroupMlsState| state.lifecycle_state == AppGroupLifecycleState::Stable;
        for attempt in 0..MEMBERSHIP_ATTEMPTS {
            if attempt > 0 {
                tokio::time::sleep(MEMBERSHIP_RETRY).await;
            }
            let before = self.runtime.group_mls_state(account_hex, &group_id).await?;
            if !settled(&before) {
                continue;
            }
            let members = self.runtime.group_members(account_hex, &group_id).await?;
            let after = self.runtime.group_mls_state(account_hex, &group_id).await?;
            if settled(&after) && before.epoch == after.epoch {
                let mut members: Vec<(String, u32)> = members
                    .into_iter()
                    .map(|member| (member.member_id_hex, member.device_count))
                    .collect();
                members.sort();
                return Ok(ChatMembership {
                    epoch: after.epoch,
                    members,
                });
            }
        }
        Err(MessagingError::EpochUnsettled)
    }

    /// Gives the chat `chat_id` a name, which makes it a group for MDK and for every member's
    /// app (#125). The interface doesn't offer this; tests use it to do what another app can.
    pub async fn rename_chat(
        &self,
        account_hex: &str,
        chat_id: &str,
        name: &str,
    ) -> Result<(), MessagingError> {
        self.runtime
            .update_group_profile(
                account_hex,
                &group_id(chat_id)?,
                Some(name.to_owned()),
                None,
            )
            .await?;
        Ok(())
    }

    /// The account key as a copy to keep (#86): a NIP-49 `ncryptsec1…` protected by `password`,
    /// or the plain `nsec1…` without one.
    ///
    /// MDK writes every export to its audit log. A plain one also marks the key as handled
    /// insecurely, for good: protected copies made later carry that mark. A protected copy takes
    /// NIP-49's scrypt at log_n 18, about a second and 256 MiB, so call this off the async
    /// threads.
    pub fn export_key(
        &self,
        account_hex: &str,
        password: Option<&str>,
    ) -> Result<Zeroizing<String>, MessagingError> {
        Ok(match password {
            Some(password) => Zeroizing::new(self.runtime.export_encrypted_secret_key(
                account_hex,
                password,
                EXPORT_CALLER,
            )?),
            None => self.runtime.reveal_nsec(account_hex, EXPORT_CALLER)?,
        })
    }

    /// The app component `component` in the state of the chat `chat_id`, as this device's copy
    /// has it now (#128). `None` when absent. A change of this account's that waits for the
    /// relays isn't in it yet.
    pub async fn app_component(
        &self,
        account_hex: &str,
        chat_id: &str,
        component: u16,
    ) -> Result<Option<Vec<u8>>, MessagingError> {
        Ok(self
            .runtime
            .group_app_component(account_hex, &group_id(chat_id)?, component)
            .await?)
    }

    /// Replaces the app component `component` in the state of the chat `chat_id` with `data`, by
    /// an MLS commit: nothing shows in the chat (#128). Only an admin of the chat can. Without a
    /// relay, MDK keeps the change and publishes it later by itself.
    pub async fn set_app_component(
        &self,
        account_hex: &str,
        chat_id: &str,
        component: u16,
        data: Vec<u8>,
    ) -> Result<(), MessagingError> {
        self.runtime
            .update_app_component(account_hex, &group_id(chat_id)?, component, data)
            .await?;
        Ok(())
    }

    /// Follows the chats' moves to new MLS epochs from now on: the sign that a chat's state, or
    /// its membership, may have changed (#128).
    pub fn follow_epochs(&self) -> EpochChanges {
        EpochChanges {
            events: self.runtime.subscribe(),
        }
    }

    /// Updates the account's own key in the chat `chat_id`, which starts a new MLS epoch once
    /// the relays confirm it. MDK does this by itself every 24 to 36 days.
    pub async fn update_own_key(
        &self,
        account_hex: &str,
        chat_id: &str,
    ) -> Result<(), MessagingError> {
        self.runtime
            .schedule_manual_self_update(account_hex, &group_id(chat_id)?)
            .await?;
        // Scheduling only marks it as due; MDK's next maintenance pass would run it.
        self.runtime.run_due_maintenance(account_hex).await?;
        Ok(())
    }

    /// When this device first saw the direct chat `chat_id`, in milliseconds since the Unix
    /// epoch.
    pub fn chat_started_at(&self, account_hex: &str, chat_id: &str) -> Option<u64> {
        let row = self.runtime.chat_list_row(account_hex, chat_id).ok()??;
        // MDK stores this in seconds.
        Some(row.conversation_created_at.saturating_mul(1000)).filter(|time| *time > 0)
    }

    /// Stops the runtime and closes every database. Call it before the process may be
    /// suspended; afterwards this value cannot be used.
    pub async fn close(&self) -> Result<(), MessagingError> {
        self.runtime.shutdown_and_close().await?;
        Ok(())
    }
}

/// The relays MDK looks people up on: ours, then `lookup`, each once. MDK uses these instead of
/// ours, not besides them, so ours come first. With no `lookup` relays, none: MDK then looks on
/// ours, as before #120.
fn directory_relays(relays: &[String], lookup: &[String]) -> Vec<String> {
    if lookup.is_empty() {
        return Vec::new();
    }
    let mut all: Vec<String> = Vec::new();
    for relay in relays.iter().chain(lookup) {
        let relay = canonical_relay(relay);
        if !all.contains(&relay) {
            all.push(relay);
        }
    }
    all
}

fn endpoints(relays: &[String]) -> Vec<TransportEndpoint> {
    relays.iter().cloned().map(TransportEndpoint).collect()
}

/// The MLS group id a chat id names.
fn group_id(chat_id: &str) -> Result<GroupId, MessagingError> {
    hex::decode(chat_id)
        .map(GroupId::new)
        .map_err(|_| MessagingError::InvalidChatId(chat_id.to_owned()))
}

/// A token unique to one send, which MDK uses to recognise a retried submission.
fn client_token() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{now:x}-{:x}", SENDS.fetch_add(1, Ordering::Relaxed))
}

/// The name a profile shows: its display name, else its name.
fn profile_picture(profile: &UserProfileMetadata) -> Option<String> {
    profile
        .picture
        .as_deref()
        .map(str::trim)
        .filter(|picture| !picture.is_empty())
        .map(str::to_owned)
}

/// Whether `url` is plain HTTP on this machine.
fn is_loopback_http(url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url) else {
        return false;
    };
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "http"
        && (host == "localhost"
            || host
                .trim_matches(|c| c == '[' || c == ']')
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback()))
}

async fn fetch_loopback(url: &str) -> Result<Vec<u8>, MessagingError> {
    let failed = |error: reqwest::Error| MessagingError::PhotoDownload(error.to_string());
    let response = reqwest::Client::new()
        .get(url)
        .timeout(PROFILE_TIMEOUT)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(failed)?;
    let bytes = response.bytes().await.map_err(failed)?;
    if bytes.len() > MAX_PHOTO_BYTES {
        return Err(MessagingError::PhotoDownload(
            "the photo is too large".into(),
        ));
    }
    Ok(bytes.to_vec())
}

fn profile_name(profile: &UserProfileMetadata) -> Option<String> {
    [&profile.display_name, &profile.name]
        .into_iter()
        .flatten()
        .map(|name| name.trim())
        .find(|name| !name.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::{
        ChatForm, DEFAULT_INBOX_RELAYS, DEFAULT_RELAYS, GROUP_SYSTEM_KIND, INVITE_TOKEN_KIND,
        LOCAL_PUBLISH_FAILED, POLL_KIND, PREVIOUS_DEFAULT_RELAYS, PROJECT_RELAYS, Placeholder,
        Quote, RADIO_ADDRESS_KIND, Removal, RemovedMessage, TextMessage, TimelineMessageChange,
        TimelineMessageRecord, TimelineRemoveReason, WHITE_NOISE_RELAYS, canonical_relay,
        chat_media_servers, direct_chat, directory_relays, inbox_relays, lookup_relays,
        previous_relays, profile_copy_relays, removed_message, text_message,
    };
    use marmot_app::{AppGroupRecord, SelfMembership};

    /// A chat's record as MDK v0.18.0 gave it in `issue_125_chat_stops_being_direct`, once the
    /// contact had left: one account, no name.
    const LEFT_RECORD: &str = r#"{"group_id_hex":"7f1f288b40fd8c00c2379118eda153a8","protocol_profile":"legacy","endpoint":"ws://127.0.0.1:50947","nostr_routing":{"component_id":32772,"component":"marmot.transport.nostr.routing.v1","nostr_group_id_hex":"000387dd80dddf903670887bbe0a79c819cd39546f38dfc4ee265ab106dd0fad","relays":["ws://127.0.0.1:50947"],"data_hex":"000387dd80dddf903670887bbe0a79c819cd39546f38dfc4ee265ab106dd0fad151477733a2f2f3132372e302e302e313a3530393437"},"nostr_routing_last_epoch":3,"prior_nostr_routes":[],"profile":{"component_id":32769,"component":"marmot.group.profile.v1","present":true,"name":"","description":"","data_hex":"0000"},"image":{"component_id":32770,"component":"marmot.group.blossom.image.v1","present":false,"image_hash_hex":"","image_key_hex":"","image_nonce_hex":"","image_upload_key_hex":"","media_type":null,"data_hex":"0000000000"},"avatar_url":{"component_id":32775,"component":"marmot.group.avatar-url.v1","present":false,"url":"","dim":null,"thumbhash":null,"data_hex":"000000"},"admin_policy":{"component_id":32771,"component":"marmot.group.admin-policy.v1","admins":["ac762ca44a352c9b60bfd54060121ed977e31b92971a1fe765a559335630fc8a"],"data_hex":"20ac762ca44a352c9b60bfd54060121ed977e31b92971a1fe765a559335630fc8a"},"message_retention":{"component_id":32773,"component":"marmot.group.message-retention.v1","disappearing_message_secs":0,"data_hex":"0000000000000000"},"agent_text_stream":{"component_id":32774,"component":"marmot.group.agent-text-stream.quic.v1","required":true,"required_member_roles":["receive"],"allowed_member_roles":["receive","send"],"max_plaintext_frame_len":4096,"replay_ttl_secs":0,"padding_bucket_bytes":0,"data_hex":"010300001000000000000000"},"encrypted_media":{"component_id":32776,"component":"marmot.group.encrypted-media.v1","required":false,"media_format":"","allowed_locator_kinds":[],"default_blob_endpoints":[],"data_hex":""},"unknown_components":[],"archived":false,"pending_confirmation":false,"member_count":1,"self_membership":"Member","disbanding":false,"disbanded":false,"unrecoverable":false}"#;

    /// #125: what a chat is, from MDK's record of it.
    #[test]
    fn issue_125_a_chat_is_direct_alone_or_a_group() {
        let me = "a".repeat(64);
        let bea = "b".repeat(64);
        let carl = "c".repeat(64);
        let left: AppGroupRecord = serde_json::from_str(LEFT_RECORD).unwrap();

        // No name and two accounts: direct, with the other one.
        let mut direct = left.clone();
        direct.member_count = Some(2);
        direct.direct_member_ids_hex = Some(vec![me.clone(), bea.clone()]);
        direct.presentation_member_ids_hex = direct.direct_member_ids_hex.clone();
        let chat = direct_chat(&me, &direct);
        assert_eq!(
            (chat.form, chat.peer_hex.as_str()),
            (ChatForm::Direct, &*bea)
        );
        assert!(chat.active);
        assert_eq!(chat.relays, ["ws://127.0.0.1:50947"]);

        // The contact left: only the account is in it.
        let chat = direct_chat(&me, &left);
        assert_eq!((chat.form, chat.peer_hex.as_str()), (ChatForm::Alone, ""));
        assert!(chat.active);

        // A name, with the same two accounts: MDK no longer counts it as direct.
        let mut named = direct.clone();
        named.profile.name = "Allotment".to_owned();
        named.direct_member_ids_hex = None;
        let chat = direct_chat(&me, &named);
        assert_eq!(
            (chat.form, chat.peer_hex.as_str()),
            (ChatForm::Group, &*bea)
        );

        // A third account.
        let mut three = left.clone();
        three.member_count = Some(3);
        let chat = direct_chat(&me, &three);
        assert_eq!((chat.form, chat.peer_hex.as_str()), (ChatForm::Group, ""));

        // Two accounts, and the account isn't one of them: not a chat with it.
        let mut others = direct.clone();
        others.direct_member_ids_hex = Some(vec![bea.clone(), carl]);
        assert_eq!(direct_chat(&me, &others).form, ChatForm::Group);

        // The account was removed, or left: no longer active.
        let mut removed = direct;
        removed.self_membership = SelfMembership::Removed;
        let chat = direct_chat(&me, &removed);
        assert_eq!(chat.form, ChatForm::Direct);
        assert!(!chat.active);
    }

    /// #90: new accounts use the project's relay, and the interface shows it as run by
    /// peoples.chat. The other defaults stay, each with an operator of its own.
    #[test]
    fn issue_90_the_projects_relay_is_a_default_and_run_by_peoples_chat() {
        assert_eq!(PROJECT_RELAYS, ["wss://relay.peoples.chat"]);
        assert_eq!(DEFAULT_RELAYS[0], "wss://relay.peoples.chat");
        // Every project relay is a default, spelled as the core compares relays.
        for relay in PROJECT_RELAYS {
            assert_eq!(canonical_relay(relay), *relay);
            assert!(DEFAULT_RELAYS.contains(relay), "{relay}");
        }
        // Only one default is the project's: the others belong to independent operators.
        let own = DEFAULT_RELAYS
            .iter()
            .filter(|relay| PROJECT_RELAYS.contains(relay))
            .count();
        assert_eq!(own, 1);
    }

    /// #175: White Noise for Android's lists for a new account, with the project's relay added,
    /// and no relay.damus.io.
    #[test]
    fn issue_175_new_accounts_get_white_noise_relays_and_ours() {
        let owned = |relays: &[&str]| relays.iter().map(|r| (*r).to_owned()).collect::<Vec<_>>();
        assert_eq!(
            DEFAULT_RELAYS,
            [
                "wss://relay.peoples.chat",
                "wss://relay.us.whitenoise.chat",
                "wss://relay.eu.whitenoise.chat",
                "wss://nos.lol",
                "wss://relay.primal.net",
                "wss://whitenoise.nostrdev.com",
            ]
        );
        assert_eq!(
            DEFAULT_INBOX_RELAYS,
            [
                "wss://relay.peoples.chat",
                "wss://relay.us.whitenoise.chat",
                "wss://relay.eu.whitenoise.chat",
            ]
        );
        assert!(!DEFAULT_RELAYS.contains(&"wss://relay.damus.io"));
        for relay in DEFAULT_RELAYS.iter().chain(DEFAULT_INBOX_RELAYS) {
            assert_eq!(canonical_relay(relay), *relay);
        }
        // Every inbox relay is also an account relay.
        assert!(
            DEFAULT_INBOX_RELAYS
                .iter()
                .all(|relay| DEFAULT_RELAYS.contains(relay))
        );
        // The defaults' inbox relays, in any order and however spelled.
        let mut shuffled = owned(DEFAULT_RELAYS);
        shuffled.reverse();
        shuffled[0] = shuffled[0].to_uppercase() + "/";
        assert_eq!(inbox_relays(&shuffled), owned(DEFAULT_INBOX_RELAYS));
        // A build with relays of its own uses them for both lists, and the old defaults are no
        // longer the defaults.
        for relays in [
            &["ws://127.0.0.1:7777"][..],
            PREVIOUS_DEFAULT_RELAYS[0],
            PREVIOUS_DEFAULT_RELAYS[1],
            &DEFAULT_RELAYS[..5],
        ] {
            assert_eq!(inbox_relays(&owned(relays)), owned(relays), "{relays:?}");
        }
        // Accounts are renewed from both sets of old defaults, and only on the public defaults.
        assert_eq!(
            previous_relays(&owned(DEFAULT_RELAYS)),
            [
                owned(&[
                    "wss://relay.peoples.chat",
                    "wss://relay.damus.io",
                    "wss://nos.lol",
                    "wss://relay.primal.net",
                ]),
                owned(&[
                    "wss://relay.damus.io",
                    "wss://nos.lol",
                    "wss://relay.primal.net",
                ]),
            ]
        );
        assert!(previous_relays(&owned(&["ws://127.0.0.1:7777"])).is_empty());
    }

    /// A chat message as MDK records it, with `change` made to its JSON.
    fn chat_record(change: impl FnOnce(&mut serde_json::Value)) -> TimelineMessageRecord {
        let mut json = serde_json::json!({
            "message_id_hex": "aa".repeat(32),
            "source_message_id_hex": "bb".repeat(32),
            "source_epoch": 3,
            "retention_seconds": null,
            "retention_expires_at": null,
            "direction": "received",
            "group_id_hex": "cc".repeat(16),
            "sender": "dd".repeat(32),
            "plaintext": "Meet at the old mill",
            "kind": 9,
            "tags": [],
            "timeline_at": 1_795_300_000,
            "received_at": 1_795_300_001,
            "reply_to_message_id_hex": null,
            "reply_preview": null,
            "media": null,
            "agent_text_stream": null,
            "reactions": { "by_emoji": {}, "user_reactions": [] },
            "deleted": false,
            "deleted_by_message_id_hex": null,
            "invalidation_status": null,
        });
        change(&mut json);
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn issue_122_edits_deletions_and_withdrawals_are_read_from_mdk() {
        let plain = text_message(ME, &chat_record(|_| {})).unwrap();
        assert!(!plain.edited && !plain.deleted && !plain.withdrawn);
        assert_eq!(plain.text, "Meet at the old mill");

        // An edit: MDK puts the new text in the record and sums the edits up.
        let edited = text_message(
            ME,
            &chat_record(|json| {
                json["plaintext"] = "Meet at the new mill".into();
                json["edit"] = serde_json::json!({
                    "edit_count": 1,
                    "latest_edit_message_id_hex": "ee".repeat(32),
                    "edited_at": 1_795_300_060,
                });
            }),
        )
        .unwrap();
        assert!(edited.edited && !edited.deleted);
        assert_eq!(edited.text, "Meet at the new mill");

        // A deletion: MDK empties the text. The message stays, as deleted.
        let deleted = text_message(
            ME,
            &chat_record(|json| {
                json["plaintext"] = "".into();
                json["deleted"] = true.into();
                json["deleted_by_message_id_hex"] = "ff".repeat(32).into();
            }),
        )
        .unwrap();
        assert!(deleted.deleted && !deleted.edited);
        assert_eq!(deleted.text, "");

        // Withdrawn when the chat's state was settled: the engine's reason.
        for reason in [
            "LosingBranch",
            "BeyondAnchor",
            "SupersededByBranchSelection",
        ] {
            let withdrawn = text_message(
                ME,
                &chat_record(|json| {
                    json["direction"] = "sent".into();
                    json["invalidation_status"] = reason.into();
                }),
            )
            .unwrap();
            assert!(withdrawn.withdrawn, "{reason}");
            assert!(withdrawn.outgoing);
        }
        // A message no relay would take is not withdrawn: it waits to go again.
        let failed = text_message(
            ME,
            &chat_record(|json| {
                json["direction"] = "sent".into();
                json["invalidation_status"] = "local_publish_failed".into();
            }),
        )
        .unwrap();
        assert!(!failed.withdrawn);
    }

    #[test]
    fn issue_122_removals_say_whether_the_message_was_withdrawn_or_is_gone() {
        let chat = "cc".repeat(16);
        let remove = |reason| TimelineMessageChange::Remove {
            message_id_hex: "aa".repeat(32),
            reason,
        };
        let removed = |removal| {
            Some(RemovedMessage {
                chat_id: chat.clone(),
                id: "aa".repeat(32),
                removal,
            })
        };
        assert_eq!(
            removed_message(&chat, &remove(TimelineRemoveReason::Invalidated)),
            removed(Removal::Withdrawn)
        );
        assert_eq!(
            removed_message(&chat, &remove(TimelineRemoveReason::Cleared)),
            removed(Removal::Gone)
        );
        // An expired message is #124's: `ChatItem::Expired` takes it.
        assert_eq!(
            removed_message(&chat, &remove(TimelineRemoveReason::Pruned)),
            None
        );
        assert_eq!(
            removed_message(&chat, &remove(TimelineRemoveReason::NoLongerMatchesQuery)),
            None
        );
    }

    #[test]
    fn profiles_are_copied_to_white_noise_only_from_the_default_relays() {
        let owned = |relays: &[&str]| relays.iter().map(|r| (*r).to_owned()).collect::<Vec<_>>();
        let white_noise = owned(WHITE_NOISE_RELAYS);
        assert_eq!(profile_copy_relays(&owned(DEFAULT_RELAYS)), white_noise);
        // In any order, and however they are spelled.
        assert_eq!(
            profile_copy_relays(&owned(&[
                "wss://relay.primal.net/",
                "WSS://nos.lol",
                "wss://Relay.Peoples.Chat",
                "wss://whitenoise.nostrdev.com",
                "wss://relay.eu.whitenoise.chat/",
                "wss://relay.us.whitenoise.chat",
            ])),
            white_noise
        );
        // A build with relays of its own copies nothing.
        for relays in [
            &["ws://127.0.0.1:7777"][..],
            &["ws://10.0.2.2:7777"],
            &["wss://relay.peoples.chat"],
            &["wss://nos.lol", "wss://relay.primal.net"],
            &[
                "wss://relay.peoples.chat",
                "wss://nos.lol",
                "wss://relay.primal.net",
                "ws://127.0.0.1:7777",
            ],
            &[],
        ] {
            assert!(profile_copy_relays(&owned(relays)).is_empty(), "{relays:?}");
        }
    }

    /// #120: on the defaults, new chats get White Noise's media servers and people are also looked
    /// up on White Noise's relays. A build with relays of its own stays off public servers.
    #[test]
    fn issue_120_only_the_default_relays_use_public_media_servers_and_lookup_relays() {
        let owned = |relays: &[&str]| relays.iter().map(|r| (*r).to_owned()).collect::<Vec<_>>();
        let defaults = owned(DEFAULT_RELAYS);
        assert_eq!(
            chat_media_servers(&defaults),
            ["https://blossom.divine.video", "https://blossom.ditto.pub"]
        );
        assert_eq!(lookup_relays(&defaults), owned(WHITE_NOISE_RELAYS));
        for relays in [
            &["ws://127.0.0.1:7777"][..],
            &["wss://relay.peoples.chat"],
            &["wss://nos.lol", "wss://relay.primal.net"],
            &[],
        ] {
            assert!(chat_media_servers(&owned(relays)).is_empty(), "{relays:?}");
            assert!(lookup_relays(&owned(relays)).is_empty(), "{relays:?}");
        }
    }

    /// MDK looks people up on the directory relays instead of ours, so ours are listed first.
    #[test]
    fn issue_120_people_are_looked_up_on_our_relays_and_the_lookup_relays() {
        let owned = |relays: &[&str]| relays.iter().map(|r| (*r).to_owned()).collect::<Vec<_>>();
        assert_eq!(
            directory_relays(
                &owned(&["wss://nos.lol/", "wss://relay.damus.io"]),
                &owned(&["wss://relay.eu.whitenoise.chat", "wss://nos.lol"]),
            ),
            [
                "wss://nos.lol",
                "wss://relay.damus.io",
                "wss://relay.eu.whitenoise.chat"
            ]
        );
        // Without lookup relays MDK looks on ours, as it always has.
        assert!(directory_relays(&owned(&["wss://nos.lol"]), &[]).is_empty());
    }

    const ME: &str = "aa";
    const THEM: &str = "bb";

    /// A timeline row as MDK gives it: a text message from the other person, changed by `with`.
    fn record(with: serde_json::Value) -> TimelineMessageRecord {
        let mut row = serde_json::json!({
            "message_id_hex": "m1",
            "source_message_id_hex": "s1",
            "source_epoch": 1,
            "direction": "received",
            "group_id_hex": "c1",
            "sender": THEM,
            "plaintext": "Hello",
            "kind": 9,
            "tags": [],
            "timeline_at": 1_800_000_000u64,
            "received_at": 1_800_000_001u64,
            "reactions": { "by_emoji": {}, "user_reactions": [] },
            "deleted": false,
        });
        for (key, value) in with.as_object().unwrap() {
            row[key] = value.clone();
        }
        serde_json::from_value(row).unwrap()
    }

    fn shown(with: serde_json::Value) -> Option<TextMessage> {
        text_message(ME, &record(with))
    }

    #[test]
    fn issue_123_plain_text_stays_text() {
        let message = shown(serde_json::json!({})).unwrap();
        assert_eq!(message.text, "Hello");
        assert_eq!(message.placeholder, None);
        assert_eq!(message.reply_to, None);
        assert!(message.reactions.is_empty());
        assert!(!message.outgoing);
        assert_eq!(message.sent_at, 1_800_000_000_000);
    }

    #[test]
    fn issue_123_what_the_core_cant_show_gets_a_placeholder() {
        let sticker = shown(serde_json::json!({
            "plaintext": "",
            "tags": [["sticker", "30031:bb:waves", "wave", "ab"]],
        }))
        .unwrap();
        assert_eq!(sticker.placeholder, Some(Placeholder::Sticker));
        assert_eq!(sticker.text, "");

        // An attachment MDK can't read still says that something came, with its caption.
        let file = shown(serde_json::json!({
            "plaintext": "Minutes",
            "media": { "imeta": [["imeta", "m application/pdf"]] },
        }))
        .unwrap();
        assert_eq!(file.placeholder, Some(Placeholder::File));
        assert_eq!(file.text, "Minutes");

        let poll = shown(serde_json::json!({
            "kind": POLL_KIND,
            "plaintext": "Lunch?",
            "poll": {
                "question": "Lunch after?",
                "options": [],
                "poll_type": "single_choice",
                "participants": 0,
                "local_selection": [],
                "creator": THEM,
                "ends_at": null,
                "open": true,
            },
        }))
        .unwrap();
        assert_eq!(poll.placeholder, Some(Placeholder::Poll));
        assert_eq!(poll.text, "Lunch after?");

        let left = shown(serde_json::json!({
            "kind": GROUP_SYSTEM_KIND,
            "plaintext": "{}",
            "group_system": { "system_type": "member_left", "text": "Bea left" },
        }))
        .unwrap();
        assert_eq!(left.placeholder, Some(Placeholder::ChatEvent));
        assert_eq!(left.text, "Bea left");
        // One MDK can't read shows as a chat event, without its raw content.
        let unread = shown(serde_json::json!({
            "kind": GROUP_SYSTEM_KIND,
            "plaintext": "{\"v\":99}",
        }))
        .unwrap();
        assert_eq!(unread.placeholder, Some(Placeholder::ChatEvent));
        assert_eq!(unread.text, "");

        // A kind nobody here knows: something came, its content unshown.
        for with in [
            serde_json::json!({ "kind": 4_242, "plaintext": "{\"x\":1}" }),
            serde_json::json!({ "kind": 1_200, "plaintext": "" }),
        ] {
            let message = shown(with).unwrap();
            assert_eq!(message.placeholder, Some(Placeholder::Unsupported));
            assert_eq!(message.text, "");
        }
    }

    #[test]
    fn issue_123_the_apps_own_events_stay_hidden() {
        for direction in ["sent", "received"] {
            for kind in [INVITE_TOKEN_KIND, RADIO_ADDRESS_KIND] {
                assert_eq!(
                    shown(serde_json::json!({ "kind": kind, "direction": direction })),
                    None
                );
            }
        }
        // A deleted photo, reply or poll shows as deleted (#122), with nothing of what it was.
        let deleted = shown(serde_json::json!({
            "kind": POLL_KIND,
            "plaintext": "",
            "deleted": true,
            "media": { "imeta": [["imeta", "m image/jpeg"]] },
            "reply_to_message_id_hex": "m0",
            "reactions": { "by_emoji": { "+": [ME] }, "user_reactions": [] },
        }))
        .unwrap();
        assert!(deleted.deleted);
        assert_eq!(
            (
                deleted.text.as_str(),
                deleted.placeholder,
                &deleted.reply_to
            ),
            ("", None, &None)
        );
        assert!(deleted.reactions.is_empty());
        // A withdrawn one shows as withdrawn (#122), as what it was.
        let withdrawn =
            shown(serde_json::json!({ "invalidation_status": "LosingBranch" })).unwrap();
        assert!(withdrawn.withdrawn);
        assert_eq!(withdrawn.text, "Hello");
        // One that no relay took stays, and shows as not sent yet.
        let failed = shown(serde_json::json!({
            "direction": "sent",
            "source_message_id_hex": null,
            "invalidation_status": LOCAL_PUBLISH_FAILED,
        }))
        .unwrap();
        assert!(failed.outgoing && !failed.acknowledged);
    }

    #[test]
    fn issue_123_reactions_are_counted_on_their_message() {
        let message = shown(serde_json::json!({
            "reactions": {
                "by_emoji": { "+": [THEM], "": [ME], "❤️": [ME, THEM, "cc"], "-": [THEM] },
                "user_reactions": [],
            },
        }))
        .unwrap();
        let counts: Vec<(&str, u32, bool)> = message
            .reactions
            .iter()
            .map(|reaction| (reaction.emoji.as_str(), reaction.count, reaction.mine))
            .collect();
        assert_eq!(counts, [("❤️", 3, true), ("👍", 2, true), ("👎", 1, false)]);
    }

    #[test]
    fn issue_123_a_reply_quotes_what_it_answers() {
        let preview = |with: serde_json::Value| {
            let mut preview = serde_json::json!({
                "message_id_hex": "m0",
                "sender": ME,
                "plaintext": "Shall we meet?",
                "kind": 9,
                "tags": [],
                "source_epoch": 1,
                "media": null,
                "agent_text_stream": null,
                "deleted": false,
                "invalidation_status": null,
            });
            for (key, value) in with.as_object().unwrap() {
                preview[key] = value.clone();
            }
            shown(serde_json::json!({
                "reply_to_message_id_hex": "m0",
                "reply_preview": preview,
            }))
            .unwrap()
            .reply_to
            .unwrap()
        };
        assert_eq!(
            preview(serde_json::json!({})),
            Quote {
                message_id: "m0".to_owned(),
                outgoing: Some(true),
                text: "Shall we meet?".to_owned(),
                placeholder: None,
            }
        );
        let sticker = preview(serde_json::json!({
            "sender": THEM,
            "plaintext": "",
            "tags": [["sticker", "30031:bb:waves", "wave", "ab"]],
        }));
        assert_eq!(sticker.outgoing, Some(false));
        assert_eq!(sticker.placeholder, Some(Placeholder::Sticker));

        // A quoted message that is deleted, or never arrived, is unavailable.
        let unavailable = Quote {
            message_id: "m0".to_owned(),
            outgoing: None,
            text: String::new(),
            placeholder: None,
        };
        assert_eq!(preview(serde_json::json!({ "deleted": true })), unavailable);
        let missing = shown(serde_json::json!({ "reply_to_message_id_hex": "m0" })).unwrap();
        assert_eq!(missing.reply_to, Some(unavailable));
    }

    #[test]
    fn relays_are_spelled_one_way() {
        for (given, spelled) in [
            ("wss://relay.damus.io", "wss://relay.damus.io"),
            ("wss://relay.damus.io/", "wss://relay.damus.io"),
            ("  wss://nos.lol ", "wss://nos.lol"),
            ("WSS://Nos.Lol", "wss://nos.lol"),
            ("ws://127.0.0.1:7777/", "ws://127.0.0.1:7777"),
            ("wss://relay.example/nostr/", "wss://relay.example/nostr/"),
            ("not a relay", "not a relay"),
        ] {
            assert_eq!(canonical_relay(given), spelled, "{given}");
        }
    }
}
