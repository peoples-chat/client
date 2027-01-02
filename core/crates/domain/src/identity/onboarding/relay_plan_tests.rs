// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupRelayStepPresentationTests.swift,
// AccountSetupRelayRepairTests.swift (what the step offers for a repair) and
// AccountSetupRelayFindingPresentationTests.swift
//! What a relay step offers and says (`relay_plan.rs`).

use super::*;
use crate::{
    ipc::U64Text,
    onboarding::{
        OnboardingRelayCapability, OnboardingRelayRemovalReason, OnboardingRelayRepair,
        OnboardingRelayTag, OnboardingRelayTagChange, OnboardingRelayTagDisposition,
        OnboardingRelayTagRole,
        relays::{self, default_relays},
    },
    runtime::deployment,
};

use OnboardingAction as Action;
use RelayAction::{
    Approve, Defaults, Discard, Discovery, Edit, ReplaceWithDefaults, Retry, SearchDefaults,
    Suggest,
};

const RELAYS: OnboardingStep = OnboardingStep::Relays;
const INBOX: OnboardingStep = OnboardingStep::InboxRelays;
const BOTH: [OnboardingStep; 2] = [RELAYS, INBOX];

fn strings(list: &[&str]) -> Vec<String> {
    list.iter().map(|it| (*it).to_owned()).collect()
}

fn finding(
    issue: OnboardingIssue,
    endpoint: Option<&str>,
    context: OnboardingFindingContext,
) -> OnboardingFinding {
    OnboardingFinding {
        issue,
        endpoint: endpoint.map(str::to_owned),
        context,
        purpose: super::super::OnboardingCheckPurpose::Unknown,
        outcome: OnboardingCheckOutcome::Unknown,
        declared_capability: OnboardingRelayCapability::None,
        actions: Vec::new(),
        observed_revision: None,
    }
}

fn state(
    step: OnboardingStep,
    status: OnboardingStatus,
    actions: &[Action],
) -> OnboardingStepState {
    OnboardingStepState {
        step,
        status,
        findings: Vec::new(),
        actions: actions.to_vec(),
        checked_at: None,
        check: super::super::plans::CheckState::of(step, status, actions),
        failed: false,
        lines: Vec::new(),
        relay_plan: None,
    }
}

fn proposal_with(
    step: OnboardingStep,
    reads: &[&str],
    writes: &[&str],
    repair: Option<OnboardingRelayRepair>,
    inconclusive: bool,
) -> OnboardingRepairProposal {
    let (read, write) = (strings(reads), strings(writes));
    let mut repair = repair;
    if let Some(it) = &mut repair {
        it.differs_from_defaults = relays::differs_from_step_defaults(it, step);
    }
    OnboardingRepairProposal {
        step,
        revision: U64Text(1),
        previous_event_id: None,
        valid: relays::is_valid_relay_proposal(step, &read, &write, repair.as_ref()),
        relays: relays::proposed_relays(&read, &write),
        draft: repair.as_ref().map_or_else(
            || relays::draft_of_proposal(&read, &write),
            |it| it.draft.clone(),
        ),
        read_relays: read,
        write_relays: write,
        profile: None,
        follows: None,
        relay_repair: repair,
        inconclusive,
    }
}

fn proposal(step: OnboardingStep, reads: &[&str], writes: &[&str]) -> OnboardingRepairProposal {
    proposal_with(step, reads, writes, None, false)
}

fn tag(fields: &[&str], role: OnboardingRelayTagRole) -> OnboardingRelayTag {
    OnboardingRelayTag {
        fields: strings(fields),
        endpoint: fields.get(1).map(|it| (*it).to_owned()),
        role,
    }
}

