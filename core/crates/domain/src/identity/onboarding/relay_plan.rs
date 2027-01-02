// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayStepPresentation.swift,
// AccountSetupRelayFindingPresentation.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupStepPlans.swift
//! What a relay step's screen offers and says for a snapshot (O-3). What its own last action led to is the screen's:
//! it comes back to editing first after an edit failed, and tells of the failure. The page words all of it.

use pc_rules::relays::plain_line;
use serde::Serialize;
use specta::Type;
use url::Url;

use super::{
    plans::{is_begun, proposal_of},
    relays::{DefaultRelays, ShownRelay},
    types::{
        OnboardingAction, OnboardingCheckOutcome, OnboardingFinding, OnboardingFindingContext,
        OnboardingIssue, OnboardingRelayRepairMode, OnboardingRepairProposal, OnboardingStatus,
        OnboardingStep, OnboardingStepState,
    },
};
use crate::ipc::redact;

/// What a relay step's screen can do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayAction {
    Approve,
    Defaults,
    Suggest,
    SearchDefaults,
    Retry,
    ReplaceWithDefaults,
    Edit,
    Discovery,
    Discard,
}

/// The first action, and the others in order.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayOffers {
    pub primary: Option<RelayAction>,
    pub secondary: Vec<RelayAction>,
}

/// Where the step is, as long as nothing failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayStepStatus {
    Relays,
    Review,
    ManualReview,
    Invalid,
    Interrupted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayTitle {
    InboxYours,
    SetUp,
    Attention,
    NotFound,
    Review,
    Manual,
    CheckAddresses,
    Interrupted,
}

/// What the screen explains first, as long as nothing failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayExplanation {
    CannotContinue,
    UnfinishedBelow,
    Interrupted,
    Invalid,
    Manual,
    InboxExplained,
    CheckUses,
    SetUp,
    Attention,
    NotFound,
}

/// What pressing the primary action publishes, or that a search publishes nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayPublication {
    SearchPublishesNothing,
    OnlyChanges,
    Replaces,
    Adds,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayListTitle {
    Proposed,
    InboxProposed,
    InboxWrite,
    ToSearch,
    Defaults,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayRole {
    ReadWrite,
    Read,
    Write,
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayEntry {
    /// As plain text.
    pub address: String,
    /// None for inbox relays.
    pub role: Option<RelayRole>,
    pub invalid: bool,
}
redact!(RelayEntry);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayStepList {
    pub title: RelayListTitle,
    pub entries: Vec<RelayEntry>,
}
redact!(RelayStepList);

/// What is wrong with the list as a whole.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ListIssue {
    NoRoute,
    Missing,
    Malformed,
    TooMany,
    /// Not every relay could be searched.
    Search,
    Unreachable,
    Changed,
    Unpublished,
}

/// What is wrong with one relay of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayIssue {
    Unreachable,
    TimedOut,
    Authentication,
    Payment,
    Restricted,
    /// An address in the published list.
    Invalid,
    /// A relay that refused the question.
    Refused,
    Retired,
    Unsafe,
}

/// What the step offers to do about a relay that cannot be reached.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelayAdvice {
    Defaults,
    Edit,
    Elsewhere,
}

/// A line of what a relay step's findings say. The relay is its host, as plain text.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RelayFindingLine {
    List {
        issue: ListIssue,
    },
    Relay {
        issue: RelayIssue,
        relay: String,
    },
    Issue {
        issue: OnboardingIssue,
        address: Option<String>,
    },
    Advice {
        advice: RelayAdvice,
    },
}
redact!(RelayFindingLine);

