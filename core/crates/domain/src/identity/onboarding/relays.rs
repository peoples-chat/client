// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayRepairPresentation.swift,
// AccountSetupRelayDraft.swift and AccountSetupRelayStepPresentation.swift (isValidRelayProposal)
//! What a relay step's lists are, as the user reads them: each relay's address as text, its host, and whether it is a
//! relay's address at all; a repair's changes entry by entry, and whether it can be approved; the list the user edits
//! instead, and what is wrong with it.

use pc_rules::relays::{
    MAX_RELAYS, entered_relay, normalized_relay, normalized_relays, relay_name, shown_address,
};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::types::{
    OnboardingRelayCapability, OnboardingRelayRemovalReason, OnboardingRelayRepair,
    OnboardingRelayRepairMode, OnboardingRelayTag, OnboardingRelayTagChange,
    OnboardingRelayTagDisposition, OnboardingRelayTagRole, OnboardingStep,
};
use crate::{ipc::redact, runtime::deployment};

/// A relay as it is listed.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ShownRelay {
    /// As it was given: a relay list's addresses come from relays, and nobody checked them.
    pub address: String,
    /// The address as one line of plain text, or none when nothing of it can be shown.
    pub shown: Option<String>,
    /// Its host, for a relay's address.
    pub name: Option<String>,
    /// It is no public relay's address.
    pub invalid: bool,
}
redact!(ShownRelay);

impl ShownRelay {
    pub fn of(address: &str) -> Self {
        Self {
            address: address.to_owned(),
            shown: shown_address(address),
            name: relay_name(address),
            invalid: normalized_relay(address).is_none(),
        }
    }
}

/// What the user may enter as a relay: the address as it is proposed, or none.
pub fn entered(text: &str) -> Option<ShownRelay> {
    entered_relay(text).map(|address| ShownRelay::of(&address))
}

/// A relay proposed for a relay step, with what it is used for.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProposedRelay {
    pub relay: ShownRelay,
    pub reads: bool,
    pub writes: bool,
}
redact!(ProposedRelay);

/// A relay of the list the user edits.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DraftRelay {
    pub relay: ShownRelay,
    pub reads: bool,
    pub writes: bool,
}
redact!(DraftRelay);

/// A relay of the list the user edited, as the page sends it back.
#[derive(Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayDraftEntry {
    pub address: String,
    pub reads: bool,
    pub writes: bool,
}
redact!(RelayDraftEntry);

/// What the edited list proposes, or the first thing that is wrong with it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RelayDraftCheck {
    Selection {
        reads: Vec<String>,
        writes: Vec<String>,
    },
    /// The entry at `index` is no relay's address.
    InvalidAddress {
        index: u32,
    },
    /// The entry at `index` is used for nothing.
    MissingRole {
        index: u32,
    },
    MissingWriteRelay,
    MissingInboxRelay,
    TooManyRelays,
}

/// What a relay tag is used for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayUse {
    ReadAndWrite,
    Read,
    Write,
    Inbox,
    Other,
}