fn change(
    disposition: OnboardingRelayTagDisposition,
    of: &OnboardingRelayTag,
    before_index: Option<u32>,
    after_index: Option<u32>,
) -> OnboardingRelayTagChange {
    OnboardingRelayTagChange {
        disposition,
        before_index,
        after_index,
        fields: of.fields.clone(),
        endpoint: of.endpoint.clone(),
        role: of.role,
        restores: OnboardingRelayCapability::None,
        removal_reason: OnboardingRelayRemovalReason::None,
    }
}

fn manual_review(step: OnboardingStep, addresses: &[&str]) -> OnboardingRepairProposal {
    let (name, role) = if step == INBOX {
        ("relay", OnboardingRelayTagRole::Inbox)
    } else {
        ("r", OnboardingRelayTagRole::Unmarked)
    };
    let tags: Vec<OnboardingRelayTag> = addresses.iter().map(|it| tag(&[name, it], role)).collect();
    let changes = (0u32..)
        .zip(&tags)
        .map(|(index, it)| {
            change(
                OnboardingRelayTagDisposition::Retained,
                it,
                Some(index),
                Some(index),
            )
        })
        .collect();
    let repair = OnboardingRelayRepair::new(
        OnboardingRelayRepairMode::ManualReview,
        Some("event".to_owned()),
        String::new(),
        String::new(),
        tags.clone(),
        tags,
        changes,
    );
    proposal_with(step, &[], &[], Some(repair), false)
}

/// One entry is kept and one is added.
fn additive(step: OnboardingStep, kept_address: &str) -> OnboardingRepairProposal {
    let inbox = step == INBOX;
    let (name, role) = if inbox {
        ("relay", OnboardingRelayTagRole::Inbox)
    } else {
        ("r", OnboardingRelayTagRole::Unmarked)
    };
    let kept = tag(&[name, kept_address], role);
    let added = tag(&[name, "wss://added.example.com"], role);
    let mut adds = change(OnboardingRelayTagDisposition::Added, &added, None, Some(1));
    adds.restores = if inbox {
        OnboardingRelayCapability::Inbox
    } else {
        OnboardingRelayCapability::ReadAndWrite
    };
    let repair = OnboardingRelayRepair::new(
        OnboardingRelayRepairMode::Additive,
        Some("event".to_owned()),
        String::new(),
        String::new(),
        vec![kept.clone()],
        vec![kept.clone(), added],
        vec![
            change(
                OnboardingRelayTagDisposition::Retained,
                &kept,
                Some(0),
                Some(0),
            ),
            adds,
        ],
    );
    // What is published is the changes: they alone make it valid.
    proposal_with(step, &[], &[], Some(repair), false)
}

fn plan_of(
    step: OnboardingStep,
    status: OnboardingStatus,
    actions: &[Action],
    proposal: Option<&OnboardingRepairProposal>,
) -> RelayStepPlan {
    relay_plan(&state(step, status, actions), proposal, &default_relays())
}

fn plan(
    step: OnboardingStep,
    actions: &[Action],
    proposal: Option<&OnboardingRepairProposal>,
) -> RelayStepPlan {
    plan_of(step, OnboardingStatus::NeedsInput, actions, proposal)
}

fn offers(primary: Option<RelayAction>, secondary: &[RelayAction]) -> RelayOffers {
    RelayOffers {
        primary,
        secondary: secondary.to_vec(),
    }
}

fn addresses(list: &RelayStepList) -> Vec<&str> {
    list.entries.iter().map(|it| it.address.as_str()).collect()
}

#[test]
fn the_defaults_are_offered_with_what_they_add_before_they_are_added() {
    let actions = [
        Action::UseRecommendedRelays,
        Action::Retry,
        Action::EditRelays,
        Action::EditDiscoveryRelays,
    ];
    let shown = plan(RELAYS, &actions, None);
    assert_eq!(
        shown.offers,
        offers(Some(Defaults), &[Suggest, Edit, Discovery])
    );
    assert_eq!(shown.title, RelayTitle::SetUp);
    assert_eq!(shown.publication, Some(RelayPublication::Adds));
    assert_eq!(addresses(&shown.lists[0]), deployment::ACCOUNT_RELAYS);
    assert_eq!(shown.lists[0].entries[0].role, Some(RelayRole::ReadWrite));

    let inbox = plan(INBOX, &[Action::UseRecommendedRelays], None);
    assert_eq!(inbox.offers.primary, Some(Defaults));
    assert_eq!(inbox.title, RelayTitle::InboxYours);
    assert_eq!(addresses(&inbox.lists[0]), deployment::INBOX_RELAYS);
    assert_eq!(inbox.lists[0].entries[0].role, None);
}