/// What a relay step's screen offers and says, before anything the screen did failed.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayStepPlan {
    pub interrupted: bool,
    pub invalid: bool,
    pub can_edit: bool,
    pub offers: RelayOffers,
    /// The offers once the screen goes back to editing first: after an edit failed, or a draft of its editor did.
    pub edit_first: RelayOffers,
    /// Nothing is offered: only the sign-in can be cancelled.
    pub stuck: bool,
    /// Editing starts without withdrawing anything.
    pub edits_directly: bool,
    pub status: RelayStepStatus,
    pub title: RelayTitle,
    pub explanation: Vec<RelayExplanation>,
    pub findings: Vec<RelayFindingLine>,
    pub publication: Option<RelayPublication>,
    pub lists: Vec<RelayStepList>,
    /// Building the proposal, a relay that may hold newer settings did not answer.
    pub inconclusive: bool,
    /// What these actions lose or risk is asked about first.
    pub asks_first: Vec<RelayAction>,
}
redact!(RelayStepPlan);

/// How long a relay's address is, before its host is read.
const ADDRESS_LENGTH: usize = 512;
/// How long a relay's host is shown.
const HOST_LENGTH: usize = 120;

/// The relay's host as text: what a relay list says about itself is not to be trusted.
pub fn relay_host(endpoint: &str) -> Option<String> {
    let bounded: String = endpoint.chars().take(ADDRESS_LENGTH).collect();
    let bounded = bounded.trim();
    let host = Url::parse(bounded)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .filter(|host| !host.is_empty());
    plain_line(host.as_deref().unwrap_or(bounded), HOST_LENGTH)
}

fn role(reads: bool, writes: bool) -> RelayRole {
    match (reads, writes) {
        (true, true) => RelayRole::ReadWrite,
        (_, true) => RelayRole::Write,
        _ => RelayRole::Read,
    }
}

fn entry(relay: &ShownRelay, role: Option<RelayRole>) -> RelayEntry {
    RelayEntry {
        address: relay.shown.clone().unwrap_or_default(),
        role,
        invalid: relay.invalid,
    }
}

fn proposed_lists(proposal: &OnboardingRepairProposal, inbox: bool) -> Vec<RelayStepList> {
    let relays = &proposal.relays;
    let lists = if inbox {
        let of = |uses: fn(&super::relays::ProposedRelay) -> bool| {
            relays
                .iter()
                .filter(|it| uses(it))
                .map(|it| entry(&it.relay, None))
                .collect()
        };
        vec![
            RelayStepList {
                title: RelayListTitle::InboxProposed,
                entries: of(|it| it.reads),
            },
            RelayStepList {
                title: RelayListTitle::InboxWrite,
                entries: of(|it| it.writes),
            },
        ]
    } else {
        vec![RelayStepList {
            title: RelayListTitle::Proposed,
            entries: relays
                .iter()
                .map(|it| entry(&it.relay, Some(role(it.reads, it.writes))))
                .collect(),
        }]
    };
    lists
        .into_iter()
        .filter(|list| !list.entries.is_empty())
        .collect()
}