impl From<OnboardingRelayTagRole> for RelayUse {
    fn from(role: OnboardingRelayTagRole) -> Self {
        match role {
            OnboardingRelayTagRole::Unmarked => Self::ReadAndWrite,
            OnboardingRelayTagRole::Read => Self::Read,
            OnboardingRelayTagRole::Write => Self::Write,
            OnboardingRelayTagRole::Inbox => Self::Inbox,
            OnboardingRelayTagRole::Other => Self::Other,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayChange {
    Added,
    Removed,
    Kept,
}

/// One change of a repair, as it is shown.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayRepairRow {
    pub change: RelayChange,
    #[serde(rename = "use")]
    pub relay_use: RelayUse,
    /// Bounded plain text: the address, else the tag's first fields. None when nothing of it can be shown.
    pub text: Option<String>,
    pub host: Option<String>,
    /// What adding it makes possible; `none` for one that is not added.
    pub restores: OnboardingRelayCapability,
    /// Why it cannot serve its role; `none` for one that is not removed.
    pub removal_reason: OnboardingRelayRemovalReason,
    /// It would be published, and is no relay's address.
    pub invalid: bool,
}
redact!(RelayRepairRow);

fn is_valid_tag(endpoint: Option<&str>, role: OnboardingRelayTagRole) -> bool {
    RelayUse::from(role) == RelayUse::Other || endpoint.and_then(normalized_relay).is_some()
}

fn row_text(change: &OnboardingRelayTagChange) -> Option<String> {
    change
        .endpoint
        .as_deref()
        .and_then(shown_address)
        .or_else(|| {
            let fields: Vec<String> = change
                .fields
                .iter()
                .take(4)
                .map(|field| field.chars().take(128).collect())
                .collect();
            shown_address(&fields.join(" "))
        })
}

pub(super) fn repair_rows(changes: &[OnboardingRelayTagChange]) -> Vec<RelayRepairRow> {
    changes
        .iter()
        .map(|change| {
            let kind = match change.disposition {
                OnboardingRelayTagDisposition::Added => RelayChange::Added,
                OnboardingRelayTagDisposition::Removed => RelayChange::Removed,
                OnboardingRelayTagDisposition::Retained => RelayChange::Kept,
            };
            RelayRepairRow {
                change: kind,
                relay_use: change.role.into(),
                text: row_text(change),
                host: change.endpoint.as_deref().and_then(relay_name),
                restores: if kind == RelayChange::Added {
                    change.restores
                } else {
                    OnboardingRelayCapability::None
                },
                removal_reason: if kind == RelayChange::Removed {
                    change.removal_reason
                } else {
                    OnboardingRelayRemovalReason::None
                },
                invalid: kind != RelayChange::Removed
                    && !is_valid_tag(change.endpoint.as_deref(), change.role),
            }
        })
        .collect()
}

/// Whether the changes tell of each published tag, and of each once.
fn accounts_for_tags(changes: &[OnboardingRelayTagChange], after: &[OnboardingRelayTag]) -> bool {
    let mut published = vec![false; after.len()];
    for change in changes {
        let index = change.after_index.map(|it| it as usize);
        if change.disposition == OnboardingRelayTagDisposition::Removed {
            if index.is_some() {
                return false;
            }
            continue;
        }
        let Some(index) = index else {
            return false;
        };
        match (after.get(index), published.get(index)) {
            (Some(tag), Some(false)) if tag.fields == change.fields => published[index] = true,
            _ => return false,
        }
    }
    published.iter().all(|it| *it)
}

/// It publishes nothing but the changes it tells of, each a relay's. A manual review never is.
pub(super) fn is_approvable(repair: &OnboardingRelayRepair) -> bool {
    repair.mode != OnboardingRelayRepairMode::ManualReview
        && repair
            .after_tags
            .iter()
            .all(|tag| is_valid_tag(tag.endpoint.as_deref(), tag.role))
        && repair.original_content == repair.proposed_content
        && accounts_for_tags(&repair.changes, &repair.after_tags)
}

/// The list as it is edited: for a manual review the list as it is, else as it would be.
pub(super) fn repair_draft(repair: &OnboardingRelayRepair) -> Vec<DraftRelay> {
    let tags = if repair.mode == OnboardingRelayRepairMode::ManualReview {
        &repair.before_tags
    } else {
        &repair.after_tags
    };
    draft_of_tags(tags)
}

/// The list the user edits, without what is there twice: an address that is there already gets the other use too.
#[derive(Default)]
struct Draft(Vec<(String, bool, bool)>);

impl Draft {
    fn merge(&mut self, address: &str, reads: bool, writes: bool) {
        let normalized = normalized_relay(address);
        let same = |it: &String| match &normalized {
            None => it == address,
            Some(normalized) => entered_relay(it).as_ref() == Some(normalized),
        };
        match self.0.iter_mut().find(|(it, _, _)| same(it)) {
            Some((_, it_reads, it_writes)) => {
                *it_reads |= reads;
                *it_writes |= writes;
            }
            None => self.0.push((address.to_owned(), reads, writes)),
        }
    }

    fn shown(self) -> Vec<DraftRelay> {
        self.0
            .into_iter()
            .map(|(address, reads, writes)| DraftRelay {
                relay: ShownRelay::of(&address),
                reads,
                writes,
            })
            .collect()
    }
}

/// Tags that are not a relay's are not edited: MDK keeps them.
pub fn draft_of_tags(tags: &[OnboardingRelayTag]) -> Vec<DraftRelay> {
    let mut draft = Draft::default();
    for tag in tags {
        let relay_use = RelayUse::from(tag.role);
        let Some(endpoint) = tag.endpoint.as_deref() else {
            continue;
        };
        if endpoint.trim().is_empty() || relay_use == RelayUse::Other {
            continue;
        }
        draft.merge(
            endpoint,
            relay_use != RelayUse::Write,
            matches!(relay_use, RelayUse::Write | RelayUse::ReadAndWrite),
        );
    }
    draft.shown()
}

pub fn draft_of_proposal(read_relays: &[String], write_relays: &[String]) -> Vec<DraftRelay> {
    let mut draft = Draft::default();
    for address in read_relays {
        draft.merge(address, true, false);
    }
    for address in write_relays {
        draft.merge(address, false, true);
    }
    draft.shown()
}

/// What the edited list proposes, or the first thing that is wrong with it.
pub fn check_draft(draft: &[RelayDraftEntry], step: OnboardingStep) -> RelayDraftCheck {
    let inbox = step == OnboardingStep::InboxRelays;
    let (mut reads, mut writes): (Vec<String>, Vec<String>) = (Vec::new(), Vec::new());
    let add = |list: &mut Vec<String>, address: &String| {
        if !list.contains(address) {
            list.push(address.clone());
        }
    };
    for (index, entry) in (0u32..).zip(draft) {
        let Some(address) = entered_relay(&entry.address) else {
            return RelayDraftCheck::InvalidAddress { index };
        };
        // Inbox relays have no uses to choose.
        if !inbox && !entry.reads && !entry.writes {
            return RelayDraftCheck::MissingRole { index };
        }
        if inbox || entry.reads {
            add(&mut reads, &address);
        }
        if !inbox && entry.writes {
            add(&mut writes, &address);
        }
    }
    if inbox && reads.is_empty() {
        return RelayDraftCheck::MissingInboxRelay;
    }
    if !inbox && writes.is_empty() {
        return RelayDraftCheck::MissingWriteRelay;
    }
    let mut all = reads.clone();
    for address in &writes {
        add(&mut all, address);
    }
    if all.len() > MAX_RELAYS {
        return RelayDraftCheck::TooManyRelays;
    }
    RelayDraftCheck::Selection { reads, writes }
}

/// The relays proposed, each once, with what each is used for.
pub(super) fn proposed_relays(
    read_relays: &[String],
    write_relays: &[String],
) -> Vec<ProposedRelay> {
    let mut listed: Vec<&String> = Vec::new();
    for address in read_relays.iter().chain(write_relays) {
        if !listed.contains(&address) {
            listed.push(address);
        }
    }
    listed
        .into_iter()
        .map(|address| ProposedRelay {
            relay: ShownRelay::of(address),
            reads: read_relays.contains(address),
            writes: write_relays.contains(address),
        })
        .collect()
}

/// Whether the whole list can be shown for what it is. One address that cannot hides nothing: it stops the rest.
pub(super) fn is_valid_relay_proposal(
    step: OnboardingStep,
    read_relays: &[String],
    write_relays: &[String],
    repair: Option<&OnboardingRelayRepair>,
) -> bool {
    let inbox = match step {
        OnboardingStep::Relays => false,
        OnboardingStep::InboxRelays => true,
        _ => return false,
    };
    if normalized_relays(read_relays).is_none() || normalized_relays(write_relays).is_none() {
        return false;
    }
    if inbox && !write_relays.is_empty() {
        return false;
    }
    // What is published is the changes, so each published tag has to be in order.
    if let Some(repair) = repair {
        return is_approvable(repair);
    }
    let entries: Vec<RelayDraftEntry> = draft_of_proposal(read_relays, write_relays)
        .into_iter()
        .map(|it| RelayDraftEntry {
            address: it.relay.address,
            reads: it.reads,
            writes: it.writes,
        })
        .collect();
    matches!(
        check_draft(&entries, step),
        RelayDraftCheck::Selection { .. }
    )
}

/// The relays "Use Default Relays" adds, to show before it does, and where existing settings are searched (the inbox
/// relays').
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DefaultRelays {
    pub relays: Vec<ShownRelay>,
    pub inbox_relays: Vec<ShownRelay>,
}
redact!(DefaultRelays);

pub(super) fn default_relays() -> DefaultRelays {
    let shown = |list: &[&str]| list.iter().map(|it| ShownRelay::of(it)).collect();
    DefaultRelays {
        relays: shown(&deployment::ACCOUNT_RELAYS),
        inbox_relays: shown(&deployment::INBOX_RELAYS),
    }
}

fn defaults_of(step: OnboardingStep) -> &'static [&'static str] {
    if step == OnboardingStep::InboxRelays {
        &deployment::INBOX_RELAYS
    } else {
        &deployment::ACCOUNT_RELAYS
    }
}

/// Replacing changes nothing when the list declares exactly the defaults, each for both uses.
pub(super) fn differs_from_defaults(
    before: &[OnboardingRelayTag],
    defaults: &[&str],
    step: OnboardingStep,
) -> bool {
    let defaults: Vec<String> = defaults.iter().map(|it| (*it).to_owned()).collect();
    let wanted = normalized_relays(&defaults).unwrap_or(defaults);
    let differs = |uses: &[RelayUse]| {
        let mut declared: Vec<String> = Vec::new();
        for tag in before {
            let Some(endpoint) = tag.endpoint.as_deref() else {
                continue;
            };
            if !uses.contains(&tag.role.into()) {
                continue;
            }
            let address = normalized_relay(endpoint).unwrap_or_else(|| endpoint.to_owned());
            if !declared.contains(&address) {
                declared.push(address);
            }
        }
        declared.len() != wanted.len() || declared.iter().any(|it| !wanted.contains(it))
    };
    use RelayUse::{Inbox, Read, ReadAndWrite, Write};
    if step == OnboardingStep::InboxRelays {
        return differs(&[ReadAndWrite, Read, Write, Inbox]);
    }
    differs(&[ReadAndWrite, Read]) || differs(&[ReadAndWrite, Write])
}

/// For a repair of `step`: whether replacing it with the step's defaults changes something.
pub(super) fn differs_from_step_defaults(
    repair: &OnboardingRelayRepair,
    step: OnboardingStep,
) -> bool {
    differs_from_defaults(&repair.before_tags, defaults_of(step), step)
}

#[cfg(test)]
#[path = "relays_tests.rs"]
mod tests;