#[test]
fn the_defaults_are_searched_where_nothing_else_is_offered_and_the_broader_search_too() {
    for step in BOTH {
        let shown = plan(step, &[Action::Retry, Action::EditDiscoveryRelays], None);
        assert_eq!(
            shown.offers,
            offers(Some(SearchDefaults), &[Retry, Discovery])
        );
        assert_eq!(
            shown.publication,
            Some(RelayPublication::SearchPublishesNothing)
        );
        assert_eq!(shown.lists[0].title, RelayListTitle::ToSearch);
        assert_eq!(addresses(&shown.lists[0]), deployment::INBOX_RELAYS);
        assert_eq!(
            plan(step, &[Action::EditDiscoveryRelays], None).offers,
            offers(Some(SearchDefaults), &[Discovery])
        );
        let retry = plan(step, &[Action::Retry], None);
        assert_eq!(retry.offers, offers(Some(Retry), &[]));
        assert!(retry.lists.is_empty());
    }
}

#[test]
fn an_inbox_list_that_could_not_be_checked_can_be_replaced_and_nothing_else_is() {
    let actions = [
        Action::Retry,
        Action::EditRelays,
        Action::EditDiscoveryRelays,
    ];
    let failed = plan_of(INBOX, OnboardingStatus::RetryableFailure, &actions, None);
    assert!(failed.offers.secondary.contains(&ReplaceWithDefaults));
    assert!(failed.asks_first.contains(&ReplaceWithDefaults));

    let others: [(OnboardingStep, &[Action], OnboardingStatus); 4] = [
        (
            INBOX,
            &[Action::Retry, Action::EditDiscoveryRelays],
            OnboardingStatus::RetryableFailure,
        ),
        (INBOX, &actions, OnboardingStatus::NeedsInput),
        (
            INBOX,
            &[
                Action::UseRecommendedRelays,
                Action::EditRelays,
                Action::EditDiscoveryRelays,
            ],
            OnboardingStatus::RetryableFailure,
        ),
        (RELAYS, &actions, OnboardingStatus::RetryableFailure),
    ];
    for (step, actions, status) in others {
        let shown = plan_of(step, status, actions, None);
        assert!(!shown.offers.secondary.contains(&ReplaceWithDefaults));
    }
}

#[test]
fn a_fix_is_suggested_first_where_the_defaults_are_not_offered() {
    for step in BOTH {
        let of = |actions: &[Action]| plan(step, actions, None).offers;
        assert_eq!(
            of(&[Action::Retry, Action::EditRelays]),
            offers(Some(Suggest), &[Retry, Edit])
        );
        assert_eq!(of(&[Action::EditRelays]), offers(Some(Suggest), &[Edit]));
        assert_eq!(
            of(&[
                Action::Retry,
                Action::EditDiscoveryRelays,
                Action::EditRelays
            ]),
            offers(Some(Suggest), &[Retry, SearchDefaults, Edit, Discovery])
        );
        assert_eq!(
            of(&[Action::UseRecommendedRelays, Action::EditRelays]),
            offers(Some(Defaults), &[Suggest, Edit])
        );
        assert_eq!(
            of(&[Action::RemoveUnusableRelays, Action::Retry]).primary,
            Some(Suggest)
        );
    }
}