/// What a relay step's screen offers and says, for the step of the snapshot and its proposal.
pub fn relay_plan(
    state: &OnboardingStepState,
    proposal: Option<&OnboardingRepairProposal>,
    defaults: &DefaultRelays,
) -> RelayStepPlan {
    let step = state.step;
    let actions = &state.actions[..];
    let allows = |action| actions.contains(&action);
    let inbox = step == OnboardingStep::InboxRelays;
    let proposal = proposal_of(proposal, step);
    let repair = proposal.and_then(|it| it.relay_repair.as_ref());

    let manual = repair.is_some_and(|it| it.mode == OnboardingRelayRepairMode::ManualReview);
    let interrupted = !manual && is_begun(proposal, actions);
    let invalid = proposal.is_some_and(|it| !manual && !it.valid);
    let edits_current = proposal.is_none() || manual;
    // What can be withdrawn can be edited after it.
    let can_edit = !interrupted
        && ((edits_current && allows(OnboardingAction::EditRelays))
            || (proposal.is_some() && allows(OnboardingAction::CancelRepair)));
    let can_discover = !interrupted && allows(OnboardingAction::EditDiscoveryRelays);
    let can_search_defaults =
        proposal.is_none() && can_discover && !allows(OnboardingAction::UseRecommendedRelays);
    // It only ever runs on a press. `removeUnusableRelays`: it would remove a relay that cannot serve its role.
    let can_suggest = proposal.is_none()
        && !interrupted
        && (allows(OnboardingAction::EditRelays) || allows(OnboardingAction::RemoveUnusableRelays));
    let lookup_failed = state.status == OnboardingStatus::RetryableFailure;
    let can_replace = allows(OnboardingAction::EditRelays)
        && match repair {
            Some(repair) if manual => repair.differs_from_defaults,
            _ => {
                inbox
                    && lookup_failed
                    && proposal.is_none()
                    && !allows(OnboardingAction::UseRecommendedRelays)
            }
        };

    let primary = if interrupted {
        allows(OnboardingAction::Retry).then_some(RelayAction::Retry)
    } else if manual {
        // There is nothing to approve: the list as it is gets edited.
        can_edit.then_some(RelayAction::Edit)
    } else if invalid && can_edit {
        Some(RelayAction::Edit)
    } else if proposal.is_some() && allows(OnboardingAction::ApproveRepair) && !invalid {
        Some(RelayAction::Approve)
    } else if allows(OnboardingAction::UseRecommendedRelays) {
        Some(RelayAction::Defaults)
    } else if can_suggest {
        // A small fix that is ready is easier than an empty editor or the same check again.
        Some(RelayAction::Suggest)
    } else if can_search_defaults {
        Some(RelayAction::SearchDefaults)
    } else if allows(OnboardingAction::Retry) {
        Some(RelayAction::Retry)
    } else {
        can_edit.then_some(RelayAction::Edit)
    };
    let offers_with = |primary: Option<RelayAction>| {
        let mut secondary = Vec::new();
        // Searching the defaults leaves the public indexers out; until then the broader search stays on offer.
        if matches!(
            primary,
            Some(RelayAction::SearchDefaults | RelayAction::Suggest)
        ) && allows(OnboardingAction::Retry)
        {
            secondary.push(RelayAction::Retry);
        }
        if primary == Some(RelayAction::Suggest) && can_search_defaults {
            secondary.push(RelayAction::SearchDefaults);
        }
        if can_suggest && primary != Some(RelayAction::Suggest) {
            secondary.push(RelayAction::Suggest);
        }
        if can_replace {
            secondary.push(RelayAction::ReplaceWithDefaults);
        }
        if can_edit && primary != Some(RelayAction::Edit) {
            secondary.push(RelayAction::Edit);
        }
        if can_discover {
            secondary.push(RelayAction::Discovery);
        }
        if proposal.is_some() && allows(OnboardingAction::CancelRepair) {
            secondary.push(RelayAction::Discard);
        }
        RelayOffers { primary, secondary }
    };
    let offers = offers_with(primary);
    let edit_first = if can_edit {
        offers_with(Some(RelayAction::Edit))
    } else {
        offers.clone()
    };
    let stuck = offers.primary.is_none() && offers.secondary.is_empty();

    let status = if interrupted {
        RelayStepStatus::Interrupted
    } else if manual {
        RelayStepStatus::ManualReview
    } else if invalid {
        RelayStepStatus::Invalid
    } else if proposal.is_some() {
        RelayStepStatus::Review
    } else {
        RelayStepStatus::Relays
    };
    let title = match status {
        RelayStepStatus::Relays if inbox => RelayTitle::InboxYours,
        RelayStepStatus::Relays if allows(OnboardingAction::UseRecommendedRelays) => {
            RelayTitle::SetUp
        }
        RelayStepStatus::Relays if allows(OnboardingAction::EditRelays) => RelayTitle::Attention,
        RelayStepStatus::Relays => RelayTitle::NotFound,
        RelayStepStatus::Review => RelayTitle::Review,
        RelayStepStatus::ManualReview => RelayTitle::Manual,
        RelayStepStatus::Invalid if inbox => RelayTitle::Attention,
        RelayStepStatus::Invalid => RelayTitle::CheckAddresses,
        RelayStepStatus::Interrupted => RelayTitle::Interrupted,
    };
    let explanation = if stuck {
        let mut lines = vec![RelayExplanation::CannotContinue];
        if proposal.is_some() {
            lines.push(RelayExplanation::UnfinishedBelow);
        }
        lines
    } else {
        vec![if interrupted {
            RelayExplanation::Interrupted
        } else if invalid {
            RelayExplanation::Invalid
        } else if manual {
            RelayExplanation::Manual
        } else if inbox {
            RelayExplanation::InboxExplained
        } else if proposal.is_some() {
            RelayExplanation::CheckUses
        } else if allows(OnboardingAction::UseRecommendedRelays) {
            RelayExplanation::SetUp
        } else if allows(OnboardingAction::EditRelays) {
            RelayExplanation::Attention
        } else {
            RelayExplanation::NotFound
        }]
    };
    let publication = if can_search_defaults {
        Some(RelayPublication::SearchPublishesNothing)
    } else if invalid || manual || stuck {
        None
    } else if repair.is_some() {
        Some(RelayPublication::OnlyChanges)
    } else if proposal.is_some() {
        Some(RelayPublication::Replaces)
    } else {
        allows(OnboardingAction::UseRecommendedRelays).then_some(RelayPublication::Adds)
    };
    let lists = if repair.is_some() {
        Vec::new()
    } else if let Some(proposal) = proposal {
        proposed_lists(proposal, inbox)
    } else if can_search_defaults {
        vec![RelayStepList {
            title: RelayListTitle::ToSearch,
            entries: defaults
                .inbox_relays
                .iter()
                .map(|it| entry(it, None))
                .collect(),
        }]
    } else if allows(OnboardingAction::UseRecommendedRelays) {
        let (relays, role) = if inbox {
            (&defaults.inbox_relays, None)
        } else {
            (&defaults.relays, Some(RelayRole::ReadWrite))
        };
        vec![RelayStepList {
            title: RelayListTitle::Defaults,
            entries: relays.iter().map(|it| entry(it, role)).collect(),
        }]
    } else {
        Vec::new()
    };

    let inconclusive = proposal.is_some_and(|it| it.inconclusive);
    // A manual review has no change to lose.
    let asks_first = [
        RelayAction::Approve,
        RelayAction::Edit,
        RelayAction::ReplaceWithDefaults,
        RelayAction::Discard,
    ]
    .into_iter()
    .filter(|action| match action {
        RelayAction::Approve => inconclusive,
        _ if manual => false,
        RelayAction::Edit => proposal.is_some(),
        _ => true,
    })
    .collect();

    RelayStepPlan {
        interrupted,
        invalid,
        can_edit,
        offers,
        edit_first,
        stuck,
        edits_directly: edits_current && allows(OnboardingAction::EditRelays),
        status,
        title,
        explanation,
        findings: relay_finding_lines(&state.findings, actions),
        publication,
        lists,
        inconclusive,
        asks_first,
    }
}