#[test]
fn nothing_is_suggested_that_cannot_be_edited_or_beside_a_proposal() {
    for step in BOTH {
        let cannot_edit = plan(
            step,
            &[
                Action::Retry,
                Action::UseRecommendedRelays,
                Action::EditDiscoveryRelays,
            ],
            None,
        );
        assert!(!cannot_edit.offers.secondary.contains(&Suggest));
        let given = proposal(step, &["wss://a.example"], &[]);
        let reviewing = plan(
            step,
            &[
                Action::ApproveRepair,
                Action::CancelRepair,
                Action::EditRelays,
            ],
            Some(&given),
        );
        assert_ne!(reviewing.offers.primary, Some(Suggest));
        assert!(!reviewing.offers.secondary.contains(&Suggest));
        let interrupted = plan(step, &[Action::Retry, Action::EditRelays], Some(&given));
        assert_eq!(interrupted.offers, offers(Some(Retry), &[]));
    }
}

#[test]
fn going_back_to_editing_puts_the_editor_first_where_it_can_be_edited() {
    let shown = plan(RELAYS, &[Action::EditRelays], None);
    assert_eq!(shown.offers, offers(Some(Suggest), &[Edit]));
    assert_eq!(shown.edit_first, offers(Some(Edit), &[Suggest]));
    let cannot = plan(RELAYS, &[Action::Retry], None);
    assert_eq!(cannot.edit_first, cannot.offers);
}

#[test]
fn a_publication_that_was_begun_is_only_finished_and_else_the_sign_in_can_be_left() {
    for step in BOTH {
        let begun = proposal(step, &["wss://a.example"], &[]);
        let retryable = plan(
            step,
            &[
                Action::Retry,
                Action::CancelOnboarding,
                Action::EditDiscoveryRelays,
            ],
            Some(&begun),
        );
        assert_eq!(retryable.offers, offers(Some(Retry), &[]));
        assert!(retryable.interrupted && !retryable.stuck);
        assert_eq!(retryable.title, RelayTitle::Interrupted);

        let stranded = plan(step, &[Action::CancelOnboarding], Some(&begun));
        assert!(stranded.stuck);
        assert_eq!(stranded.status, RelayStepStatus::Interrupted);
        assert_eq!(
            stranded.explanation,
            [
                RelayExplanation::CannotContinue,
                RelayExplanation::UnfinishedBelow
            ]
        );
        assert_eq!(stranded.publication, None);
        // Any action is a way on.
        assert!(!plan(step, &[Action::EditDiscoveryRelays], None).stuck);
        assert!(plan(step, &[], None).stuck);
    }
}

#[test]
fn a_proposal_is_shown_before_it_is_saved_with_what_each_relay_is_for() {
    let given = proposal_with(
        RELAYS,
        &["wss://a.example", "wss://b.example"],
        &["wss://b.example", "wss://c.example"],
        None,
        true,
    );
    let shown = plan(
        RELAYS,
        &[Action::ApproveRepair, Action::CancelRepair],
        Some(&given),
    );
    assert_eq!(shown.offers, offers(Some(Approve), &[Edit, Discard]));
    assert!(shown.inconclusive);
    assert_eq!(shown.publication, Some(RelayPublication::Replaces));
    assert_eq!(shown.title, RelayTitle::Review);
    assert_eq!(shown.explanation, [RelayExplanation::CheckUses]);
    let roles: Vec<_> = shown.lists[0]
        .entries
        .iter()
        .map(|it| (it.address.as_str(), it.role))
        .collect();
    assert_eq!(
        roles,
        [
            ("wss://a.example", Some(RelayRole::Read)),
            ("wss://b.example", Some(RelayRole::ReadWrite)),
            ("wss://c.example", Some(RelayRole::Write)),
        ]
    );
    assert_eq!(
        shown.asks_first,
        [Approve, Edit, ReplaceWithDefaults, Discard]
    );

    let inbox = proposal(INBOX, &["wss://inbox.example.com"], &[]);
    let checked = plan(
        INBOX,
        &[Action::ApproveRepair, Action::CancelRepair],
        Some(&inbox),
    );
    assert!(!checked.asks_first.contains(&Approve));
    assert_eq!(checked.lists[0].title, RelayListTitle::InboxProposed);
}

#[test]
fn an_invalid_proposal_is_corrected_and_not_approved() {
    let cases = [
        (
            INBOX,
            proposal(
                INBOX,
                &["wss://inbox.example.com"],
                &["wss://write.example.com"],
            ),
            RelayTitle::Attention,
        ),
        (
            INBOX,
            proposal(INBOX, &["wss://inbox.example.com", "ws://127.0.0.1"], &[]),
            RelayTitle::Attention,
        ),
        (
            RELAYS,
            proposal(RELAYS, &["wss://read.example.com"], &[]),
            RelayTitle::CheckAddresses,
        ),
    ];
    for (step, given, title) in cases {
        let shown = plan(
            step,
            &[Action::ApproveRepair, Action::CancelRepair],
            Some(&given),
        );
        assert_eq!(shown.offers, offers(Some(Edit), &[Discard]));
        assert_eq!(
            (shown.status, shown.title),
            (RelayStepStatus::Invalid, title)
        );
        assert!(shown.invalid);
        assert_eq!(shown.publication, None);
        assert!(shown.lists.iter().any(|it| !it.entries.is_empty()));
    }
    let wrong = proposal(RELAYS, &["ws://a.example"], &["wss://b.example"]);
    let shown = plan(RELAYS, &[Action::CancelRepair], Some(&wrong));
    let marks: Vec<bool> = shown.lists[0].entries.iter().map(|it| it.invalid).collect();
    assert_eq!(marks, [true, false]);
}

#[test]
fn a_repair_of_single_entries_is_approved_as_a_whole_where_that_is_offered() {
    let given = additive(RELAYS, "wss://kept.example.com");
    let shown = plan(RELAYS, &[Action::ApproveRepair], Some(&given));
    assert_eq!(shown.offers.primary, Some(Approve));
    assert_eq!(shown.publication, Some(RelayPublication::OnlyChanges));
    assert!(shown.lists.is_empty());
    assert_ne!(
        plan(RELAYS, &[Action::CancelRepair], Some(&given))
            .offers
            .primary,
        Some(Approve)
    );
    assert_ne!(
        plan(INBOX, &[Action::ApproveRepair], Some(&given))
            .offers
            .primary,
        Some(Approve),
        "another step's"
    );
    for address in [
        "wss://127.0.0.1",
        "ws://relay.example.onion",
        "wss://relay.example.com/\u{202E}path",
    ] {
        let unsafe_one = additive(RELAYS, address);
        let shown = plan(
            RELAYS,
            &[Action::ApproveRepair, Action::CancelRepair],
            Some(&unsafe_one),
        );
        assert_eq!(shown.status, RelayStepStatus::Invalid, "{address}");
        assert_eq!(shown.offers, offers(Some(Edit), &[Discard]));
    }
    for step in BOTH {
        let given = additive(step, "wss://kept.example.com");
        let shown = plan(
            step,
            &[Action::ApproveRepair, Action::CancelRepair],
            Some(&given),
        );
        assert_eq!(shown.status, RelayStepStatus::Review);
        assert_eq!(shown.offers, offers(Some(Approve), &[Edit, Discard]));
        assert!(!shown.edits_directly);
        assert!(shown.asks_first.contains(&Edit));
    }
}