/// What is wrong with the list, then each relay of it, then what to do, then what could not be searched.
pub fn relay_finding_lines(
    findings: &[OnboardingFinding],
    actions: &[OnboardingAction],
) -> Vec<RelayFindingLine> {
    let problems = findings.iter().filter(|it| {
        it.issue != OnboardingIssue::InspectionCompleted
            && it.outcome != OnboardingCheckOutcome::Success
    });
    // Relays that were searched need not be in the list.
    let is_lookup = |it: &&OnboardingFinding| {
        matches!(
            it.context,
            OnboardingFindingContext::RecordDiscovery | OnboardingFindingContext::RepairApproval
        )
    };
    let (of_lookup, of_list): (Vec<&OnboardingFinding>, Vec<&OnboardingFinding>) =
        problems.partition(is_lookup);
    let render = |group: &[&OnboardingFinding]| -> Vec<RelayFindingLine> {
        let whole = group
            .iter()
            .filter(|it| it.endpoint.is_none())
            .filter_map(|it| list_line(it));
        let each = group
            .iter()
            .filter_map(|it| it.endpoint.as_deref().map(|endpoint| (it, endpoint)))
            .filter_map(|(it, endpoint)| relay_line(it, endpoint));
        whole.chain(each).collect()
    };
    let mut lines = render(&of_list);
    let route_failed = of_list.iter().any(|it| {
        it.issue == OnboardingIssue::NoUsableRoute
            || (it.context == OnboardingFindingContext::DeclaredRoute && it.endpoint.is_some())
    });
    if route_failed {
        // Only what the step offers is advised.
        let advice = if actions.contains(&OnboardingAction::UseRecommendedRelays) {
            RelayAdvice::Defaults
        } else if actions.contains(&OnboardingAction::EditRelays) {
            RelayAdvice::Edit
        } else {
            RelayAdvice::Elsewhere
        };
        lines.push(RelayFindingLine::Advice { advice });
    }
    if of_lookup.iter().any(|it| it.endpoint.is_some()) {
        lines.push(RelayFindingLine::List {
            issue: ListIssue::Search,
        });
    }
    lines.extend(render(&of_lookup));
    let mut distinct: Vec<RelayFindingLine> = Vec::new();
    for line in lines {
        if !distinct.contains(&line) {
            distinct.push(line);
        }
    }
    distinct
}