#[test]
fn a_manual_review_is_never_approved_and_is_edited_at_once_or_replaced_with_the_defaults() {
    for step in BOTH {
        let given = manual_review(step, &["wss://current.example.com"]);
        for actions in [
            &[Action::EditRelays, Action::CancelRepair][..],
            &[
                Action::ApproveRepair,
                Action::EditRelays,
                Action::CancelRepair,
            ][..],
        ] {
            assert_ne!(
                plan(step, actions, Some(&given)).offers.primary,
                Some(Approve)
            );
        }
        let shown = plan(
            step,
            &[Action::EditRelays, Action::CancelRepair],
            Some(&given),
        );
        assert_eq!(shown.status, RelayStepStatus::ManualReview);
        assert_eq!(
            shown.offers,
            offers(Some(Edit), &[ReplaceWithDefaults, Discard])
        );
        assert!(shown.edits_directly && !shown.invalid && !shown.interrupted);
        assert_eq!(shown.publication, None);
        assert!(shown.asks_first.is_empty());
    }
    let same = manual_review(RELAYS, &deployment::ACCOUNT_RELAYS);
    assert_eq!(
        plan(
            RELAYS,
            &[Action::EditRelays, Action::CancelRepair],
            Some(&same)
        )
        .offers,
        offers(Some(Edit), &[Discard]),
        "no defaults that are there already"
    );
}

#[test]
fn a_relay_is_named_by_its_host_as_bounded_plain_text() {
    assert_eq!(
        relay_host("wss://Relay.Example/path?x").as_deref(),
        Some("relay.example")
    );
    assert_eq!(
        relay_host("\u{202e}not an address").as_deref(),
        Some("not an address")
    );
    assert_eq!(relay_host("\u{200b}"), None);
    let long = relay_host(&"x".repeat(600)).expect("a host");
    assert!(long.chars().count() <= 121);
}

#[test]
fn findings_tell_the_list_then_its_relays_then_what_to_do_then_what_was_searched() {
    use OnboardingFindingContext::{DeclaredRoute, PublishedDeclaration, RecordDiscovery};
    let relay = |issue, relay: &str| RelayFindingLine::Relay {
        issue,
        relay: relay.to_owned(),
    };
    let mut answered = finding(
        OnboardingIssue::Unreachable,
        Some("wss://b.example"),
        DeclaredRoute,
    );
    answered.outcome = OnboardingCheckOutcome::Success;
    let findings = [
        finding(
            OnboardingIssue::TimedOut,
            Some("wss://a.example"),
            DeclaredRoute,
        ),
        finding(
            OnboardingIssue::NoUsableRoute,
            None,
            OnboardingFindingContext::Unknown,
        ),
        answered,
    ];
    assert_eq!(
        relay_finding_lines(&findings, &[Action::UseRecommendedRelays]),
        [
            RelayFindingLine::List {
                issue: ListIssue::NoRoute
            },
            relay(RelayIssue::TimedOut, "a.example"),
            RelayFindingLine::Advice {
                advice: RelayAdvice::Defaults
            },
        ]
    );
    let advice = |actions: &[Action]| relay_finding_lines(&findings, actions).pop();
    assert_eq!(
        advice(&[Action::EditRelays]),
        Some(RelayFindingLine::Advice {
            advice: RelayAdvice::Edit
        })
    );
    assert_eq!(
        advice(&[]),
        Some(RelayFindingLine::Advice {
            advice: RelayAdvice::Elsewhere
        })
    );

    let searched = [finding(
        OnboardingIssue::Unreachable,
        Some("wss://a.example"),
        RecordDiscovery,
    )];
    assert_eq!(
        relay_finding_lines(&searched, &[]),
        [
            RelayFindingLine::List {
                issue: ListIssue::Search
            },
            relay(RelayIssue::Unreachable, "a.example"),
        ]
    );

    let invalid = |context| {
        relay_finding_lines(
            &[finding(
                OnboardingIssue::InvalidRelay,
                Some("wss://a.example"),
                context,
            )],
            &[],
        )
    };
    assert_eq!(
        invalid(PublishedDeclaration),
        [relay(RelayIssue::Invalid, "a.example")]
    );
    assert_eq!(
        invalid(OnboardingFindingContext::Unknown),
        [relay(RelayIssue::Refused, "a.example")]
    );
}