fn plain_issue(finding: &OnboardingFinding, address: Option<String>) -> Option<RelayFindingLine> {
    // A relay that answered is no problem.
    (finding.issue != OnboardingIssue::InspectionCompleted).then_some(RelayFindingLine::Issue {
        issue: finding.issue,
        address,
    })
}

fn list_line(finding: &OnboardingFinding) -> Option<RelayFindingLine> {
    let issue = match finding.issue {
        OnboardingIssue::NoUsableRoute => ListIssue::NoRoute,
        OnboardingIssue::Missing => ListIssue::Missing,
        OnboardingIssue::Malformed => ListIssue::Malformed,
        OnboardingIssue::TooManyRelays => ListIssue::TooMany,
        OnboardingIssue::DiscoveryIncomplete => ListIssue::Search,
        OnboardingIssue::Unreachable | OnboardingIssue::TimedOut => ListIssue::Unreachable,
        OnboardingIssue::RecordChanged => ListIssue::Changed,
        OnboardingIssue::PublicationFailed => ListIssue::Unpublished,
        _ => return plain_issue(finding, None),
    };
    Some(RelayFindingLine::List { issue })
}

fn relay_line(finding: &OnboardingFinding, endpoint: &str) -> Option<RelayFindingLine> {
    let Some(relay) = relay_host(endpoint) else {
        return plain_issue(finding, None);
    };
    let issue = match finding.issue {
        OnboardingIssue::Unreachable => RelayIssue::Unreachable,
        OnboardingIssue::TimedOut => RelayIssue::TimedOut,
        OnboardingIssue::AuthenticationRequired => RelayIssue::Authentication,
        OnboardingIssue::PaymentRequired => RelayIssue::Payment,
        OnboardingIssue::AccessRestricted => RelayIssue::Restricted,
        // An address in the published list, or a relay that refused the question.
        OnboardingIssue::InvalidRelay
            if finding.context == OnboardingFindingContext::PublishedDeclaration =>
        {
            RelayIssue::Invalid
        }
        OnboardingIssue::InvalidRelay => RelayIssue::Refused,
        OnboardingIssue::RetiredRelay => RelayIssue::Retired,
        OnboardingIssue::UnsafeRelay => RelayIssue::Unsafe,
        _ => return plain_issue(finding, Some(relay)),
    };
    Some(RelayFindingLine::Relay { issue, relay })
}

#[cfg(test)]
#[path = "relay_plan_tests.rs"]
mod tests;
